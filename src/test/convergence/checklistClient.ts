/**
 * Клиент двухклиентного harness для документа чек-листа (E10-S1; AD-4, AD-27,
 * AD-43, AD-44).
 *
 * Что здесь настоящего и что подменено. Настоящий `Y.Doc` с явным `clientID`,
 * настоящий кодек контракта (`encodeSyncUpdate` → `encodeClientFrame`,
 * `decodeFrame` → `readIncomingUpdate` → `decodeSyncMessage`) и настоящие писатели
 * контентного слоя (`checklist/write.ts`). Подменён только транспорт:
 * `LoopbackTransport` доставляет готовые байты по детерминированному расписанию,
 * поэтому сети, таймеров и второго кодека в harness нет (AC5).
 *
 * Почему база — байты фикстуры, а не собранный документ. AC1 называет источником
 * базы артефакт контракта `yjsSchema` (пустой `CHECKLIST`-документ,
 * `clientID = 1`). AD-43 разрешает `clientID = 1` только тестовым документам,
 * поэтому база применяется как есть, а клиенты получают свои `clientID` (не 1):
 * иначе фикстура и «настоящий» документ были бы одним и тем же клиентом.
 *
 * Почему правка — транзакция с писателем, а не `set` в обход. Формат пункта
 * (`id` — ULID, `text` — `Y.Text`, `checked` — boolean) и перестановка
 * (пересоздание) живут в контентном слое; harness, который собрал бы `Y.Map`
 * вручную, проверял бы свою копию формы, а не контракт. Поэтому клиент умеет
 * только «выполнить мутацию писателем в своей транзакции и отправить один кадр».
 *
 * Почему `recreateItem` не зовёт `moveItem`. `moveItem` переставляет **живой**
 * пункт на другую позицию и отказывает, когда пункт уже на ней (`toIndex ===
 * fromIndex`) — в документе из одного пункта переставлять некуда. Но наблюдаемый
 * результат перестановки — удаление старого элемента и вставка нового `Y.Map` с
 * тем же `id` (`write.ts:380–437`), и именно это преобразование даёт дубликат
 * `id` при слиянии. Поэтому `recreateItem` выполняет ровно ту же пару писателей
 * (`removeItemById` + `insertItem`) на одном пункте; сценарий с настоящим
 * `moveItem` на двух пунктах живёт отдельным тестом.
 */

import * as Y from 'yjs';

import { decodeFrame, encodeClientFrame } from '../../protocol/frames';
import {
  SYNC_MESSAGE_TYPE,
  decodeSyncMessage,
  encodeSyncUpdate,
} from '../../protocol/sync';
import { isEmptyUpdate } from '../../shared/lib/content/compaction/durableStateVector';
import { CHECKLIST_ROOT } from '../../shared/lib/content/document/schema';
import {
  readChecklistItemFields,
  readItemChecked,
  readItemText,
  type ChecklistItemFields,
} from '../../shared/lib/content/checklist/item';
import {
  findLiveItemIndex,
  insertItem,
  moveItem,
  removeItemById,
  setItemChecked,
  setItemText,
  type NewChecklistItemInput,
} from '../../shared/lib/content/checklist/write';
import { readIncomingUpdate } from '../../shared/lib/content/tail/incoming';
import {
  YJS_SCHEMA_DOCUMENTS,
  hexToBytes,
  type ContractYjsSchemaDocument,
} from '../contract/fixtures';
import type { LoopbackPeer, LoopbackTransport } from './loopback';

/**
 * Origin транзакции harness.
 *
 * Свой, а не `null`: применённый чужой апдейт и локальная правка — разные
 * события, и будущий наблюдатель (E10-S3/S4) обязан их различать.
 */
export const CHECKLIST_LOOPBACK_ORIGIN = 'e10-s1-checklist-loopback';

/** Единственная `CHECKLIST`-фикстура `yjsSchema`. */
export function checklistFixture(): ContractYjsSchemaDocument {
  const fixture = YJS_SCHEMA_DOCUMENTS.find((candidate) => candidate.noteType === 'CHECKLIST');

  if (fixture === undefined) {
    throw new Error('yjsSchema has no CHECKLIST document');
  }

  return fixture;
}

/**
 * Байты базы: ровно `update` из фикстуры, без материализации корней.
 *
 * Копия на каждый вызов: два клиента применяют одну и ту же базу, но не делят
 * буфер, который мог бы быть изменён по месту.
 */
export function checklistBase(): Uint8Array {
  return hexToBytes(checklistFixture().updateHex);
}

/** Живой пункт `items` по `id` — только через поиск контентного слоя. */
function liveItem(items: Y.Array<unknown>, itemId: string): Y.Map<unknown> {
  const index = findLiveItemIndex(items, itemId);

  if (index < 0) {
    throw new Error('checklist loopback has no live item with the requested id');
  }

  const entry = items.get(index);

  if (!(entry instanceof Y.Map)) {
    throw new Error('checklist loopback item at the live position is not a map');
  }

  return entry as Y.Map<unknown>;
}

/**
 * Двухклиентный клиент документа чек-листа: документ, кодирование кадра, приём.
 *
 * Клиент не решает, что доставлять: он кладёт кадр в `LoopbackTransport`, а тот
 * отдаёт его получателю по расписанию. Счётчики считают именно то, что ушло в
 * транспорт и пришло из него, а не «намерения».
 */
export class ChecklistLoopbackClient {
  readonly doc: Y.Doc;
  readonly id: LoopbackPeer;

  /** Сколько кадров отправлено и сколько байтов апдейта в них. */
  updatesSent = 0;
  bytesSent = 0;
  /** Сколько кадров принято и сколько байтов апдейта в них. */
  updatesReceived = 0;
  bytesReceived = 0;

  private vector: Uint8Array;
  private readonly transport: LoopbackTransport;

  constructor(
    id: LoopbackPeer,
    clientID: number,
    base: Uint8Array,
    transport: LoopbackTransport,
  ) {
    if (clientID === 1) {
      // AD-43: `clientID = 1` — только у фикстур. Клиент с ним слился бы с базой
      // в один и тот же CRDT-клиент, и проверка сходимости стала бы вакуумной.
      throw new Error('checklist loopback client must not reuse the fixture clientID 1');
    }

    this.id = id;
    this.transport = transport;
    this.doc = new Y.Doc();
    this.doc.clientID = clientID;
    Y.applyUpdate(this.doc, base);
    this.vector = Y.encodeStateVector(this.doc);
  }

  /**
   * Пункты документа в порядке `items` — разбором формы контентного слоя.
   *
   * Отсутствие корня — пустой список: чтение не материализует корень (AD-43),
   * поэтому и этот помощник не зовёт `getArray` на документе без `items`.
   * Дубликат `id` здесь **не** проверяется: это работа ридеров, а сценарию AC3
   * нужно увидеть сам документ с двумя живыми пунктами.
   */
  items(): readonly ChecklistItemFields[] {
    if (!this.doc.share.has(CHECKLIST_ROOT)) {
      return [];
    }

    return this.doc
      .getArray<unknown>(CHECKLIST_ROOT)
      .toArray()
      .map((entry, index) => readChecklistItemFields(entry, index));
  }

  /** Добавляет пункт по контракту и отправляет один кадр. */
  addItem(input: NewChecklistItemInput): void {
    this.edit((items) => {
      insertItem(items, input);
    });
  }

  /** Меняет текст живого пункта и отправляет один кадр. */
  setText(itemId: string, text: string): void {
    this.edit((items) => {
      setItemText(liveItem(items, itemId), text);
    });
  }

  /** Меняет `checked` живого пункта и отправляет один кадр. */
  setChecked(itemId: string, checked: boolean): void {
    this.edit((items) => {
      setItemChecked(liveItem(items, itemId), checked);
    });
  }

  /** Переставляет живой пункт настоящим `moveItem` и отправляет один кадр. */
  move(itemId: string, toIndex: number): void {
    this.edit((items) => {
      if (!moveItem(items, itemId, toIndex)) {
        throw new Error('checklist loopback move did not change the document order');
      }
    });
  }

  /** Удаляет живой пункт и отправляет один кадр. */
  removeItem(itemId: string): void {
    this.edit((items) => {
      if (!removeItemById(items, itemId)) {
        throw new Error('checklist loopback remove found no live item');
      }
    });
  }

  /**
   * Пересоздаёт пункт тем же преобразованием, что делает перестановка.
   *
   * Удаление живого элемента и вставка нового `Y.Map` с тем же `id`, тем же
   * текстом и тем же `checked` — ровно то, что `moveItem` делает на двух и более
   * пунктах. На одном пункте это единственная исполнимая форма перестановки.
   */
  recreateItem(itemId: string): void {
    this.edit((items) => {
      const item = liveItem(items, itemId);
      const text = readItemText(item);
      const checked = readItemChecked(item);

      if (!removeItemById(items, itemId)) {
        throw new Error('checklist loopback recreate found no live item');
      }

      insertItem(items, { id: itemId, text, checked });
    });
  }

  /**
   * Выполняет одну мутацию писателем и отправляет один настоящий `SYNC`-кадр.
   *
   * Апдейт кодируется относительно вектора, снятого при последнем отправленном
   * или принятом кадре: в кадр попадает ровно правка, а не весь документ.
   * Пустой апдейт — ошибка harness'а: кадр без структур засорил бы счётчики и
   * ничего не доказал.
   */
  private edit(mutate: (items: Y.Array<unknown>) => void): void {
    this.doc.transact(() => {
      mutate(this.doc.getArray<unknown>(CHECKLIST_ROOT));
    }, CHECKLIST_LOOPBACK_ORIGIN);

    const update = Y.encodeStateAsUpdate(this.doc, this.vector);

    if (isEmptyUpdate(update)) {
      throw new Error(`checklist loopback edit of ${this.id} produced no changes`);
    }

    this.vector = Y.encodeStateVector(this.doc);

    const frame = encodeClientFrame({
      frameType: 'SYNC',
      payload: encodeSyncUpdate(update),
    });

    this.updatesSent += 1;
    this.bytesSent += update.length;
    this.transport.send(this.id, frame);
  }

  /**
   * Принимает кадр другого клиента ровно так, как это сделал бы контентный слой:
   * конверт → апдейт из `sync-v1` → применение сообщения к документу.
   *
   * После применения вектор пересчитывается: следующий кадр клиента обязан не
   * повторять уже полученное, иначе счётчики перестали бы означать «правки».
   */
  receive(bytes: Uint8Array): void {
    const frame = decodeFrame(bytes, { direction: 'client-to-server' });

    if (frame.frameType !== 'SYNC') {
      throw new Error(`checklist loopback delivered ${frame.frameType}, expected SYNC`);
    }

    const update = readIncomingUpdate(frame.payload);
    const result = decodeSyncMessage(frame.payload, this.doc, {
      origin: CHECKLIST_LOOPBACK_ORIGIN,
    });

    if (result.messageType !== SYNC_MESSAGE_TYPE.UPDATE) {
      throw new Error(`checklist loopback delivered sync message ${String(result.messageType)}`);
    }

    this.updatesReceived += 1;
    this.bytesReceived += update.length;
    this.vector = Y.encodeStateVector(this.doc);
  }

  destroy(): void {
    this.doc.destroy();
  }
}

/**
 * Единственная дверь записи пунктов чек-листа (E9-S1; AD-5, AD-25, AD-34, AD-35,
 * AD-38, AD-43).
 *
 * Зачем дверь, а не четыре функции. Добавление, правка текста, удаление и будущая
 * перестановка — это одно и то же действие с точки зрения контракта: одна
 * Yjs-транзакция над открытым документом, одна строка `yjs_updates`, один кадр.
 * Порядок шагов — не деталь реализации, а требования, и переписанный в экране он
 * разошёлся бы с контентным слоем молча:
 *
 * 1. **Fence** (AD-32): отозванный доступ отвергает правку до кодирования кадра и
 *    до записи — тем же `ContentError('ACCESS_REVOKED')`, что и `commitLocalUpdate`.
 * 2. **Политика перестановки** (E10-S3; AD-4, AD-43): если правка — перестановка
 *    (`reorder`), `resolveReorderPolicy` решает, можно ли её вообще исполнять:
 *    «в заметке есть другой клиент» отвергает до схемы, мутации и чтения базы.
 *    Валидность документа для политики считается **чтением** живого документа
 *    (`readDocumentShape` + `readChecklistItems`) — второго описания формы нет, а
 *    отказ приходит до транзакции на клоне, поэтому на копии ничего не исполнялось.
 * 3. **Схема** (AD-43): документ проходит v1 (`readDocumentShape`), `schemaVersion`
 *    известна (`DOCUMENT_SCHEMA_VERSION`), тип — `CHECKLIST`. Неизвестная версия —
 *    read-only и отказ, а не «применим и посмотрим» (AD-35).
 * 4. **Поколение** (AD-35): переданная generation сравнивается с
 *    `notes.note_generation` — как на входящем пути. Чужая generation — отказ,
 *    ничего не записано.
 * 5. **Мутация на клоне**: действие исполняется на копии документа, поэтому
 *    проверка предела (6) стоит **до** `Y.applyUpdate` к живому документу, а любой
 *    отказ оставляет его байт-в-байт прежним. Валидация результата — тот же
 *    `readChecklistItems` на клоне: второго описания формы элемента не появляется,
 *    а документ, ставший вне схемы (дубликат `id`, неизвестное поле), отвергается
 *    целиком.
 * 6. **Предел** (AD-5, AD-55): `readLocalDocumentLimit` — то же единственное
 *    измерение, что у входящего и зеркального пути; второго литерала и второй
 *    константы нет. Отказ — `DOCUMENT_TOO_LARGE` с `limitBytes`.
 * 7. **Применение и персист**: `Y.applyUpdate(doc, update, CHECKLIST_EDIT_ORIGIN)`
 *    — одна транзакция на действие, затем `commitLocalUpdate` (строка
 *    `yjs_updates`, потом `send`; `send === false` оставляет `acked = 0`).
 *
 * Почему мутация — функция, а не готовый апдейт. Экран (S2) и модель знают, *что*
 * меняется, но не должны знать, как считается апдейт и где стоит guard. Функция
 * получает `items` клона, зовёт писателей из `write.ts`, и одна правка остаётся
 * одной транзакцией даже если внутри три операции.
 *
 * Почему документ передаётся в `commitLocalUpdate`. `commitLocalUpdate` умеет
 * планировать `notes.title`, если ему передать документ, и это единственный путь
 * к писателю заголовка: правка пункта меняет первый непустой пункт, то есть
 * пересчитывает заголовок чек-листа (E9-S4). Своего вызова `schedule` здесь нет —
 * иначе у заголовка появилось бы второе окно дебаунса (AD-26).
 *
 * Почему пустая мутация ничего не пишет. `setItemText` в то же значение — не
 * ошибка, но и не правка: строка `yjs_updates` без структур и без delete set
 * засорила бы хвост и «ждала отправки» вечно. Такой вызов возвращает
 * `{ok: true, seq: null}` и не трогает ни базу, ни сокет.
 */

import * as Y from 'yjs';

import { openAppDatabase, type Db } from '../../storage';
import { isNoteFenced } from '../access/fence';
import { ContentError } from '../bootstrap';
import {
  CHECKLIST_ROOT,
  DOCUMENT_SCHEMA_VERSION,
  readDocumentShape,
} from '../document/schema';
import {
  commitLocalUpdate,
  readLocalDocumentLimit,
  type CommitLocalUpdateOptions,
  type CommitLocalUpdateResult,
} from '../tail/outgoing';
import {
  ChecklistSchemaError,
  type ChecklistErrorCode,
} from './item';
import { resolveReorderPolicy } from './policy';
import { readChecklistItems } from './read';

/**
 * Метка транзакции, которой пункт чек-листа попадает в документ (E4-S2, AD-27).
 *
 * Своя метка, а не метка зеркала: наблюдатель контентного слоя отличает правку
 * чек-листа от апдейта WebView, и «это изменение пришло из чек-листа» — понятие
 * контентного слоя. Значение стабильно и не является секретом.
 */
export const CHECKLIST_EDIT_ORIGIN = 'notespaces-checklist-edit';

/** Действие над `items`: вызывающий меняет клон, дверь записи решает, можно ли. */
export type ChecklistMutation = (items: Y.Array<unknown>) => void;

/** Вход одной записи пунктов (AC5). */
export interface CommitChecklistMutationInput {
  /** Заметка, к которой относится документ (`yjs_updates.note_id`). */
  readonly noteId: string;
  /** Поколение открытого документа; в кадре его нет (AD-35). */
  readonly generation: number;
  /** Открытый документ; владелец — контентный слой (AD-27). */
  readonly doc: Y.Doc;
  /** Что именно меняется: выполняется на клоне, одной транзакцией. */
  readonly mutation: ChecklistMutation;
  /**
   * Правка — перестановка пункта (E10-S3, AC1, AC3; AD-4, AD-38, AD-43).
   *
   * Поле есть только у перестановки: оно включает политику варианта A и передаёт
   * единственный её вход — число **чужих** клиентов, которых видит сессия в момент
   * вызова (`noteSession` читает его из снимка awareness). `peerCount > 0` —
   * типизированный отказ `REORDER_BLOCKED_PEER` до схемы, мутации и базы; при
   * `peerCount = 0` перестановка идёт обычным путём двери (схема, поколение,
   * предел, durable-before-send). Необязательно: без поля поведение E9.
   */
  readonly reorder?: {
    readonly peerCount: number;
  };
  /** Отправка уже персистенного апдейта; `false` — строка ждёт соединения. */
  readonly send: (update: Uint8Array) => boolean;
}

/** Зависимости записи: всё, что тесту нужно подменить. */
export interface CommitChecklistMutationOptions extends CommitLocalUpdateOptions {
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
}

/** Почему правка пунктов не записана (AD-38: код, а не текст). */
export type ChecklistMutationRefusalCode =
  | ChecklistErrorCode
  | 'SCHEMA_UNSUPPORTED'
  | 'DOCUMENT_SCHEMA_INVALID'
  | 'NOTE_TYPE_UNSUPPORTED'
  | 'GENERATION_MISMATCH'
  | 'DOCUMENT_TOO_LARGE'
  | 'REORDER_BLOCKED_PEER';

/**
 * Итог записи (AC5).
 *
 * `seq === null` — правки не было (мутация не изменила документ): строки в
 * `yjs_updates` нет, кадра нет, и это не ошибка. `itemIds` — живой состав `items`
 * после действия: экран и evidence видят число пунктов, но не их текст (AD-39).
 */
export type CommitChecklistMutationResult =
  | {
      readonly ok: true;
      /** Номер строки `yjs_updates`; `null` — документ не изменился. */
      readonly seq: number | null;
      /** `true` — кадр принят сокетом; `false` — строка ждёт соединения. */
      readonly sent: boolean;
      /** Идентификаторы живых пунктов после действия (без текста). */
      readonly itemIds: readonly string[];
      /** Число живых пунктов. */
      readonly itemCount: number;
      /** Размер апдейта, байт (0 — правки не было). */
      readonly bytes: number;
    }
  | {
      readonly ok: false;
      readonly code: ChecklistMutationRefusalCode;
      /** Предел контракта, который был бы превышен (`DOCUMENT_TOO_LARGE`). */
      readonly limitBytes?: number;
      /** Размер документа, каким он стал бы после правки. */
      readonly documentBytes?: number;
    };

const SELECT_NOTE_GENERATION_SQL = 'SELECT note_generation FROM notes WHERE id = ?';

/**
 * Проходит ли документ схему v1 **сейчас** (E10-S3, AC1, AC3; AD-43).
 *
 * Вход политики перестановки, и здесь нет второго описания формы: те же
 * `readDocumentShape` и `readChecklistItems`, что у двери и у экрана, только
 * прочитанные, а не записанные. Чтение не материализует корни и не меняет байты
 * (`read.ts` смотрит `doc.share.has`), поэтому «проверить до мутации» ничего не
 * стоит документу.
 *
 * `false` — любой из отказов: посторонний корень, отсутствие `meta`, неизвестная
 * версия, не-`CHECKLIST`, дубликат `id`, неизвестное поле, строковый `text`.
 * Отдельный код у политики один — `DOCUMENT_SCHEMA_INVALID`: переставлять в таком
 * документе нечего, а «починить» его перестановкой нельзя (AD-43).
 */
function isReorderableDocument(doc: Y.Doc): boolean {
  try {
    const shape = readDocumentShape(doc);

    if (shape === null) return false;
    if (shape.schemaVersion !== DOCUMENT_SCHEMA_VERSION) return false;
    if (shape.noteType !== 'CHECKLIST') return false;

    readChecklistItems(doc);

    return true;
  } catch {
    return false;
  }
}

/** Отказ без изменения документа: одна форма на все guard'ы (AD-38). */
function refuse(
  code: ChecklistMutationRefusalCode,
  extra: { readonly limitBytes?: number; readonly documentBytes?: number } = {},
): CommitChecklistMutationResult {
  return { ok: false, code, ...extra };
}

/**
 * Применяет одну правку пунктов и персистит её (AC5).
 *
 * Порядок шагов обязателен и описан в шапке модуля. Отказы guard'ов типизированы и
 * не оставляют следов: документ не изменён, строки в `yjs_updates` нет, кадра нет.
 * Исключения — те же, что у `commitLocalUpdate`: `ACCESS_REVOKED` (fence),
 * `MESSAGE_TOO_LARGE` (кадр не кодируется), `TAIL_PERSIST_FAILED` (база не
 * записала).
 */
export async function commitChecklistMutation(
  input: CommitChecklistMutationInput,
  options: CommitChecklistMutationOptions = {},
): Promise<CommitChecklistMutationResult> {
  // Шаг 1: отозванный доступ отвергает правку до кодирования кадра, до открытия
  // базы и до записи — тем же классом отказа, что и `commitLocalUpdate` (AD-32).
  if (isNoteFenced(input.noteId)) {
    throw new ContentError(
      'ACCESS_REVOKED',
      `note ${input.noteId} belongs to a revoked workspace`,
    );
  }

  // Шаг 2: политика перестановки (E10-S3; AD-4, AD-38, AD-43). Стоит после fence
  // и до схемы/мутации/базы: отказ не должен оставить следа, а транзакция на клоне
  // после отказа не открывается вовсе. Валидность документа считается чтением —
  // второго описания формы нет.
  if (input.reorder !== undefined) {
    const policy = resolveReorderPolicy({
      peerCount: input.reorder.peerCount,
      documentValid: isReorderableDocument(input.doc),
    });

    if (!policy.allowed) {
      return refuse(policy.code ?? 'DOCUMENT_SCHEMA_INVALID');
    }
  }

  // Шаг 3: схема на границе (AD-43). Неизвестная версия — read-only и отказ, а не
  // «применить и посмотреть»; посторонние корни и отсутствие `meta` — тоже. Корень
  // `items`, созданный другим типом, Yjs не даёт прочитать — это тот же документ
  // вне схемы, поэтому исход один: типизированный отказ, а не исключение.
  let shape: ReturnType<typeof readDocumentShape>;

  try {
    shape = readDocumentShape(input.doc);
  } catch {
    return refuse('DOCUMENT_SCHEMA_INVALID');
  }

  if (shape === null) {
    return refuse('DOCUMENT_SCHEMA_INVALID');
  }

  if (shape.schemaVersion !== DOCUMENT_SCHEMA_VERSION) {
    return refuse('SCHEMA_UNSUPPORTED');
  }

  if (shape.noteType !== 'CHECKLIST') {
    return refuse('NOTE_TYPE_UNSUPPORTED');
  }

  // Шаг 4: поколение (AD-35). Отсутствие строки проекции — тоже несовпадение:
  // сравнить переданное поколение не с чем, а запись «вслепую» приклеила бы
  // правку к чужой generation.
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  const rows = await db.driver.getAll<{ note_generation: number }>(
    SELECT_NOTE_GENERATION_SQL,
    [input.noteId],
  );

  if (rows[0]?.note_generation !== input.generation) {
    return refuse('GENERATION_MISMATCH');
  }

  // Шаг 5: мутация на клоне. Живой документ не меняется ни при каком исходе, а
  // валидация результата — тем же читателем, что и у экрана.
  const clone = new Y.Doc();
  let update: Uint8Array;
  let itemIds: readonly string[];

  try {
    Y.applyUpdate(clone, Y.encodeStateAsUpdate(input.doc));

    // Вектор снимается с живого документа: всё, что появится в клоне после этого,
    // и есть правка. Клиент клона случаен и не совпадает с клиентом документа,
    // поэтому структуры не смешиваются.
    const vector = Y.encodeStateVector(input.doc);

    clone.transact(() => {
      input.mutation(clone.getArray<unknown>(CHECKLIST_ROOT));
    }, CHECKLIST_EDIT_ORIGIN);

    update = Y.encodeStateAsUpdate(clone, vector);
    itemIds = readChecklistItems(clone).map((item) => item.id);
  } catch (error) {
    if (error instanceof ChecklistSchemaError) {
      return refuse(error.code);
    }

    throw error;
  } finally {
    clone.destroy();
  }

  // Мутация ничего не изменила: строка `yjs_updates` без структур и без delete set
  // засорила бы хвост и «ждала отправки» вечно, поэтому не пишется вовсе.
  const decoded = Y.decodeUpdate(update);

  if (decoded.structs.length === 0 && decoded.ds.clients.size === 0) {
    return {
      ok: true,
      seq: null,
      sent: false,
      itemIds,
      itemCount: itemIds.length,
      bytes: 0,
    };
  }

  // Шаг 6: предел документа — единственное измерение и единственная константа
  // (`readLocalDocumentLimit` берёт `PROTOCOL_LIMITS.maxEncodedDocumentBytes`).
  const limit = readLocalDocumentLimit(input.doc, update);

  if (limit.documentBytes === null) {
    // Апдейт не применяется к клону документа — документ не проходит схему.
    return refuse('DOCUMENT_SCHEMA_INVALID');
  }

  if (limit.exceeded) {
    return {
      ok: false,
      code: 'DOCUMENT_TOO_LARGE',
      limitBytes: limit.limitBytes,
      documentBytes: limit.documentBytes,
    };
  }

  // Шаг 7: применение одной транзакцией и durable-персист до отправки. Документ
  // передаётся в `commitLocalUpdate`: он планирует пересчёт заголовка тем же
  // единственным писателем и с тем же окном дебаунса, что и правка `TEXT` (AD-26,
  // E9-S4). Своего `schedule` здесь нет — иначе у заголовка появилось бы второе
  // окно.
  Y.applyUpdate(input.doc, update, CHECKLIST_EDIT_ORIGIN);

  const committed: CommitLocalUpdateResult = await commitLocalUpdate(
    {
      noteId: input.noteId,
      generation: input.generation,
      update,
      doc: input.doc,
      send: input.send,
    },
    options,
  );

  return {
    ok: true,
    seq: committed.seq,
    sent: committed.sent,
    itemIds,
    itemCount: itemIds.length,
    bytes: update.length,
  };
}

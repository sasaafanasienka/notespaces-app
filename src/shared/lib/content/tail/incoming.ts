/**
 * Приём входящего апдейта: generation-проверка, карантин, персист, применение
 * (E3-S4, AC4, AC5; AD-27, AD-35).
 *
 * Generation **не приходит в кадре**: `SYNC`/`DURABLE_STATE_VECTOR` несут только
 * байты Yjs, а `ERROR` — только `{code, message, fatal}`. Поэтому generation —
 * аргумент вызова: её передаёт вызывающий из `RealtimeTicket.noteGeneration` или
 * из уже открытого документа. Здесь она сравнивается с `notes.note_generation`
 * проекции (AD-35).
 *
 * Что именно приходит на вход. Порт `onUpdate(bytes, meta)` движка S3 отдаёт
 * **сообщение `sync-v1` целиком** (подтип `sync-step-2`/`update` + его payload),
 * а не голый Yjs-апдейт: `handshake.ts` S3 прямо говорит, что разбирает его S4.
 * Поэтому первый шаг — разобрать конверт сообщения и получить байты апдейта,
 * которые и персистятся. Разбор идёт **до** записи: битый конверт не должен
 * оставить в tail строку, которую потом невозможно применить.
 *
 * Две ветки и два порядка:
 * - generation совпала: сначала `appendUpdate` (`quarantined = 0`), потом
 *   `Y.applyUpdate` — ровно тот же принцип «durable before apply», что и в
 *   исходящем пути (AD-5, AD-27). Только после применения пересчитывается
 *   заголовок единственным писателем с дебаунсом 300 мс (AD-26). Если байты
 *   апдейта нечитаемы, строка сохраняется карантинной (`SCHEMA_UNSUPPORTED`), а
 *   не остаётся чистой: иначе каждое открытие заметки падало бы на ней снова;
 * - generation не совпала: строка пишется сразу с `quarantined = 1`, к документу
 *   не применяется, `yjs_snapshot` не трогается вовсе. Автоматического rebase
 *   нет (AD-35): решение принимает пользователь, а не клиент.
 *
 * Движок в `notes` не пишет (AC4): единственная запись проекции в контентном
 * слое — `notes.title` через `titleWriter`.
 *
 * Лимит документа (`maxEncodedDocumentBytes`, 512 KiB) проверяется **до записи**
 * и до применения к настоящему документу (E3-S7, AC3; AD-5): апдейт применяется
 * к клону, и `Y.encodeStateAsUpdate(clone).length` сравнивается с лимитом. Само
 * измерение с E4-S5 живёт в `document/measure.ts`: его же зовёт локальный путь
 * (`tail/outgoing.ts`), второй реализации измерения нет.
 * Поэтому документ сверх лимита не оставляет ни строки в `yjs_updates`, ни
 * изменения в `Y.Doc`: отказ типизирован (`DOCUMENT_TOO_LARGE` с `limitBytes`), а
 * не «применили и не сохранили».
 *
 * Форма документа после апдейта (E10-S4, AC1, AC2; AD-43, AD-44). Тот же клон, на
 * котором считался размер, читается существующим читателем пунктов: если после
 * апдейта два живых пункта имеют один `id`, элемент получил неизвестное поле или
 * `text` перестал быть `Y.Text`, апдейт отвергается **целиком** — типизированный
 * `rejected` с `reason: 'DOCUMENT_SCHEMA_INVALID'` и `code` из словаря читателя.
 * Это не карантин: байты понятны, документ после них не проходит схему v1, и
 * строки в tail'е не появляется вовсе (ни чистой, ни карантинной). `Y.Doc` остаётся
 * байт-в-байт прежним, `notes.title` не пересчитывается, документ не «чинится»
 * (AD-43). Проверка стоит до записи и до применения — иначе отказ оставил бы в
 * хвосте неприменимую строку либо потребовал отката уже изменённого документа
 * (AD-5, AD-34). Второго пути правки это не добавляет: локальные правки идут
 * дверью записи, а не сюда.
 *
 * Проверка не атомарна относительно самого документа: два параллельных вызова
 * для одной заметки могут оба увидеть «влезает» и вместе превысить лимит.
 * Вызывающий обязан сериализовать приёмы для одной заметки — в приложении это
 * делает `noteSession.enqueue` (одна очередь на сессию). Это записано здесь, а
 * не подразумевается: публичная функция не прячет контракт вызова.
 */

import * as decoding from 'lib0/decoding';
import * as Y from 'yjs';

import {
  SYNC_MESSAGE_TYPE,
  readSyncMessageType,
} from '../../../../protocol/sync';
import { PROTOCOL_LIMITS } from '../../../../protocol/limits';
import { ProtocolFrameError } from '../../../../protocol/protocolError';
import { openAppDatabase, writeSavedRevision, type Db } from '../../storage';
import { ContentError } from '../bootstrap';
import { ChecklistReadError, readChecklistItems, type ChecklistErrorCode } from '../checklist/read';
import { copyDocumentWithUpdate, measureDocumentCopy } from '../document/measure';
import { getTitleWriter, type TitleWriter } from '../title/titleWriter';
import { appendUpdate, quarantine } from './tailRepository';
import type { TailQuarantineReason } from './types';

const SELECT_NOTE_GENERATION_SQL = 'SELECT note_generation FROM notes WHERE id = ?';

/** Вход входящего апдейта (AC4, AC5). */
export interface ReceiveRemoteUpdateInput {
  readonly noteId: string;
  /** Поколение из тикета/открытого документа — в кадре его нет. */
  readonly generation: number;
  /**
   * Сообщение `sync-v1` из `SYNC`-кадра — ровно то, что отдаёт порт
   * `onUpdate(bytes, meta)` движка S3. Подтип обязан быть `sync-step-2` или
   * `update`; голый Yjs-апдейт сюда не передаётся (его кодирует S1).
   */
  readonly update: Uint8Array;
  /** Документ, к которому применяется апдейт; владелец — контентный слой. */
  readonly doc: Y.Doc;
  /**
   * Серверная revision сохранённой версии, если она известна вызывающему
   * (`SAVED_UPDATE`). Для `SYNC` step-2/update не передаётся: в кадре её нет.
   */
  readonly savedRevision?: number;
}

/** Зависимости приёма: всё, что тесту нужно подменить. */
export interface ReceiveRemoteUpdateOptions {
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
  /** Писатель заголовка; по умолчанию — общий на процесс (`getTitleWriter`). */
  readonly titleWriter?: TitleWriter;
}

/**
 * Код отказа входящего апдейта по форме документа (E10-S4, AC1, AC2; AD-38).
 *
 * Ровно существующий словарь читателя чек-листа (`CHECKLIST_ERROR_CODES`): дубликат
 * `id`, неизвестное поле, строковый `text` — это уже названные причины, и второй
 * словарь разошёлся бы с первым молча. `DOCUMENT_SCHEMA_INVALID` добавляется
 * только для того, что читатель формы не может назвать кодом (корень `items`,
 * созданный другим типом Yjs): контрактный `DOCUMENT_SCHEMA_INVALID` — это и есть
 * ответ «пост-апдейтный документ не той формы».
 */
export type IncomingDocumentRefusalCode = ChecklistErrorCode | 'DOCUMENT_SCHEMA_INVALID';

/**
 * Итог приёма: применённый апдейт, сохранённый карантин, отказ по пределу
 * документа или отказ по форме документа (AC4, AC5; E3-S7 AC3; E10-S4 AC1–AC3).
 *
 * `reason` есть только у карантина и не хранится в строке: причина — диагностика
 * вызова, а не состояние таблицы (AC1 фиксирует колонки).
 *
 * `rejected: DOCUMENT_TOO_LARGE` — апдейт формально корректен и относится к текущей
 * generation, но документ после него стал бы больше
 * `maxEncodedDocumentBytes`. Такой апдейт **не персистится** (строки, которую
 * нельзя применить, в tail'е не появляется) и не применяется; `limitBytes` и
 * `documentBytes` — типизированная причина отказа для вызывающего (AC3).
 *
 * `rejected: DOCUMENT_SCHEMA_INVALID` — второй типизированный отказ (E10-S4):
 * документ после апдейта не проходит схему v1, то есть `id` перестал быть
 * уникальным или элемент перестал быть контрактным. Это не карантин: байты
 * понятны, а форма отвергнута целиком, поэтому строки нет вообще (ни чистой, ни
 * карантинной), `Y.Doc` байт-в-байт прежний, `titleWriter.schedule` не вызван.
 * `code` несёт конкретную причину формы.
 */
export type ReceiveRemoteUpdateResult =
  | { readonly applied: true; readonly seq: number }
  | {
      readonly applied: false;
      readonly quarantined: true;
      readonly seq: number;
      readonly reason: TailQuarantineReason;
    }
  | {
      readonly applied: false;
      readonly rejected: true;
      readonly reason: 'DOCUMENT_TOO_LARGE';
      /** Лимит контракта, который был бы превышен. */
      readonly limitBytes: number;
      /** Размер документа, каким он стал бы после применения апдейта. */
      readonly documentBytes: number;
    }
  | {
      readonly applied: false;
      readonly rejected: true;
      readonly reason: 'DOCUMENT_SCHEMA_INVALID';
      /** Причина формы из словаря читателя чек-листа (AD-38). */
      readonly code: IncomingDocumentRefusalCode;
    };

/**
 * Достаёт Yjs-апдейт из сообщения `sync-v1` (AC4).
 *
 * Подтип проверяется публичным API S1 (`readSyncMessageType`), а полезная
 * нагрузка читается каноническим для `y-protocols` способом: varUint длины и
 * ровно столько байт, без хвоста. `sync-step-1` — не апдейт: его приём означал
 * бы, что движок позвал порт не для того кадра, и молча применить state vector
 * к документу было бы нельзя.
 *
 * Обновление `update` в S1 пока не экспортирует (`decodeSyncMessage` сразу
 * применяет сообщение к документу, а нам нужен персист **до** применения),
 * поэтому конверт разбирается здесь; сам протокол и его лимиты не меняются.
 */
export function readIncomingUpdate(message: Uint8Array): Uint8Array {
  try {
    const messageType = readSyncMessageType(message);

    if (
      messageType !== SYNC_MESSAGE_TYPE.SYNC_STEP_2 &&
      messageType !== SYNC_MESSAGE_TYPE.UPDATE
    ) {
      throw new ContentError(
        'INVALID_CONTENT_BODY',
        `sync message ${String(messageType)} does not carry an update`,
      );
    }

    const decoder = decoding.createDecoder(message);
    decoding.readVarUint(decoder);
    const update = decoding.readVarUint8Array(decoder);

    if (decoding.hasContent(decoder)) {
      throw new ContentError('INVALID_CONTENT_BODY', 'sync update message has trailing bytes');
    }

    return update;
  } catch (error) {
    if (error instanceof ContentError) {
      throw error;
    }

    if (error instanceof ProtocolFrameError) {
      throw new ContentError('INVALID_CONTENT_BODY', error.message);
    }

    // `lib0` бросает `RangeError` на длине за пределами буфера — это битый
    // конверт, а не сбой базы.
    throw new ContentError(
      'INVALID_CONTENT_BODY',
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * Принимает апдейт от движка (AC4, AC5).
 *
 * Отсутствие строки проекции трактуется как несовпадение generation: сравнить
 * переданное поколение не с чем, а применить апдейт «на всякий случай» значило бы
 * приклеить чужие правки к документу вслепую (AD-35). Строка при этом
 * сохраняется карантинной — материал не теряется.
 */
export async function receiveRemoteUpdate(
  input: ReceiveRemoteUpdateInput,
  options: ReceiveRemoteUpdateOptions = {},
): Promise<ReceiveRemoteUpdateResult> {
  const update = readIncomingUpdate(input.update);
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  const rows = await db.driver.getAll<{ note_generation: number }>(
    SELECT_NOTE_GENERATION_SQL,
    [input.noteId],
  );
  const currentGeneration = rows[0]?.note_generation;

  if (currentGeneration === undefined || currentGeneration !== input.generation) {
    const reason: TailQuarantineReason = 'GENERATION_MISMATCH';
    const seq = await appendQuarantined(db, input, update, reason);

    return { applied: false, quarantined: true, seq, reason };
  }

  // AC3 (E3-S7): размер документа проверяется на клоне **до** записи в tail и до
  // применения к настоящему документу. Иначе «отвергнуть» означало бы либо
  // оставить в БД строку, которую нельзя применить, либо откатывать уже
  // изменённый `Y.Doc` — а состояние обязано остаться прежним.
  //
  // С E10-S4 тот же клон отвечает и на второй вопрос: проходит ли документ схему
  // v1 после апдейта. Порядок — размер, затем форма: существующее ожидание
  // «документ сверх предела → DOCUMENT_TOO_LARGE с limitBytes» не переписывается,
  // а форма читается только у апдейта, который по размеру прошёл.
  const candidate = copyDocumentWithUpdate(input.doc, update);

  if (candidate === null) {
    // Конверт корректен, а байты апдейта — нет: оставить строку чистой значило
    // бы навсегда сломать открытие заметки (её применили бы снова и снова).
    // Строка сохраняется карантинной: это ровно тот случай, когда «содержимое
    // не понять», а решение остаётся за пользователем (AD-35). Настоящий
    // документ не тронут: клон, на котором проверялись байты, уничтожен.
    const seq = await appendQuarantined(db, input, update, 'SCHEMA_UNSUPPORTED');

    return {
      applied: false,
      quarantined: true,
      seq,
      reason: 'SCHEMA_UNSUPPORTED',
    };
  }

  let documentBytes: number | null = null;

  try {
    documentBytes = measureDocumentCopy(candidate);

    if (documentBytes > PROTOCOL_LIMITS.maxEncodedDocumentBytes) {
      return {
        applied: false,
        rejected: true,
        reason: 'DOCUMENT_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
        documentBytes,
      };
    }

    // Форма документа после апдейта (E10-S4, AC1, AC2; AD-43, AD-44). Стоит до
    // записи и до применения: отказ не оставляет ни строки (и ни карантина — это
    // не «непонятные байты», а отвергнутая форма), ни изменения документа, ни
    // пересчёта заголовка. Проверка — существующий читатель чек-листа, второго
    // описания формы нет.
    const refusal = readDocumentSchemaRefusal(candidate);

    if (refusal !== null) {
      return {
        applied: false,
        rejected: true,
        reason: 'DOCUMENT_SCHEMA_INVALID',
        code: refusal,
      };
    }
  } catch {
    // Копия применилась, но не кодируется — тот же исход, что и нечитаемые байты:
    // строка сохраняется карантинной, документ не тронут (поведение E3-S7). Здесь
    // это страховка: кодирование уже применённого клона падать не должно, но
    // «непредставимый» исход обязан остаться типизированным, а не исключением.
    documentBytes = null;
  } finally {
    candidate.destroy();
  }

  if (documentBytes === null) {
    const seq = await appendQuarantined(db, input, update, 'SCHEMA_UNSUPPORTED');

    return {
      applied: false,
      quarantined: true,
      seq,
      reason: 'SCHEMA_UNSUPPORTED',
    };
  }

  let seq: number;
  try {
    seq = await appendUpdate(db.driver, {
      noteId: input.noteId,
      generation: input.generation,
      update,
      // Любой входящий апдейт в 2.0.0 — сохранённая версия сервера, а не
      // локальный черновик. Он не должен попасть в следующий save-пакет.
      published: true,
    });
  } catch (error) {
    throw new ContentError(
      'TAIL_PERSIST_FAILED',
      error instanceof Error ? error.message : String(error),
    );
  }

  // Порядок обязателен (AC4): апдейт уже durable, и только теперь его можно
  // применить. Клон доказал, что байты применяются и лимит не превышен, поэтому
  // падение здесь означало бы расхождение между клоном и документом — на всякий
  // случай оно всё равно не оставляет строку «чистой».
  try {
    Y.applyUpdate(input.doc, update);
  } catch {
    await quarantine(db.driver, {
      noteId: input.noteId,
      generation: input.generation,
      seqs: [seq],
      reason: 'SCHEMA_UNSUPPORTED',
    });

    return {
      applied: false,
      quarantined: true,
      seq,
      reason: 'SCHEMA_UNSUPPORTED',
    };
  }

  (options.titleWriter ?? getTitleWriter()).schedule(input.noteId, input.doc);

  if (input.savedRevision !== undefined) {
    await writeSavedRevision(db.driver, {
      noteId: input.noteId,
      generation: input.generation,
      savedRevision: input.savedRevision,
    });
  }

  return { applied: true, seq };
}

/**
 * Проходит ли документ-копия схему v1 после апдейта (E10-S4, AC1, AC2; AD-43).
 *
 * Читатель — существующий `readChecklistItems`: он же отвергает дубликат `id`,
 * неизвестное поле и строковый `text` на экране и в двери записи, поэтому второго
 * описания формы элемента не появляется (AD-38). Пустой или отсутствующий корень
 * `items` — «пунктов нет», а не отказ: у `TEXT`-документа его и не должно быть.
 *
 * `null` — документ по форме. Код читателя отдаётся как есть (`ChecklistReadError`),
 * а всё остальное — корень `items`, созданный другим типом Yjs, который Yjs не
 * даёт прочитать, — это тот же документ вне схемы v1, поэтому один код:
 * `DOCUMENT_SCHEMA_INVALID`. Документ при этом не «чинится» (AD-43): функция
 * только читает копию, а копия уничтожается вызывающим.
 */
function readDocumentSchemaRefusal(doc: Y.Doc): IncomingDocumentRefusalCode | null {
  try {
    readChecklistItems(doc);

    return null;
  } catch (error) {
    if (error instanceof ChecklistReadError) {
      return error.code;
    }

    return 'DOCUMENT_SCHEMA_INVALID';
  }
}

async function appendQuarantined(
  db: Pick<Db, 'driver'>,
  input: ReceiveRemoteUpdateInput,
  update: Uint8Array,
  reason: TailQuarantineReason,
): Promise<number> {
  try {
    return await appendUpdate(db.driver, {
      noteId: input.noteId,
      generation: input.generation,
      update,
      quarantined: true,
    });
  } catch (error) {
    throw new ContentError(
      'TAIL_PERSIST_FAILED',
      `${reason}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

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
 * к клону, и `Y.encodeStateAsUpdate(clone).length` сравнивается с лимитом.
 * Поэтому документ сверх лимита не оставляет ни строки в `yjs_updates`, ни
 * изменения в `Y.Doc`: отказ типизирован (`DOCUMENT_TOO_LARGE` с `limitBytes`), а
 * не «применили и не сохранили».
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
import { openAppDatabase, type Db } from '../../storage';
import { ContentError } from '../bootstrap';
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
}

/** Зависимости приёма: всё, что тесту нужно подменить. */
export interface ReceiveRemoteUpdateOptions {
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
  /** Писатель заголовка; по умолчанию — общий на процесс (`getTitleWriter`). */
  readonly titleWriter?: TitleWriter;
}

/**
 * Итог приёма: применённый апдейт, сохранённый карантин или отказ по лимиту
 * (AC4, AC5; E3-S7 AC3).
 *
 * `reason` есть только у карантина и не хранится в строке: причина — диагностика
 * вызова, а не состояние таблицы (AC1 фиксирует колонки).
 *
 * `rejected` — третий исход, которого не было в S4: апдейт формально корректен и
 * относится к текущей generation, но документ после него стал бы больше
 * `maxEncodedDocumentBytes`. Такой апдейт **не персистится** (строки, которую
 * нельзя применить, в tail'е не появляется) и не применяется; `limitBytes` и
 * `documentBytes` — типизированная причина отказа для вызывающего (AC3).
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
  const documentBytes = measureDocumentWithUpdate(input.doc, update);

  if (documentBytes === null) {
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

  if (documentBytes > PROTOCOL_LIMITS.maxEncodedDocumentBytes) {
    return {
      applied: false,
      rejected: true,
      reason: 'DOCUMENT_TOO_LARGE',
      limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
      documentBytes,
    };
  }

  let seq: number;
  try {
    seq = await appendUpdate(db.driver, {
      noteId: input.noteId,
      generation: input.generation,
      update,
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

  return { applied: true, seq };
}

/**
 * Размер документа, каким он станет после применения `update` (E3-S7, AC3).
 *
 * Апдейт применяется к **клону**: `Y.Doc` контентного слоя — состояние экрана, и
 * проверка лимита не имеет права его изменить. `null` — байты не применяются
 * (испорченный апдейт): это отдельный исход, карантин, а не «слишком большой
 * документ».
 *
 * Клон собирается из `Y.encodeStateAsUpdate(doc)`, а не из снапшота: в
 * документе могут быть уже применённые, но ещё не скомпактированные апдейты, и
 * размер обязан считаться по фактическому состоянию.
 *
 * Цена проверки: каждый входящий апдейт кодирует текущий документ целиком
 * (O(размер документа)), а не только дельту. Публичного API «сколько байт
 * добавит апдейт» у Yjs нет, поэтому более дешёвой честной проверки не
 * существует; для документа в сотни килобайт это заметная работа на JS-потоке.
 * Если замеры на устройстве покажут проблему, следующий шаг — вести размер
 * документа инкрементально в контентном слое, а не ослаблять guard.
 */
function measureDocumentWithUpdate(doc: Y.Doc, update: Uint8Array): number | null {
  const candidate = new Y.Doc();

  try {
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(candidate, update);

    return Y.encodeStateAsUpdate(candidate).length;
  } catch {
    return null;
  } finally {
    candidate.destroy();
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

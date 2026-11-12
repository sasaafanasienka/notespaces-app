/**
 * `SYNC` (frameType 0) поверх `y-protocols/sync` версии 1.0.7 (AD-15, AD-42).
 *
 * Внутри кадра лежит ровно один message `sync-v1`: varUint subtype
 * (`sync-step-1` 0, `sync-step-2` 1, `update` 2) и его payload с собственной
 * длиной. Собственный код здесь только там, где контракт требует больше, чем
 * умеет библиотека:
 *
 * - лимит `maxEncodedUpdateBytes` проверяется по байтам апдейта **до** того,
 *   как собирается сообщение sync и кадр;
 * - разбор сначала проверяет форму сообщения (subtype известен, длина не
 *   вылезает за буфер, лишних байтов нет), и только потом применяет его к
 *   документу: битый кадр не должен наполовину изменить `Y.Doc`;
 * - любое исключение библиотеки превращается в `ProtocolFrameError`, чтобы
 *   движок не ловил `RangeError` из глубины `lib0`.
 *
 * `Y.Doc` — это документ приложения; кодек его не создаёт и не уничтожает.
 */

import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';

import { assertWithinLimit } from './limits';
import { ProtocolFrameError } from './protocolError';

/** Подтипы `y-protocols/sync-v1`; значения закреплены библиотекой. */
export const SYNC_MESSAGE_TYPE = {
  SYNC_STEP_1: syncProtocol.messageYjsSyncStep1,
  SYNC_STEP_2: syncProtocol.messageYjsSyncStep2,
  UPDATE: syncProtocol.messageYjsUpdate,
} as const;

export type SyncMessageType = (typeof SYNC_MESSAGE_TYPE)[keyof typeof SYNC_MESSAGE_TYPE];

export interface DecodeSyncMessageOptions {
  /** Origin транзакции Yjs: движок отличает свои апдейты от чужих. */
  readonly origin?: unknown;
  /** Обработчик ошибок применения апдейта (передаётся в `y-protocols`). */
  readonly errorHandler?: (error: Error) => void;
}

export interface SyncMessageResult {
  readonly messageType: SyncMessageType;
  /**
   * Сообщение, которое протокол велел отправить в ответ (обычно `sync-step-2`
   * на `sync-step-1`), или `null`, если отвечать нечего.
   */
  readonly reply: Uint8Array | null;
}

/** `sync-step-1`: state vector этого документа, сообщение без кадра. */
export function encodeSyncStep1(doc: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  syncProtocol.writeSyncStep1(encoder, doc);
  return encoding.toUint8Array(encoder);
}

/**
 * `sync-step-1` из готового state vector — без `Y.Doc`.
 *
 * Движок realtime не владеет документом (AD-27): контентный слой отдаёт ему
 * байты `Y.encodeStateVector(doc)` через порт, а конверт собирается здесь.
 * Для того же документа результат байт-в-байт совпадает с `encodeSyncStep1`.
 */
export function encodeSyncStep1FromStateVector(stateVector: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, SYNC_MESSAGE_TYPE.SYNC_STEP_1);
  encoding.writeVarUint8Array(encoder, stateVector);
  return encoding.toUint8Array(encoder);
}

/**
 * `sync-step-2`: недостающие апдейты относительно `stateVector` (по умолчанию —
 * полный документ).
 *
 * Размер апдейта проверяется до сборки сообщения: слишком большой документ
 * отвергается здесь, а не после того, как байты уже лежат в памяти.
 */
export function encodeSyncStep2(doc: Y.Doc, stateVector?: Uint8Array): Uint8Array {
  const update =
    stateVector === undefined
      ? Y.encodeStateAsUpdate(doc)
      : Y.encodeStateAsUpdate(doc, stateVector);

  assertWithinLimit('maxEncodedUpdateBytes', update.length);

  const encoder = encoding.createEncoder();
  syncProtocol.writeSyncStep2(encoder, doc, stateVector);
  return encoding.toUint8Array(encoder);
}

/** `update`: один инкрементальный апдейт, лимит проверяется до кодирования. */
export function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  assertWithinLimit('maxEncodedUpdateBytes', update.length);

  const encoder = encoding.createEncoder();
  syncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

/**
 * Применяет один `sync-v1` message к документу и возвращает ответ, если он есть.
 *
 * Порядок: сначала проверка формы, потом применение. Поэтому кадр с лишними
 * байтами или неизвестным subtype отвергается, не изменив документ.
 */
export function decodeSyncMessage(
  bytes: Uint8Array,
  doc: Y.Doc,
  options: DecodeSyncMessageOptions = {},
): SyncMessageResult {
  const messageType = readSyncMessageType(bytes);
  const decoder = decoding.createDecoder(bytes);
  const encoder = encoding.createEncoder();

  let receivedType: number;
  try {
    receivedType = syncProtocol.readSyncMessage(
      decoder,
      encoder,
      doc,
      options.origin,
      options.errorHandler,
    );
  } catch (error) {
    throw asProtocolFrameError(error, 'malformed sync message');
  }

  if (receivedType !== messageType) {
    // Библиотека прочитала не тот subtype, который мы проверили: это баг
    // версии, а не битый кадр, но наружу всё равно уходит один класс ошибки.
    throw new ProtocolFrameError(
      'BAD_FRAME',
      `sync message type mismatch: expected ${String(messageType)}, got ${String(receivedType)}`,
    );
  }

  const reply = encoding.length(encoder) > 0 ? encoding.toUint8Array(encoder) : null;
  return { messageType, reply };
}

/**
 * Читает subtype одного sync-сообщения, ничего не применяя к документу.
 *
 * Нужен движку: `SYNC`-кадр от сервера бывает `sync-step-2` или `update`, и
 * решение «это апдейт, его надо персистить» принимается по subtype, а не по
 * догадке. Ошибки формы — `ProtocolFrameError`, как и у полного разбора.
 */
export function readSyncMessageType(bytes: Uint8Array): SyncMessageType {
  const decoder = decoding.createDecoder(bytes);

  if (!decoding.hasContent(decoder)) {
    throw new ProtocolFrameError('BAD_FRAME', 'empty sync message');
  }

  let messageType: number;
  try {
    messageType = decoding.readVarUint(decoder);
    if (
      messageType !== SYNC_MESSAGE_TYPE.SYNC_STEP_1 &&
      messageType !== SYNC_MESSAGE_TYPE.SYNC_STEP_2 &&
      messageType !== SYNC_MESSAGE_TYPE.UPDATE
    ) {
      throw new ProtocolFrameError(
        'BAD_FRAME',
        `unknown sync message type ${String(messageType)}`,
      );
    }
    // Длина payload объявлена внутри сообщения; чтение проверяет границу
    // буфера и заодно сдвигает декодер за конец сообщения.
    decoding.readVarUint8Array(decoder);
  } catch (error) {
    throw asProtocolFrameError(error, 'malformed sync message');
  }

  if (decoding.hasContent(decoder)) {
    throw new ProtocolFrameError('BAD_FRAME', 'trailing bytes after sync message');
  }

  return messageType as SyncMessageType;
}

function asProtocolFrameError(error: unknown, context: string): ProtocolFrameError {
  if (error instanceof ProtocolFrameError) {
    return error;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new ProtocolFrameError('BAD_FRAME', `${context}: ${detail}`);
}

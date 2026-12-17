/**
 * `ProtocolError` из `contracts/releases/1.1.0/asyncapi.yaml` (AD-15, AD-38).
 *
 * Здесь живут три разные вещи, которые легко перепутать:
 *
 * 1. `ProtocolErrorBody` — ровно то, что сервер кладёт JSON-ом в `ERROR`-кадр.
 *    Код ограничен перечислением контракта; неизвестный код клиент не
 *    «подставляет» известным, а помечает `UNSUPPORTED` (AD-38: расширение
 *    контракта не должно ломать старый клиент).
 * 2. `PROTOCOL_ERROR_CODES` — десять значений из контракта, в порядке
 *    `asyncapi.yaml`; порядок и состав сверяет `errors.test.ts` построчно.
 * 3. `ProtocolFrameError` — ошибка *кодека*: она не уходит в сеть и означает,
 *    что кадр не удалось собрать или разобрать. `code` — это либо `BAD_FRAME`
 *    (байты не соответствуют контракту), либо `MESSAGE_TOO_LARGE` (превышен
 *    лимит из `limits.ts`), либо `UNSUPPORTED_PROTOCOL` (кадр допустим, но не в
 *    этом направлении).
 *
 * Модуль намеренно ничего не импортирует из React/RN/Expo: только
 * `lib0/string` для UTF-8. Глобальные `TextEncoder`/`TextDecoder` в Hermes не
 * гарантированы, поэтому и кодирование, и декодирование идут через lib0, который
 * сам выбирает нативную реализацию или полифилл. Декодер lib0 строгий
 * (`TextDecoder` с `fatal: true` или `decodeURIComponent(escape(...))`), поэтому
 * невалидный UTF-8 — это исключение декодера, и оно превращается в
 * `ProtocolFrameError('BAD_FRAME')`, а не в `URIError`/`TypeError` наружу.
 */

import { decodeUtf8 as decodeUint8Utf8, encodeUtf8 } from 'lib0/string';

/**
 * Двадцать кодов `components.schemas.ProtocolError.code` контракта 2.0.0
 * (`asyncapi.yaml`), в порядке контракта.
 */
export const PROTOCOL_ERROR_CODES = [
  'BAD_FRAME',
  'UNSUPPORTED_PROTOCOL',
  'UPGRADE_REQUIRED',
  'SCHEMA_VERSION_UNSUPPORTED',
  'DOCUMENT_SCHEMA_INVALID',
  'UNAUTHORIZED',
  'ACCESS_REVOKED',
  'NOTE_DELETED',
  'NOTE_GENERATION_STALE',
  'NOTE_NOT_READY',
  'LEASE_BUSY',
  'LEASE_NOT_HELD',
  'LEASE_EXPIRED',
  'LEASE_RELEASED',
  'LEASE_STALE_FENCE',
  'SAVED_REVISION_CONFLICT',
  'IDEMPOTENCY_KEY_REUSED',
  'WRITE_REQUIRES_SAVE',
  'MESSAGE_TOO_LARGE',
  'INTERNAL_ERROR',
] as const;

export type ProtocolErrorCode = (typeof PROTOCOL_ERROR_CODES)[number];

/**
 * Код для неизвестного значения из будущего/чужого расширения (AD-38).
 *
 * Это не значение перечисления контракта: сервер его не отправляет, клиент
 * ставит его сам, чтобы не выдать неизвестную ошибку за известную.
 */
export const UNSUPPORTED_PROTOCOL_ERROR_CODE = 'UNSUPPORTED';

export type ProtocolErrorBodyCode =
  | ProtocolErrorCode
  | typeof UNSUPPORTED_PROTOCOL_ERROR_CODE;

/** Тело `ERROR`-кадра: `additionalProperties: false`, `required: [code, message, fatal]`. */
export interface ProtocolErrorBody {
  readonly code: ProtocolErrorBodyCode;
  readonly message: string;
  readonly fatal: boolean;
}

/** `maxLength: 512` контракта: более длинное сообщение обрезается при разборе. */
export const PROTOCOL_ERROR_MESSAGE_MAX_LENGTH = 512;

/** Коды ошибок самого кодека (в сеть они не попадают). */
export type ProtocolFrameErrorCode =
  | 'BAD_FRAME'
  | 'MESSAGE_TOO_LARGE'
  | 'UNSUPPORTED_PROTOCOL';

export interface ProtocolFrameErrorOptions {
  /** Для `MESSAGE_TOO_LARGE`: лимит в байтах, который был превышен. */
  readonly limitBytes?: number;
}

/**
 * Типизированная ошибка кодека.
 *
 * Одно из требований стори (AC7): повреждённые байты не должны давать
 * `RangeError`/`TypeError`, потому что движок различает «кадр битый» и «код
 * сломался» и по-разному на них реагирует. Поэтому все проверки байтов
 * заканчиваются этим классом.
 */
export class ProtocolFrameError extends Error {
  readonly code: ProtocolFrameErrorCode;
  readonly limitBytes: number | undefined;

  constructor(
    code: ProtocolFrameErrorCode,
    message: string,
    options: ProtocolFrameErrorOptions = {},
  ) {
    super(message);
    this.name = 'ProtocolFrameError';
    this.code = code;
    this.limitBytes = options.limitBytes;
  }
}

/** Проверка значения из провода: неизвестная строка не является кодом контракта. */
export function isProtocolErrorCode(value: string): value is ProtocolErrorCode {
  return (PROTOCOL_ERROR_CODES as readonly string[]).includes(value);
}

/**
 * Разбирает UTF-8 JSON `ERROR`-кадра в типизированное тело.
 *
 * Битый UTF-8, битый JSON и отсутствие обязательных полей — `BAD_FRAME`, а не
 * исключение парсера: вызывающий получает один и тот же класс ошибки.
 */
export function decodeProtocolError(payload: Uint8Array): ProtocolErrorBody {
  const text = decodeText(payload);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProtocolFrameError('BAD_FRAME', 'protocol error payload is not valid JSON');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ProtocolFrameError('BAD_FRAME', 'protocol error payload must be a JSON object');
  }

  const record = parsed as Record<string, unknown>;
  const { code, message, fatal } = record;

  if (typeof code !== 'string') {
    throw new ProtocolFrameError('BAD_FRAME', 'protocol error code must be a string');
  }
  if (typeof message !== 'string') {
    throw new ProtocolFrameError('BAD_FRAME', 'protocol error message must be a string');
  }
  if (typeof fatal !== 'boolean') {
    throw new ProtocolFrameError('BAD_FRAME', 'protocol error fatal must be a boolean');
  }

  return {
    code: isProtocolErrorCode(code) ? code : UNSUPPORTED_PROTOCOL_ERROR_CODE,
    // Контракт ограничивает длину в символах (code points), а не в UTF-16
    // единицах: обрезаем по code points, а не по `String#length`.
    message: truncateMessage(message),
    fatal,
  };
}

/**
 * Кодирует тело `ERROR`-кадра в UTF-8 JSON.
 *
 * `message` длиннее 512 символов отвергается: контракт объявляет
 * `maxLength: 512`, и молча обрезать чужой текст при отправке нельзя.
 */
export function encodeProtocolError(body: ProtocolErrorBody): Uint8Array {
  if (messageLength(body.message) > PROTOCOL_ERROR_MESSAGE_MAX_LENGTH) {
    throw new ProtocolFrameError(
      'BAD_FRAME',
      `protocol error message is longer than ${String(PROTOCOL_ERROR_MESSAGE_MAX_LENGTH)} characters`,
    );
  }

  return encodeUtf8(
    JSON.stringify({ code: body.code, message: body.message, fatal: body.fatal }),
  );
}

function decodeText(payload: Uint8Array): string {
  try {
    return decodeUint8Utf8(payload);
  } catch {
    // Нативный `TextDecoder` с `fatal: true` бросает `TypeError`, polyfill
    // lib0 — `URIError`. Наружу оба обязаны выглядеть одинаково.
    throw new ProtocolFrameError('BAD_FRAME', 'protocol error payload is not valid UTF-8');
  }
}

/** Длина в символах (code points), как считает `maxLength` JSON Schema. */
function messageLength(message: string): number {
  return Array.from(message).length;
}

function truncateMessage(message: string): string {
  return Array.from(message)
    .slice(0, PROTOCOL_ERROR_MESSAGE_MAX_LENGTH)
    .join('');
}

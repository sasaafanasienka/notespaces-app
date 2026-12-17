/**
 * Кадры `notespaces-yjs-v2` (AD-42, AD-59): lib0 varUint `frameType` + payload.
 *
 * Конверт 2.0.0:
 *
 * - `SYNC` (0) и `AWARENESS` (1) — `frameType` и сразу один message протокола
 *   `y-protocols`; собственной длины у них нет, потому что «остаток кадра» и
 *   есть этот message.
 * - `DURABLE_STATE_VECTOR` (2), `PING`/`PONG` (3), `ERROR` (127) — varUint длина
 *   и ровно столько байт.
 * - `SAVE` (4), `SAVE_RESULT` (5), `LEASE_STATE` (6), `SAVED_UPDATE` (7) —
 *   varUint длина и UTF-8 JSON тела кадра из `asyncapi.yaml` 2.0.0.
 *
 * Направление — часть контракта, а не догадка из байтов: `PING` и `PONG` имеют
 * один `frameType = 3` и различаются только тем, в какую сторону едет кадр.
 * Поэтому `encodeFrame`/`decodeFrame` требуют `direction` явно. `SYNC` в v2 —
 * только просмотр: сервер отклоняет клиентский `SYNC` update/step-2 как
 * `WRITE_REQUIRES_SAVE`; запись идёт исключительно кадром `SAVE`.
 */

import { decodeUtf8 as decodeUint8Utf8, encodeUtf8 } from 'lib0/string';

import { assertWithinLimit } from './limits';
import {
  ProtocolFrameError,
  decodeProtocolError,
  encodeProtocolError,
  type ProtocolErrorBody,
} from './protocolError';

/** Единственная константа сабпротокола 2.0.0: на неё ссылаются движок и тесты. */
export const SUB_PROTOCOL = 'notespaces-yjs-v2';

/** Имя константы для WS-upgrade: то же самое значение, без второго литерала. */
export const REALTIME_SUBPROTOCOL = SUB_PROTOCOL;

/**
 * Числовые `frameType` контракта 2.0.0.
 *
 * `PING` и `PONG` намеренно делят значение 3: это одна и та же запись конверта,
 * смысл задаёт направление.
 */
export const FRAME_TYPE = {
  SYNC: 0,
  AWARENESS: 1,
  DURABLE_STATE_VECTOR: 2,
  PING: 3,
  PONG: 3,
  SAVE: 4,
  SAVE_RESULT: 5,
  LEASE_STATE: 6,
  SAVED_UPDATE: 7,
  ERROR: 127,
} as const;

export type FrameDirection = 'client-to-server' | 'server-to-client';

export interface FrameOptions {
  readonly direction: FrameDirection;
}

/**
 * `SaveBatchRequest` из `asyncapi.yaml` 2.0.0.
 *
 * Поля — ровно контракт: `editSessionId`, `fence`, `baseSavedRevision`,
 * `requestId`, `update` (base64). `additionalProperties: false`.
 */
export interface SaveBatchRequest {
  readonly editSessionId: string;
  readonly fence: number;
  readonly baseSavedRevision: number;
  readonly requestId: string;
  /** Base64 Yjs-апдейт (полный пакет префикса хвоста); предел — в `limits.ts`. */
  readonly update: string;
}

/** Ошибка внутри `SaveResultFrame`: код строкой, неизвестное не подменяется. */
export interface SaveResultFrameError {
  readonly code: string;
  readonly message?: string;
  readonly fatal: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** `SaveResultFrame` из `asyncapi.yaml` 2.0.0. */
export interface SaveResultFrameBody {
  readonly requestId: string;
  /** `SAVED`/`REJECTED`; неизвестное значение сохраняется строкой (AD-38). */
  readonly status: string;
  readonly savedRevision?: number;
  readonly stateVector?: string;
  readonly duplicate?: boolean;
  readonly error?: SaveResultFrameError;
}

/** Аренда в `LeaseStateFrame`: поля `EditLease`, дополнительные свойства допустимы. */
export interface LeaseStateLease {
  readonly fence: number;
  readonly holderUserId: string;
  readonly editSessionId: string;
  readonly expiresAt: string;
  readonly noteGeneration: number;
  readonly workspaceAuthorizationEpoch: number;
  readonly noteId?: string;
  readonly acquiredAt?: string;
  readonly [key: string]: unknown;
}

/** `LeaseStateFrame` из `asyncapi.yaml` 2.0.0. */
export interface LeaseStateFrameBody {
  readonly noteId: string;
  /** `FREE`/`BUSY`; неизвестное значение сохраняется строкой (AD-38). */
  readonly state: string;
  readonly lease: LeaseStateLease | null;
  readonly savedRevision: number;
  readonly noteGeneration: number;
}

/** `SavedUpdateFrame` из `asyncapi.yaml` 2.0.0. */
export interface SavedUpdateFrameBody {
  readonly noteId: string;
  readonly savedRevision: number;
  readonly update: string;
}

export interface SyncFrame {
  readonly frameType: 'SYNC';
  /** Ровно один message `y-protocols/sync` (subtype + его длина). */
  readonly payload: Uint8Array;
}

export interface AwarenessFrame {
  readonly frameType: 'AWARENESS';
  /** Ровно один update `y-protocols/awareness`. */
  readonly payload: Uint8Array;
}

export interface DurableStateVectorFrame {
  readonly frameType: 'DURABLE_STATE_VECTOR';
  /** Байты `Y.encodeStateVector(doc)`. */
  readonly payload: Uint8Array;
}

export interface PingFrame {
  readonly frameType: 'PING';
  /** Непрозрачные байты: сервер обязан вернуть их как есть. */
  readonly payload: Uint8Array;
}

export interface PongFrame {
  readonly frameType: 'PONG';
  readonly payload: Uint8Array;
}

export interface SaveFrame {
  readonly frameType: 'SAVE';
  readonly batch: SaveBatchRequest;
}

export interface SaveResultFrame {
  readonly frameType: 'SAVE_RESULT';
  readonly result: SaveResultFrameBody;
}

export interface LeaseStateFrame {
  readonly frameType: 'LEASE_STATE';
  readonly observation: LeaseStateFrameBody;
}

export interface SavedUpdateFrame {
  readonly frameType: 'SAVED_UPDATE';
  readonly saved: SavedUpdateFrameBody;
}

export interface ErrorFrame {
  readonly frameType: 'ERROR';
  readonly error: ProtocolErrorBody;
}

export type ProtocolFrame =
  | SyncFrame
  | AwarenessFrame
  | DurableStateVectorFrame
  | PingFrame
  | PongFrame
  | SaveFrame
  | SaveResultFrame
  | LeaseStateFrame
  | SavedUpdateFrame
  | ErrorFrame;

export type FrameType = ProtocolFrame['frameType'];

/** Максимум lib0 varUint для 32-битного значения: больше — переполнение. */
const MAX_VAR_UINT = 0xffffffff;

/** ULID из контракта: 26 символов Crockford base32 в верхнем регистре. */
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export function encodeFrame(frame: ProtocolFrame, options: FrameOptions): Uint8Array {
  assertDirectionAllowed(frame.frameType, options.direction);

  switch (frame.frameType) {
    case 'SYNC':
      return encodeOpaqueFrame(FRAME_TYPE.SYNC, frame.payload);
    case 'AWARENESS':
      // Awareness — самый маленький лимит; проверяем payload, а не только кадр.
      assertWithinLimit('maxAwarenessBytes', frame.payload.length);
      return encodeOpaqueFrame(FRAME_TYPE.AWARENESS, frame.payload);
    case 'DURABLE_STATE_VECTOR':
      return encodeLengthPrefixedFrame(FRAME_TYPE.DURABLE_STATE_VECTOR, frame.payload);
    case 'PING':
      return encodeLengthPrefixedFrame(FRAME_TYPE.PING, frame.payload);
    case 'PONG':
      return encodeLengthPrefixedFrame(FRAME_TYPE.PONG, frame.payload);
    case 'SAVE':
      return encodeLengthPrefixedFrame(
        FRAME_TYPE.SAVE,
        encodeJson(validateSaveBatch(frame.batch)),
      );
    case 'SAVE_RESULT':
      return encodeLengthPrefixedFrame(
        FRAME_TYPE.SAVE_RESULT,
        encodeJson(validateSaveResult(frame.result)),
      );
    case 'LEASE_STATE':
      return encodeLengthPrefixedFrame(
        FRAME_TYPE.LEASE_STATE,
        encodeJson(validateLeaseState(frame.observation)),
      );
    case 'SAVED_UPDATE':
      return encodeLengthPrefixedFrame(
        FRAME_TYPE.SAVED_UPDATE,
        encodeJson(validateSavedUpdate(frame.saved)),
      );
    case 'ERROR':
      return encodeLengthPrefixedFrame(
        FRAME_TYPE.ERROR,
        encodeProtocolError(frame.error),
      );
  }
}

export function decodeFrame(bytes: Uint8Array, options: FrameOptions): ProtocolFrame {
  // Лимит входящего кадра — до любого разбора: 1 MiB отвергается, 1 MiB + 1 байт нет.
  assertWithinLimit('maxInboundFrameBytes', bytes.length);

  if (bytes.length === 0) {
    throw new ProtocolFrameError('BAD_FRAME', 'empty frame');
  }

  const { value: frameType, offset } = readVarUint(bytes, 0);

  switch (frameType) {
    case FRAME_TYPE.SYNC: {
      if (offset === bytes.length) {
        throw new ProtocolFrameError('BAD_FRAME', 'SYNC frame without a sync message');
      }
      return { frameType: 'SYNC', payload: bytes.subarray(offset) };
    }
    case FRAME_TYPE.AWARENESS: {
      if (offset === bytes.length) {
        throw new ProtocolFrameError(
          'BAD_FRAME',
          'AWARENESS frame without an awareness update',
        );
      }
      const payload = bytes.subarray(offset);
      assertWithinLimit('maxAwarenessBytes', payload.length);
      return { frameType: 'AWARENESS', payload };
    }
    case FRAME_TYPE.DURABLE_STATE_VECTOR: {
      assertDirectionAllowed('DURABLE_STATE_VECTOR', options.direction);
      return {
        frameType: 'DURABLE_STATE_VECTOR',
        payload: readLengthPrefixedPayload(bytes, offset),
      };
    }
    // `PONG` — то же значение 3: направление задаёт смысл кадра.
    case FRAME_TYPE.PING: {
      const payload = readLengthPrefixedPayload(bytes, offset);
      return options.direction === 'client-to-server'
        ? { frameType: 'PING', payload }
        : { frameType: 'PONG', payload };
    }
    case FRAME_TYPE.SAVE: {
      assertDirectionAllowed('SAVE', options.direction);
      return {
        frameType: 'SAVE',
        batch: parseJsonFrame(
          readLengthPrefixedPayload(bytes, offset),
          'SAVE',
          validateSaveBatch,
        ),
      };
    }
    case FRAME_TYPE.SAVE_RESULT: {
      assertDirectionAllowed('SAVE_RESULT', options.direction);
      return {
        frameType: 'SAVE_RESULT',
        result: parseJsonFrame(
          readLengthPrefixedPayload(bytes, offset),
          'SAVE_RESULT',
          validateSaveResult,
        ),
      };
    }
    case FRAME_TYPE.LEASE_STATE: {
      assertDirectionAllowed('LEASE_STATE', options.direction);
      return {
        frameType: 'LEASE_STATE',
        observation: parseJsonFrame(
          readLengthPrefixedPayload(bytes, offset),
          'LEASE_STATE',
          validateLeaseState,
        ),
      };
    }
    case FRAME_TYPE.SAVED_UPDATE: {
      assertDirectionAllowed('SAVED_UPDATE', options.direction);
      return {
        frameType: 'SAVED_UPDATE',
        saved: parseJsonFrame(
          readLengthPrefixedPayload(bytes, offset),
          'SAVED_UPDATE',
          validateSavedUpdate,
        ),
      };
    }
    case FRAME_TYPE.ERROR: {
      assertDirectionAllowed('ERROR', options.direction);
      const payload = readLengthPrefixedPayload(bytes, offset);
      return { frameType: 'ERROR', error: decodeProtocolError(payload) };
    }
    default:
      throw new ProtocolFrameError('BAD_FRAME', `unknown frameType ${String(frameType)}`);
  }
}

/** Клиентский кадр: те же байты `03 03 61 62 63` читаются как `PING`. */
export function decodeClientFrame(bytes: Uint8Array): ProtocolFrame {
  return decodeFrame(bytes, { direction: 'client-to-server' });
}

/** Серверный кадр: те же байты `03 03 61 62 63` читаются как `PONG`. */
export function decodeServerFrame(bytes: Uint8Array): ProtocolFrame {
  return decodeFrame(bytes, { direction: 'server-to-client' });
}

export function encodeClientFrame(frame: ProtocolFrame): Uint8Array {
  return encodeFrame(frame, { direction: 'client-to-server' });
}

export function encodeServerFrame(frame: ProtocolFrame): Uint8Array {
  return encodeFrame(frame, { direction: 'server-to-client' });
}

function encodeOpaqueFrame(typeCode: number, payload: Uint8Array): Uint8Array {
  // SYNC/AWARENESS: payload занимает весь остаток кадра.
  const total = varUintByteLength(typeCode) + payload.length;
  assertWithinLimit('maxInboundFrameBytes', total);

  const bytes = new Uint8Array(total);
  const offset = writeVarUint(bytes, 0, typeCode);
  bytes.set(payload, offset);
  return bytes;
}

function encodeLengthPrefixedFrame(typeCode: number, payload: Uint8Array): Uint8Array {
  const total =
    varUintByteLength(typeCode) + varUintByteLength(payload.length) + payload.length;
  assertWithinLimit('maxInboundFrameBytes', total);

  const bytes = new Uint8Array(total);
  let offset = writeVarUint(bytes, 0, typeCode);
  offset = writeVarUint(bytes, offset, payload.length);
  bytes.set(payload, offset);
  return bytes;
}

function encodeJson(value: unknown): Uint8Array {
  return encodeUtf8(JSON.stringify(value));
}

function parseJsonFrame<T>(
  payload: Uint8Array,
  name: string,
  validate: (value: unknown) => T,
): T {
  let text: string;
  try {
    text = decodeUint8Utf8(payload);
  } catch {
    throw new ProtocolFrameError('BAD_FRAME', `${name} payload is not valid UTF-8`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProtocolFrameError('BAD_FRAME', `${name} payload is not valid JSON`);
  }

  try {
    return validate(parsed);
  } catch (error) {
    if (error instanceof ProtocolFrameError) throw error;
    throw new ProtocolFrameError('BAD_FRAME', `${name} payload does not match the contract`);
  }
}

function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProtocolFrameError('BAD_FRAME', `${name} must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function requireString(record: Record<string, unknown>, field: string, name: string): string {
  const value = record[field];
  if (typeof value !== 'string') {
    throw new ProtocolFrameError('BAD_FRAME', `${name}.${field} must be a string`);
  }
  return value;
}

function requireInteger(
  record: Record<string, unknown>,
  field: string,
  name: string,
  minimum: number,
): number {
  const value = record[field];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < minimum) {
    throw new ProtocolFrameError(
      'BAD_FRAME',
      `${name}.${field} must be an integer >= ${String(minimum)}`,
    );
  }
  return value;
}

function optionalInteger(
  record: Record<string, unknown>,
  field: string,
  name: string,
  minimum: number,
): number | undefined {
  if (record[field] === undefined) return undefined;
  return requireInteger(record, field, name, minimum);
}

function optionalString(
  record: Record<string, unknown>,
  field: string,
  name: string,
): string | undefined {
  if (record[field] === undefined) return undefined;
  return requireString(record, field, name);
}

function optionalBoolean(
  record: Record<string, unknown>,
  field: string,
  name: string,
): boolean | undefined {
  const value = record[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new ProtocolFrameError('BAD_FRAME', `${name}.${field} must be a boolean`);
  }
  return value;
}

function validateBase64Update(value: string, name: string): string {
  if (value.length < 4 || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) {
    throw new ProtocolFrameError('BAD_FRAME', `${name} must be canonical base64`);
  }
  // Лимит base64-длины — из общего источника (`protocol/limits.ts`).
  assertWithinLimit('maxSaveUpdateBase64Chars', value.length);
  return value;
}

function validateSaveBatch(value: unknown): SaveBatchRequest {
  const record = requireRecord(value, 'SAVE');
  const editSessionId = requireString(record, 'editSessionId', 'SAVE');
  const fence = requireInteger(record, 'fence', 'SAVE', 1);
  const baseSavedRevision = requireInteger(record, 'baseSavedRevision', 'SAVE', 0);
  const requestId = requireString(record, 'requestId', 'SAVE');
  const update = validateBase64Update(requireString(record, 'update', 'SAVE'), 'SAVE.update');

  if (!ULID_PATTERN.test(editSessionId)) {
    throw new ProtocolFrameError('BAD_FRAME', 'SAVE.editSessionId must be a ULID');
  }
  if (!ULID_PATTERN.test(requestId)) {
    throw new ProtocolFrameError('BAD_FRAME', 'SAVE.requestId must be a ULID');
  }

  return { editSessionId, fence, baseSavedRevision, requestId, update };
}

function validateSaveResult(value: unknown): SaveResultFrameBody {
  const record = requireRecord(value, 'SAVE_RESULT');
  const requestId = requireString(record, 'requestId', 'SAVE_RESULT');
  const status = requireString(record, 'status', 'SAVE_RESULT');
  if (status !== 'SAVED' && status !== 'REJECTED') {
    throw new ProtocolFrameError('BAD_FRAME', `SAVE_RESULT.status is not known: ${status}`);
  }
  const savedRevision = optionalInteger(record, 'savedRevision', 'SAVE_RESULT', 1);
  const stateVector = optionalString(record, 'stateVector', 'SAVE_RESULT');
  const duplicate = optionalBoolean(record, 'duplicate', 'SAVE_RESULT');

  let error: SaveResultFrameError | undefined;
  if (record['error'] !== undefined) {
    const rawError = requireRecord(record['error'], 'SAVE_RESULT.error');
    const code = requireString(rawError, 'code', 'SAVE_RESULT.error');
    const fatal = rawError['fatal'];
    if (typeof fatal !== 'boolean') {
      throw new ProtocolFrameError('BAD_FRAME', 'SAVE_RESULT.error.fatal must be a boolean');
    }
    const message = optionalString(rawError, 'message', 'SAVE_RESULT.error');
    const details = rawError['details'];
    if (details !== undefined && (details === null || typeof details !== 'object' || Array.isArray(details))) {
      throw new ProtocolFrameError('BAD_FRAME', 'SAVE_RESULT.error.details must be an object');
    }
    error = {
      code,
      fatal,
      ...(message === undefined ? {} : { message }),
      ...(details === undefined ? {} : { details: details as Readonly<Record<string, unknown>> }),
    };
  }

  return {
    requestId,
    status,
    ...(savedRevision === undefined ? {} : { savedRevision }),
    ...(stateVector === undefined ? {} : { stateVector }),
    ...(duplicate === undefined ? {} : { duplicate }),
    ...(error === undefined ? {} : { error }),
  };
}

function validateLease(record: Record<string, unknown>): LeaseStateLease {
  const lease: Record<string, unknown> = {};
  const requiredStrings = ['holderUserId', 'editSessionId', 'expiresAt'] as const;
  const fence = requireInteger(record, 'fence', 'LEASE_STATE.lease', 1);
  const noteGeneration = requireInteger(record, 'noteGeneration', 'LEASE_STATE.lease', 1);
  const workspaceAuthorizationEpoch = requireInteger(
    record,
    'workspaceAuthorizationEpoch',
    'LEASE_STATE.lease',
    1,
  );

  for (const field of requiredStrings) {
    lease[field] = requireString(record, field, 'LEASE_STATE.lease');
  }

  // Опциональные поля `EditLease` и необязательные расширения сохраняются.
  for (const [key, value] of Object.entries(record)) {
    if (key === 'fence' || key === 'noteGeneration' || key === 'workspaceAuthorizationEpoch') continue;
    if (requiredStrings.includes(key as (typeof requiredStrings)[number])) continue;
    lease[key] = value;
  }

  return {
    fence,
    noteGeneration,
    workspaceAuthorizationEpoch,
    ...lease,
  } as LeaseStateLease;
}

function validateLeaseState(value: unknown): LeaseStateFrameBody {
  const record = requireRecord(value, 'LEASE_STATE');
  const noteId = requireString(record, 'noteId', 'LEASE_STATE');
  const state = requireString(record, 'state', 'LEASE_STATE');
  if (state !== 'FREE' && state !== 'BUSY') {
    throw new ProtocolFrameError('BAD_FRAME', `LEASE_STATE.state is not known: ${state}`);
  }
  const savedRevision = requireInteger(record, 'savedRevision', 'LEASE_STATE', 0);
  const noteGeneration = requireInteger(record, 'noteGeneration', 'LEASE_STATE', 1);
  const rawLease = record['lease'];
  let lease: LeaseStateLease | null;
  if (rawLease === null) {
    lease = null;
  } else {
    lease = validateLease(requireRecord(rawLease, 'LEASE_STATE.lease'));
  }

  return { noteId, state, lease, savedRevision, noteGeneration };
}

function validateSavedUpdate(value: unknown): SavedUpdateFrameBody {
  const record = requireRecord(value, 'SAVED_UPDATE');
  const noteId = requireString(record, 'noteId', 'SAVED_UPDATE');
  const savedRevision = requireInteger(record, 'savedRevision', 'SAVED_UPDATE', 1);
  const update = validateBase64Update(
    requireString(record, 'update', 'SAVED_UPDATE'),
    'SAVED_UPDATE.update',
  );

  return { noteId, savedRevision, update };
}

/**
 * Читает `varUint length` + ровно `length` байт и требует, чтобы кадр на этом
 * закончился.
 */
function readLengthPrefixedPayload(bytes: Uint8Array, offset: number): Uint8Array {
  const { value: length, offset: payloadStart } = readVarUint(bytes, offset);
  const end = payloadStart + length;

  if (end > bytes.length) {
    throw new ProtocolFrameError(
      'BAD_FRAME',
      `declared length ${String(length)} exceeds remaining ${String(bytes.length - payloadStart)} bytes`,
    );
  }
  if (end < bytes.length) {
    throw new ProtocolFrameError(
      'BAD_FRAME',
      `trailing bytes after payload: ${String(bytes.length - end)}`,
    );
  }

  return bytes.subarray(payloadStart, end);
}

function assertDirectionAllowed(frameType: FrameType, direction: FrameDirection): void {
  const serverOnly =
    frameType === 'DURABLE_STATE_VECTOR' ||
    frameType === 'ERROR' ||
    frameType === 'PONG' ||
    frameType === 'SAVE_RESULT' ||
    frameType === 'LEASE_STATE' ||
    frameType === 'SAVED_UPDATE';
  const clientOnly = frameType === 'PING' || frameType === 'SAVE';

  const illegal =
    (serverOnly && direction !== 'server-to-client') ||
    (clientOnly && direction !== 'client-to-server');

  if (illegal) {
    throw new ProtocolFrameError(
      'UNSUPPORTED_PROTOCOL',
      `${frameType} frame is not allowed in direction ${direction}`,
    );
  }
}

/** Длина varUint в байтах — нужна, чтобы посчитать размер кадра до аллокации. */
function varUintByteLength(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_VAR_UINT) {
    throw new ProtocolFrameError('BAD_FRAME', `varUint value is out of range: ${String(value)}`);
  }

  let length = 1;
  let rest = value;
  while (rest >= 0x80) {
    rest = Math.floor(rest / 0x80);
    length += 1;
  }
  return length;
}

function writeVarUint(bytes: Uint8Array, offset: number, value: number): number {
  let rest = value;
  let position = offset;

  while (rest >= 0x80) {
    bytes[position] = (rest % 0x80) + 0x80;
    position += 1;
    rest = Math.floor(rest / 0x80);
  }
  bytes[position] = rest;
  return position + 1;
}

interface VarUintReader {
  readonly value: number;
  readonly offset: number;
}

/**
 * Строгий lib0 varUint: максимум 5 байт, значение ≤ 2^32 − 1.
 */
function readVarUint(bytes: Uint8Array, offset: number): VarUintReader {
  let value = 0;
  let multiplier = 1;
  let position = offset;

  for (let index = 0; ; index += 1) {
    if (position >= bytes.length) {
      throw new ProtocolFrameError('BAD_FRAME', 'truncated varUint');
    }

    const byte = bytes[position] as number;
    position += 1;

    // Пятый байт несёт биты 28..34: без continuation и не больше 0x0F,
    // иначе значение вышло за 2^32 − 1.
    if (index === 4 && (byte > 0x0f || (byte & 0x80) !== 0)) {
      throw new ProtocolFrameError('BAD_FRAME', 'varUint overflow: value exceeds 2^32 - 1');
    }

    value += (byte & 0x7f) * multiplier;

    if ((byte & 0x80) === 0) {
      return { value, offset: position };
    }

    multiplier *= 0x80;

    if (value > MAX_VAR_UINT) {
      throw new ProtocolFrameError('BAD_FRAME', 'varUint overflow: value exceeds 2^32 - 1');
    }
  }
}

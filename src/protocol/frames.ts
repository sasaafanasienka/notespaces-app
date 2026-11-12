/**
 * Кадры `notespaces-yjs-v1` (AD-42): lib0 varUint `frameType` + payload.
 *
 * Конверт один и тот же для всех кадров:
 *
 * - `SYNC` (0) и `AWARENESS` (1) — `frameType` и сразу один message протокола
 *   `y-protocols`; собственной длины у них нет, потому что «остаток кадра» и
 *   есть этот message.
 * - `DURABLE_STATE_VECTOR` (2), `PING`/`PONG` (3), `ERROR` (127) —
 *   `frameType`, varUint длина и ровно столько байт.
 *
 * Направление — часть контракта, а не догадка из байтов: `PING` и `PONG` имеют
 * один `frameType = 3` и различаются только тем, в какую сторону едет кадр.
 * Поэтому `encodeFrame`/`decodeFrame` требуют `direction` явно, а не пытаются
 * восстановить его по содержимому. Дополнительно направление проверяется:
 * сервер не присылает `PING`, клиент не присылает `DURABLE_STATE_VECTOR` или
 * `ERROR` — такой кадр отвергается как `UNSUPPORTED_PROTOCOL`, а не молча
 * переинтерпретируется.
 *
 * Ни один разбор не читает за границей буфера: каждый varUint и каждая длина
 * проверяются по `bytes.length`, `Uint8Array#subarray` даёт представление без
 * копии, а `byteOffset` уважается, потому что мы работаем только через
 * индексы массива.
 */

import { assertWithinLimit } from './limits';
import {
  ProtocolFrameError,
  decodeProtocolError,
  encodeProtocolError,
  type ProtocolErrorBody,
} from './protocolError';

/** Единственная константа сабпротокола: на неё ссылаются движок и тесты. */
export const SUB_PROTOCOL = 'notespaces-yjs-v1';

/** Имя константы для WS-upgrade: то же самое значение, без второго литерала. */
export const REALTIME_SUBPROTOCOL = SUB_PROTOCOL;

/**
 * Числовые `frameType` контракта 1.1.0.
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
  ERROR: 127,
} as const;

export type FrameDirection = 'client-to-server' | 'server-to-client';

export interface FrameOptions {
  readonly direction: FrameDirection;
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
  | ErrorFrame;

export type FrameType = ProtocolFrame['frameType'];

/** Максимум lib0 varUint для 32-битного значения: больше — переполнение. */
const MAX_VAR_UINT = 0xffffffff;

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

/**
 * Читает `varUint length` + ровно `length` байт и требует, чтобы кадр на этом
 * закончился. Так «длина больше остатка» и «лишние байты после payload» — две
 * разные диагностики, но обе типизированные.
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
  const illegal =
    (frameType === 'DURABLE_STATE_VECTOR' && direction !== 'server-to-client') ||
    (frameType === 'ERROR' && direction !== 'server-to-client') ||
    (frameType === 'PONG' && direction !== 'server-to-client') ||
    (frameType === 'PING' && direction !== 'client-to-server');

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
 *
 * `lib0/decoding` на обрезанных данных бросает `RangeError` или читает
 * `undefined`; здесь каждая граница — это `ProtocolFrameError`, как требует
 * AC7.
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

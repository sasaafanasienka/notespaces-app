/**
 * `PING`/`PONG` (frameType 3) — keepalive без содержимого протокола.
 *
 * Обе функции возвращают готовый кадр: `frameType`, varUint длина, байты.
 * Байты `encodePing('abc')` и `encodePong('abc')` совпадают, потому что
 * контракт различает их только направлением; поэтому декодер тоже принимает
 * направление, а не угадывает его.
 */

import { encodeUtf8 } from 'lib0/string';

import { ProtocolFrameError } from './protocolError';
import { decodeFrame, encodeFrame } from './frames';

export type PingPayload = string | Uint8Array;

/** Кадр `PING` (client-to-server): `03 03 61 62 63` для `'abc'`. */
export function encodePing(payload: PingPayload): Uint8Array {
  return encodeFrame(
    { frameType: 'PING', payload: toBytes(payload) },
    { direction: 'client-to-server' },
  );
}

/** Кадр `PONG` (server-to-client): те же байты, что и у `PING`. */
export function encodePong(payload: PingPayload): Uint8Array {
  return encodeFrame(
    { frameType: 'PONG', payload: toBytes(payload) },
    { direction: 'server-to-client' },
  );
}

/** Читает `PING`-кадр и отдаёт его payload как есть. */
export function decodePing(bytes: Uint8Array): Uint8Array {
  const frame = decodeFrame(bytes, { direction: 'client-to-server' });
  if (frame.frameType !== 'PING') {
    throw new ProtocolFrameError('BAD_FRAME', `expected PING frame, got ${frame.frameType}`);
  }
  return frame.payload;
}

/** Читает `PONG`-кадр и отдаёт его payload как есть. */
export function decodePong(bytes: Uint8Array): Uint8Array {
  const frame = decodeFrame(bytes, { direction: 'server-to-client' });
  if (frame.frameType !== 'PONG') {
    throw new ProtocolFrameError('BAD_FRAME', `expected PONG frame, got ${frame.frameType}`);
  }
  return frame.payload;
}

function toBytes(payload: PingPayload): Uint8Array {
  // UTF-8 через lib0: в Hermes глобального TextEncoder нет.
  return typeof payload === 'string' ? encodeUtf8(payload) : payload;
}

/**
 * `DURABLE_STATE_VECTOR` (frameType 2) — единственный серверный сигнал, по
 * которому клиент имеет право компактить (AD-5).
 *
 * Кадр: `frameType`, varUint длина, ровно `length` байт
 * `Y.encodeStateVector(serverDoc)`. Пустой state vector — это один байт `0x00`,
 * поэтому пустой DV-кадр выглядит как `02 01 00` (один из трёх контрактных
 * векторов).
 *
 * Семантика «durable» живёт не здесь: кодек только кодирует/декодирует байты,
 * а решение «компактить можно, когда `Y.diffUpdate(pending, dv)` пуст» — S5.
 */

import { ProtocolFrameError } from './protocolError';
import { decodeFrame, encodeFrame } from './frames';

/** Кадр `DURABLE_STATE_VECTOR` (server-to-client) из байтов state vector. */
export function encodeDurableStateVector(stateVector: Uint8Array): Uint8Array {
  return encodeFrame(
    { frameType: 'DURABLE_STATE_VECTOR', payload: stateVector },
    { direction: 'server-to-client' },
  );
}

/** Читает `DURABLE_STATE_VECTOR` и отдаёт байты state vector как есть. */
export function decodeDurableStateVector(bytes: Uint8Array): Uint8Array {
  const frame = decodeFrame(bytes, { direction: 'server-to-client' });
  if (frame.frameType !== 'DURABLE_STATE_VECTOR') {
    throw new ProtocolFrameError(
      'BAD_FRAME',
      `expected DURABLE_STATE_VECTOR frame, got ${frame.frameType}`,
    );
  }
  return frame.payload;
}

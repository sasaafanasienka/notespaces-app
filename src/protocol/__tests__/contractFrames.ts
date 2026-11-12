/**
 * Транскрипция трёх контрактных hex-векторов из
 * `contracts/fixtures.yaml` → `realtimeFrames.vectors` (AC3, AD-15).
 *
 * YAML-парсера в стеке нет и не будет, поэтому значения записаны здесь, а
 * `contractFrames.test.ts` читает пиновый файл как текст и сверяет строки
 * построчно. Это не «примерно те же байты»: `encodePing('abc')` обязан выдать
 * ровно три байта, записанные в файле, иначе тест падает.
 *
 * `pong abc` намеренно имеет те же байты, что и `ping abc`: контракт различает
 * их направлением, а не содержимым.
 */

import type { FrameDirection } from '../frames';

export interface ContractFrameVector {
  readonly name: string;
  readonly direction: FrameDirection;
  readonly hex: string;
  readonly meaning?: string;
}

/** Строка `encoding` секции `realtimeFrames` — часть контракта. */
export const REALTIME_ENCODING = 'lib0 unsigned varUint';

/** Байты `ping abc` и `pong abc` (один и тот же кадр, разное направление). */
export const PING_PONG_ABC_HEX = '03 03 61 62 63';

/** Байты пустого durable state vector: frameType 2, длина 1, state vector 0x00. */
export const EMPTY_DURABLE_STATE_VECTOR_HEX = '02 01 00';

export const CONTRACT_FRAME_VECTORS: readonly ContractFrameVector[] = [
  {
    name: 'ping abc',
    direction: 'client-to-server',
    hex: PING_PONG_ABC_HEX,
  },
  {
    name: 'pong abc',
    direction: 'server-to-client',
    hex: PING_PONG_ABC_HEX,
  },
  {
    name: 'empty durable state vector',
    direction: 'server-to-client',
    hex: EMPTY_DURABLE_STATE_VECTOR_HEX,
    meaning: 'frame type 2, one-byte state vector, empty Yjs state vector 0x00',
  },
];

/** `"03 03 61 62 63"` → `Uint8Array([0x03, 0x03, 0x61, 0x62, 0x63])`. */
export function hexToBytes(hex: string): Uint8Array {
  const compact = hex.replaceAll(' ', '');
  if (compact.length % 2 !== 0) {
    throw new Error(`hex string has an odd length: ${hex}`);
  }

  const bytes = new Uint8Array(compact.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    const byte = Number.parseInt(compact.slice(index * 2, index * 2 + 2), 16);
    if (Number.isNaN(byte)) {
      throw new Error(`hex string contains a non-hex character: ${hex}`);
    }
    bytes[index] = byte;
  }
  return bytes;
}

/** `Uint8Array` → `"03 03 61 62 63"` (нижний регистр, через пробел). */
export function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
}

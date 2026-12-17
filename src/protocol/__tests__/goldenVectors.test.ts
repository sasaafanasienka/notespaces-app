import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  decodeFrame,
  encodeFrame,
  type FrameDirection,
  type ProtocolFrame,
} from '../frames';
import {
  GOLDEN_VECTOR_DIRECTIONS,
  GOLDEN_VECTOR_HEX,
  GOLDEN_VECTOR_JSON,
  type GoldenVectorName,
} from '../golden/vectors';
import { bytesToHex, hexToBytes } from './contractFrames';

/**
 * Golden-векторы `notespaces-yjs-v2` из `contracts/fixtures.yaml` 2.0.0
 * (`exclusiveEditing.realtimeV2Frames`), AD-44.
 *
 * Транскрипция в `golden/vectors.ts` сверяется с пиновым файлом фикстур, а
 * каждый вектор кодируется/декодируется байт-в-байт. Старые векторы 1.1.0
 * остаются историей в `contracts/releases/1.1.0/`.
 */

const FIXTURES = readFileSync(
  fileURLToPath(new URL('../../../contracts/fixtures.yaml', import.meta.url)),
  'utf8',
);

const VECTOR_NAMES = Object.keys(GOLDEN_VECTOR_HEX) as GoldenVectorName[];

describe('golden vectors 2.0.0 (exclusiveEditing.realtimeV2Frames)', () => {
  it('transcribes every JSON body and the committed hex from contracts/fixtures.yaml', () => {
    // Фикстура даёт hex только двум векторам; для двух других точный JSON
    // задаёт ожидаемые байты конверта, и тест кодирует их сам.
    const withHex = new Set<GoldenVectorName>([
      'leaseStateFree',
      'saveResultRejectedLeaseNotHeld',
    ]);

    for (const name of VECTOR_NAMES) {
      expect(FIXTURES, `${name} json`).toContain(GOLDEN_VECTOR_JSON[name]);
      if (withHex.has(name)) {
        expect(FIXTURES, `${name} hex`).toContain(GOLDEN_VECTOR_HEX[name]);
      }
    }
  });

  it.each(VECTOR_NAMES)('round-trips %s byte-for-byte', (name) => {
    const bytes = hexToBytes(GOLDEN_VECTOR_HEX[name]);
    const direction: FrameDirection = GOLDEN_VECTOR_DIRECTIONS[name];
    const frame = decodeFrame(bytes, { direction });

    expect(bytesToHex(encodeFrame(frame, { direction }))).toBe(GOLDEN_VECTOR_HEX[name]);
  });

  it('decodes the client save batch with exactly the contract fields', () => {
    const frame = decodeFrame(hexToBytes(GOLDEN_VECTOR_HEX.clientSaveBatch), {
      direction: 'client-to-server',
    });

    expect(frame.frameType).toBe('SAVE');
    if (frame.frameType !== 'SAVE') return;

    expect(frame.batch).toEqual({
      editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
      fence: 1,
      baseSavedRevision: 1,
      requestId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y2',
      update: 'AQEC',
    });
  });

  it('decodes a rejected SAVE_RESULT with a typed, unmapped error code', () => {
    const frame = decodeFrame(
      hexToBytes(GOLDEN_VECTOR_HEX.saveResultRejectedLeaseNotHeld),
      { direction: 'server-to-client' },
    );

    expect(frame.frameType).toBe('SAVE_RESULT');
    if (frame.frameType !== 'SAVE_RESULT') return;

    expect(frame.result).toEqual({
      requestId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
      status: 'REJECTED',
      error: { code: 'LEASE_NOT_HELD', fatal: false },
    });
  });

  it('decodes the free lease observation', () => {
    const frame = decodeFrame(hexToBytes(GOLDEN_VECTOR_HEX.leaseStateFree), {
      direction: 'server-to-client',
    });

    expect(frame.frameType).toBe('LEASE_STATE');
    if (frame.frameType !== 'LEASE_STATE') return;

    expect(frame.observation).toEqual({
      noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
      state: 'FREE',
      lease: null,
      savedRevision: 1,
      noteGeneration: 1,
    });
  });

  it('decodes a synced viewer update', () => {
    const frame = decodeFrame(hexToBytes(GOLDEN_VECTOR_HEX.syncedViewerUpdate), {
      direction: 'server-to-client',
    });

    expect(frame.frameType).toBe('SAVED_UPDATE');
    if (frame.frameType !== 'SAVED_UPDATE') return;

    expect(frame.saved).toEqual({
      noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
      savedRevision: 2,
      update: 'AQEC',
    });
  });

  it('rejects a vector sent in the wrong direction', () => {
    const cases: Array<[GoldenVectorName, FrameDirection]> = [
      ['clientSaveBatch', 'server-to-client'],
      ['leaseStateFree', 'client-to-server'],
      ['saveResultRejectedLeaseNotHeld', 'client-to-server'],
      ['syncedViewerUpdate', 'client-to-server'],
    ];

    for (const [name, direction] of cases) {
      const frame = decodeFrame(hexToBytes(GOLDEN_VECTOR_HEX[name]), {
        direction: GOLDEN_VECTOR_DIRECTIONS[name],
      });

      expect(() => encodeFrame(frame as ProtocolFrame, { direction })).toThrow();
    }
  });
});

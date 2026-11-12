import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { decodeClientFrame } from '../../../../protocol/frames';
import { ProtocolFrameError } from '../../../../protocol/protocolError';
import {
  SYNC_MESSAGE_TYPE,
  encodeSyncStep2,
  encodeSyncUpdate,
  readSyncMessageType,
} from '../../../../protocol/sync';
import {
  encodeSyncStep1Frame,
  encodeSyncUpdateFrame,
  readIncomingSync,
} from '../handshake';

/**
 * Handshake AC2/AC3: кадр `sync-step-1` из state vector и классификация
 * входящих `SYNC`-сообщений.
 *
 * Ключевое, что проверяется: step-1 собирается из байтов порта (а не из
 * документа — движок его не имеет), subtype внутри кадра — именно `step-1`, а
 * направления явные (`client-to-server` для исходящих).
 */

const STATE_VECTOR = new Uint8Array([0]);
const OTHER_STATE_VECTOR = new Uint8Array([1, 2, 3]);

function syncSubtype(frame: Uint8Array): number {
  const decoded = decodeClientFrame(frame);
  expect(decoded.frameType).toBe('SYNC');
  if (decoded.frameType !== 'SYNC') throw new Error('unreachable');
  return readSyncMessageType(decoded.payload);
}

describe('realtime handshake (AC2, AC3)', () => {
  it('builds a client sync-step-1 frame from the state vector port', () => {
    const frame = encodeSyncStep1Frame(() => STATE_VECTOR);
    expect(syncSubtype(frame)).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_1);
  });

  it('asks the port again on every upgrade instead of caching the vector', () => {
    let vector = STATE_VECTOR;
    const read = (): Uint8Array => vector;

    const first = encodeSyncStep1Frame(read);
    vector = OTHER_STATE_VECTOR;
    const second = encodeSyncStep1Frame(read);

    expect(first).not.toEqual(second);
    // Второй кадр несёт новый вектор: длина 3 видна в сообщении.
    expect(second.length).toBeGreaterThan(first.length);
  });

  it('builds a client sync update frame through the 900 KiB limit', () => {
    const update = new Uint8Array([1, 2, 3, 4]);
    const frame = encodeSyncUpdateFrame(update);
    expect(syncSubtype(frame)).toBe(SYNC_MESSAGE_TYPE.UPDATE);
  });

  it('rejects an update above maxEncodedUpdateBytes before sending anything', () => {
    const tooBig = new Uint8Array(921_601);
    expect(() => encodeSyncUpdateFrame(tooBig)).toThrow(ProtocolFrameError);
    try {
      encodeSyncUpdateFrame(tooBig);
    } catch (error) {
      expect(error).toBeInstanceOf(ProtocolFrameError);
      expect((error as ProtocolFrameError).code).toBe('MESSAGE_TOO_LARGE');
      expect((error as ProtocolFrameError).limitBytes).toBe(921_600);
    }
  });

  it('classifies incoming sync-step-2 and update', () => {
    const doc = new Y.Doc();
    try {
      const step2 = encodeSyncStep2(doc);
      expect(readIncomingSync(step2)).toEqual({ kind: 'sync-step-2' });

      const update = encodeSyncUpdate(new Uint8Array([1, 2, 3]));
      expect(readIncomingSync(update)).toEqual({ kind: 'update' });
    } finally {
      doc.destroy();
    }
  });

  it('recognises a server sync-step-1 instead of treating it as an update', () => {
    // Сообщение step-1 без кадра: subtype 0 + varUint8Array-cкобки.
    const step1Message = encodeSyncStep1Frame(() => STATE_VECTOR).subarray(1);
    expect(readIncomingSync(step1Message)).toEqual({ kind: 'sync-step-1' });
  });

  it('throws a typed ProtocolFrameError for a malformed sync message', () => {
    expect(() => readIncomingSync(new Uint8Array([]))).toThrow(ProtocolFrameError);

    try {
      readIncomingSync(new Uint8Array([]));
    } catch (error) {
      expect((error as ProtocolFrameError).code).toBe('BAD_FRAME');
    }

    // Неизвестный subtype: 7 — не один из трёх сообщений sync-v1.
    expect(() => readIncomingSync(new Uint8Array([7, 1, 0]))).toThrow(ProtocolFrameError);
  });
});

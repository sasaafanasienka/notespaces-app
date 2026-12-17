import { describe, expect, it } from 'vitest';

import {
  FRAME_TYPE,
  REALTIME_SUBPROTOCOL,
  SUB_PROTOCOL,
  decodeClientFrame,
  decodeFrame,
  decodeServerFrame,
  encodeClientFrame,
  encodeFrame,
  encodeServerFrame,
  type ProtocolFrame,
} from '../frames';
import { ProtocolFrameError, type ProtocolErrorBody } from '../protocolError';
import { encodeProtocolError } from '../protocolError';

/**
 * Конверт `notespaces-yjs-v1` (AC2, AC3).
 *
 * Проверяется то, что будет использовать движок: числовые frameType, один
 * `SUB_PROTOCOL`, кодирование/декодирование каждого вида кадра, направление как
 * аргумент и запрет кадров, которых в этом направлении быть не может.
 */

const PING_BYTES = new Uint8Array([0x03, 0x03, 0x61, 0x62, 0x63]);
const ERROR_BODY: ProtocolErrorBody = {
  code: 'UNAUTHORIZED',
  message: 'ticket is invalid',
  fatal: true,
};

describe('frame envelope', () => {
  it('pins frameType values and the single subprotocol constant (AC2)', () => {
    expect(FRAME_TYPE).toEqual({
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
    });
    expect(SUB_PROTOCOL).toBe('notespaces-yjs-v2');
    expect(REALTIME_SUBPROTOCOL).toBe(SUB_PROTOCOL);
  });

  it('round-trips a SYNC frame without copying or normalising its payload', () => {
    const payload = new Uint8Array([0x00, 0x01, 0x00]);
    const bytes = encodeFrame({ frameType: 'SYNC', payload }, { direction: 'client-to-server' });

    expect([...bytes]).toEqual([0x00, 0x00, 0x01, 0x00]);

    const frame = decodeFrame(bytes, { direction: 'client-to-server' });
    expect(frame.frameType).toBe('SYNC');
    expect(frame.frameType === 'SYNC' ? [...frame.payload] : []).toEqual([...payload]);
  });

  it('round-trips an AWARENESS frame', () => {
    const payload = new Uint8Array([0x01, 0x2a, 0x01, 0x30, 0x7b, 0x7d]);
    const bytes = encodeFrame({ frameType: 'AWARENESS', payload }, { direction: 'server-to-client' });

    expect(bytes[0]).toBe(FRAME_TYPE.AWARENESS);

    const frame = decodeFrame(bytes, { direction: 'server-to-client' });
    expect(frame.frameType).toBe('AWARENESS');
    expect(frame.frameType === 'AWARENESS' ? [...frame.payload] : []).toEqual([...payload]);
  });

  it('round-trips a DURABLE_STATE_VECTOR frame', () => {
    const payload = new Uint8Array([0x01, 0x2a, 0x02]);
    const bytes = encodeFrame(
      { frameType: 'DURABLE_STATE_VECTOR', payload },
      { direction: 'server-to-client' },
    );

    expect([...bytes]).toEqual([0x02, 0x03, 0x01, 0x2a, 0x02]);

    const frame = decodeFrame(bytes, { direction: 'server-to-client' });
    expect(frame.frameType).toBe('DURABLE_STATE_VECTOR');
    expect(
      frame.frameType === 'DURABLE_STATE_VECTOR' ? [...frame.payload] : [],
    ).toEqual([...payload]);
  });

  it('round-trips a PING frame and maps the same bytes to PONG by direction', () => {
    const clientFrame = decodeClientFrame(PING_BYTES);
    const serverFrame = decodeServerFrame(PING_BYTES);

    expect(clientFrame.frameType).toBe('PING');
    expect(serverFrame.frameType).toBe('PONG');
    expect(clientFrame.frameType === 'PING' ? [...clientFrame.payload] : []).toEqual([
      0x61, 0x62, 0x63,
    ]);

    const reencoded = encodeFrame(
      { frameType: 'PING', payload: new TextEncoder().encode('abc') },
      { direction: 'client-to-server' },
    );
    expect([...reencoded]).toEqual([...PING_BYTES]);
  });

  it('round-trips an ERROR frame through ProtocolErrorBody', () => {
    const bytes = encodeFrame(
      { frameType: 'ERROR', error: ERROR_BODY },
      { direction: 'server-to-client' },
    );

    expect(bytes[0]).toBe(FRAME_TYPE.ERROR);

    const frame = decodeFrame(bytes, { direction: 'server-to-client' });
    expect(frame.frameType).toBe('ERROR');
    expect(frame.frameType === 'ERROR' ? frame.error : null).toEqual(ERROR_BODY);
  });

  it('wraps a non-ASCII error message without losing UTF-8', () => {
    const body: ProtocolErrorBody = {
      code: 'INTERNAL_ERROR',
      message: 'сбой сервера',
      fatal: false,
    };
    const bytes = encodeFrame({ frameType: 'ERROR', error: body }, { direction: 'server-to-client' });
    const frame = decodeFrame(bytes, { direction: 'server-to-client' });

    expect(frame.frameType === 'ERROR' ? frame.error.message : '').toBe('сбой сервера');
  });

  it('rejects frames that are illegal in the requested direction (AC2)', () => {
    const payload = new Uint8Array([0x00]);

    const cases: ProtocolFrame[] = [
      { frameType: 'DURABLE_STATE_VECTOR', payload },
      { frameType: 'ERROR', error: ERROR_BODY },
      { frameType: 'PONG', payload },
      {
        frameType: 'SAVE_RESULT',
        result: { requestId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM', status: 'SAVED' },
      },
      {
        frameType: 'LEASE_STATE',
        observation: {
          noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
          state: 'FREE',
          lease: null,
          savedRevision: 1,
          noteGeneration: 1,
        },
      },
      {
        frameType: 'SAVED_UPDATE',
        saved: {
          noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
          savedRevision: 2,
          update: 'AQEC',
        },
      },
    ];

    for (const frame of cases) {
      expect(() => encodeFrame(frame, { direction: 'client-to-server' })).toThrow(
        ProtocolFrameError,
      );
      expect(() => encodeFrame(frame, { direction: 'client-to-server' })).toThrow(
        /not allowed in direction/,
      );
    }

    expect(() =>
      encodeFrame({ frameType: 'PING', payload }, { direction: 'server-to-client' }),
    ).toThrow(ProtocolFrameError);
    expect(() =>
      encodeFrame(
        {
          frameType: 'SAVE',
          batch: {
            editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
            fence: 1,
            baseSavedRevision: 0,
            requestId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y2',
            update: 'AQEC',
          },
        },
        { direction: 'server-to-client' },
      ),
    ).toThrow(ProtocolFrameError);
  });

  it('round-trips the JSON v2 frames (SAVE, SAVE_RESULT, LEASE_STATE, SAVED_UPDATE)', () => {
    const save: ProtocolFrame = {
      frameType: 'SAVE',
      batch: {
        editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
        fence: 1,
        baseSavedRevision: 1,
        requestId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y2',
        update: 'AQEC',
      },
    };
    const saveResult: ProtocolFrame = {
      frameType: 'SAVE_RESULT',
      result: {
        requestId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
        status: 'SAVED',
        savedRevision: 2,
        stateVector: 'AQEC',
        duplicate: false,
      },
    };
    const leaseState: ProtocolFrame = {
      frameType: 'LEASE_STATE',
      observation: {
        noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
        state: 'BUSY',
        lease: {
          fence: 1,
          holderUserId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y3',
          editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
          expiresAt: '2026-12-16T00:00:30Z',
          noteGeneration: 1,
          workspaceAuthorizationEpoch: 1,
        },
        savedRevision: 1,
        noteGeneration: 1,
      },
    };
    const savedUpdate: ProtocolFrame = {
      frameType: 'SAVED_UPDATE',
      saved: {
        noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
        savedRevision: 2,
        update: 'AQEC',
      },
    };

    expect(() => encodeFrame(save, { direction: 'server-to-client' })).toThrow();
    expect(() => encodeFrame({ ...saveResult, frameType: 'SAVE_RESULT' }, {
      direction: 'client-to-server',
    })).toThrow();

    const clientRoundTrip = encodeFrame(save, { direction: 'client-to-server' });
    expect(decodeFrame(clientRoundTrip, { direction: 'client-to-server' })).toEqual(save);

    for (const frame of [saveResult, leaseState, savedUpdate]) {
      const bytes = encodeFrame(frame, { direction: 'server-to-client' });
      expect(decodeFrame(bytes, { direction: 'server-to-client' })).toEqual(frame);
      expect(() => encodeFrame(frame, { direction: 'client-to-server' })).toThrow();
    }
  });

  it('rejects malformed JSON frames as BAD_FRAME', () => {
    const malformed = [
      new Uint8Array([FRAME_TYPE.SAVE, 0x02, 0x7b, 0x7d]),
      new Uint8Array([FRAME_TYPE.LEASE_STATE, 0x02, 0x5b, 0x5d]),
      new Uint8Array([FRAME_TYPE.SAVED_UPDATE, 0x02, 0x7b, 0x7d]),
    ];

    for (const bytes of malformed) {
      expect(() => decodeFrame(bytes, { direction: 'server-to-client' })).toThrow(
        ProtocolFrameError,
      );
    }
  });

  it('rejects decoding server-only frames as client frames', () => {
    const dvBytes = encodeFrame(
      { frameType: 'DURABLE_STATE_VECTOR', payload: new Uint8Array([0x00]) },
      { direction: 'server-to-client' },
    );
    const errorBytes = encodeFrame(
      { frameType: 'ERROR', error: ERROR_BODY },
      { direction: 'server-to-client' },
    );

    for (const bytes of [dvBytes, errorBytes]) {
      expect(() => decodeClientFrame(bytes)).toThrow(ProtocolFrameError);
      expect(() => decodeClientFrame(bytes)).toThrow(/not allowed in direction/);
    }
  });

  it('exposes encodeClientFrame/encodeServerFrame as explicit-direction wrappers', () => {
    const payload = new TextEncoder().encode('abc');

    expect([...encodeClientFrame({ frameType: 'PING', payload })]).toEqual([...PING_BYTES]);
    expect([...encodeServerFrame({ frameType: 'PONG', payload })]).toEqual([...PING_BYTES]);
  });

  it('encodes the error payload as UTF-8 JSON with exactly three fields', () => {
    const payload = encodeProtocolError(ERROR_BODY);
    expect(JSON.parse(new TextDecoder().decode(payload))).toEqual(ERROR_BODY);
    expect(Object.keys(JSON.parse(new TextDecoder().decode(payload)))).toEqual([
      'code',
      'message',
      'fatal',
    ]);
  });
});

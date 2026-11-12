import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import {
  createAwareness,
  destroyAwareness,
  encodeAwareness,
  applyAwareness,
} from '../awareness';
import { decodeFrame, encodeFrame } from '../frames';
import { PROTOCOL_LIMITS } from '../limits';
import { ProtocolFrameError } from '../protocolError';

/**
 * `AWARENESS`-кадры и владение интервалом (AC4, AC5, AC9).
 *
 * Главная ловушка `y-protocols/awareness 1.0.7` — `setInterval` в конструкторе:
 * без `destroy()` тест не завершается. Поэтому каждый созданный awareness
 * уничтожается в `afterEach`, а отдельный тест-страж проверяет, что
 * `destroyAwareness` действительно снимает интервал.
 */

const created: Array<ReturnType<typeof createAwareness>> = [];

afterEach(() => {
  for (const awareness of created.splice(0)) {
    destroyAwareness(awareness);
  }
  vi.restoreAllMocks();
});

function makeAwareness(clientID: number) {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  const awareness = createAwareness(doc);
  created.push(awareness);
  return awareness;
}

describe('awareness', () => {
  it('encodes clientID 42 with clock 1 and applies it to a peer', () => {
    const local = makeAwareness(42);
    local.setLocalStateField('user', { name: 'notespaces' });

    const update = encodeAwareness(local);
    const peer = makeAwareness(43);

    applyAwareness(peer, update, 'test');

    expect(peer.getStates().get(42)).toEqual({ user: { name: 'notespaces' } });
    expect((peer as unknown as { meta: Map<number, { clock: number }> }).meta.get(42)?.clock).toBe(
      1,
    );
  });

  it('round-trips an awareness update through the AWARENESS frame', () => {
    const local = makeAwareness(42);
    local.setLocalStateField('user', { name: 'notespaces', color: '#3366ff' });

    const update = encodeAwareness(local);
    const bytes = encodeFrame(
      { frameType: 'AWARENESS', payload: update },
      { direction: 'client-to-server' },
    );

    const frame = decodeFrame(bytes, { direction: 'client-to-server' });
    expect(frame.frameType).toBe('AWARENESS');

    const peer = makeAwareness(43);
    if (frame.frameType === 'AWARENESS') {
      applyAwareness(peer, frame.payload, 'test');
    }

    expect(peer.getStates().get(42)).toEqual({ user: { name: 'notespaces', color: '#3366ff' } });
  });

  it('rejects an awareness update larger than maxAwarenessBytes (AC5)', () => {
    const local = makeAwareness(42);
    local.setLocalStateField('blob', 'x'.repeat(PROTOCOL_LIMITS.maxAwarenessBytes + 1));

    try {
      encodeAwareness(local);
      expect.unreachable('oversized awareness update must be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(ProtocolFrameError);
      expect(error).toMatchObject({
        code: 'MESSAGE_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxAwarenessBytes,
      });
    }
  });

  it('rejects an oversized incoming update before applying it (AC5)', () => {
    const peer = makeAwareness(43);
    const oversized = new Uint8Array(PROTOCOL_LIMITS.maxAwarenessBytes + 1);

    expect(() => applyAwareness(peer, oversized, 'test')).toThrow(ProtocolFrameError);
    expect(peer.getStates().size).toBe(1); // только собственное пустое состояние
  });

  it('destroys the awareness interval exactly once (AC9)', () => {
    const awareness = makeAwareness(42);
    const handle = (awareness as unknown as { _checkInterval: unknown })._checkInterval;
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

    destroyAwareness(awareness);
    created.splice(created.indexOf(awareness), 1);

    expect(handle).toBeDefined();
    expect(clearIntervalSpy).toHaveBeenCalledWith(handle);
  });
});

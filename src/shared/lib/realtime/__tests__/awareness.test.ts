import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';

import { createRealtimeAwareness, type RealtimeAwarenessState } from '../awareness';

/**
 * Awareness AC3: эфемерное состояние, отдельный «эфирный» документ и
 * обязательное уничтожение.
 *
 * Страж таймеров — не формальность: `y-protocols/awareness 1.0.7` запускает
 * `setInterval` в конструкторе, и забытый `destroy()` держит процесс живым.
 * Тест проверяет это на подменённых таймерах vitest: после `destroy()` счётчик
 * глобальных таймеров равен нулю.
 */

const created: RealtimeAwarenessState[] = [];

function makeAwareness(): RealtimeAwarenessState {
  const state = createRealtimeAwareness();
  created.push(state);
  return state;
}

/**
 * Готовит awareness-update «чужого» клиента с заданным состоянием.
 *
 * `version` — сколько раз клиент выставил состояние: первый `setLocalState`
 * даёт clock 0, и `applyAwarenessUpdate` такой update игнорирует (`0 < 0`
 * неверно). Поэтому минимальная версия — 2 (clock 1), а «более новое»
 * состояние — 3 (clock 2).
 */
function remoteUpdate(
  clientId: number,
  state: Record<string, unknown>,
  version = 2,
): Uint8Array {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.clientID = clientId;

  for (let step = 0; step < version; step += 1) {
    awareness.setLocalState(step === version - 1 ? state : {});
  }

  const update = encodeAwarenessUpdate(awareness, [clientId]);
  awareness.destroy();
  doc.destroy();
  return update;
}

afterEach(() => {
  for (const state of created.splice(0)) state.destroy();
  vi.useRealTimers();
});

describe('realtime awareness (AC3)', () => {
  it('starts empty: the local client is not an awareness entry', () => {
    const awareness = makeAwareness();
    expect(awareness.snapshot().size).toBe(0);
    expect(awareness.destroyed).toBe(false);
  });

  it('applies an incoming awareness update into clientId → { clock, state }', () => {
    const awareness = makeAwareness();
    awareness.apply(remoteUpdate(4242, { cursor: { anchor: 3, head: 3 }, name: 'peer' }));

    const snapshot = awareness.snapshot();
    expect(snapshot.size).toBe(1);

    const entry = snapshot.get(4242);
    expect(entry).toBeDefined();
    expect(entry?.state).toMatchObject({ name: 'peer' });
    expect(typeof entry?.clock).toBe('number');
    expect(entry?.clock).toBeGreaterThan(0);
  });

  it('keeps several clients and applies a newer clock for the same client', () => {
    const awareness = makeAwareness();
    awareness.apply(remoteUpdate(1, { name: 'first' }));
    awareness.apply(remoteUpdate(2, { name: 'second' }));
    expect(awareness.snapshot().size).toBe(2);

    awareness.apply(remoteUpdate(1, { name: 'updated' }, 3));
    expect(awareness.snapshot().get(1)?.state).toMatchObject({ name: 'updated' });
  });

  it('rejects an awareness update above maxAwarenessBytes instead of applying it', () => {
    const awareness = makeAwareness();
    const tooBig = new Uint8Array(16_385);
    expect(() => awareness.apply(tooBig)).toThrow();
    expect(awareness.snapshot().size).toBe(0);
  });

  it('destroys the interval and becomes inert', () => {
    const awareness = makeAwareness();
    awareness.apply(remoteUpdate(7, { name: 'peer' }));
    expect(awareness.snapshot().size).toBe(1);

    awareness.destroy();
    awareness.destroy();

    expect(awareness.destroyed).toBe(true);
    expect(awareness.snapshot().size).toBe(0);
    // После уничтожения применять нечего и некуда.
    expect(() => awareness.apply(remoteUpdate(8, { name: 'late' }))).not.toThrow();
    expect(awareness.snapshot().size).toBe(0);
  });

  it('leaves no active timers after destroy (the y-protocols interval guard)', () => {
    vi.useFakeTimers();
    try {
      expect(vi.getTimerCount()).toBe(0);

      const awareness = createRealtimeAwareness();
      // Конструктор `Awareness` запускает `setInterval` — он и держит процесс.
      expect(vi.getTimerCount()).toBeGreaterThan(0);

      awareness.destroy();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

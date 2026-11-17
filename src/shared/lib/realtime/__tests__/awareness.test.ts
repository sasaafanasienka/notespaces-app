import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  outdatedTimeout,
} from 'y-protocols/awareness';

import { encodeAwareness } from '../../../../protocol/awareness';
import { PROTOCOL_LIMITS } from '../../../../protocol/limits';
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

/**
 * Присутствие как сигнал (E10-S2, AC2, AC4).
 *
 * Публикуется **маркер**: пустой объект без единого поля. Всё, что попало бы в
 * `state`, попало бы и в сокет второму участнику, поэтому состав состояния
 * проверяется на декодированном update, а не «на доверии к вызывающему».
 */
describe('realtime awareness: presence and peer count (E10-S2)', () => {
  it('publishes an empty presence marker and keeps it below the contract limit', () => {
    const state = makeAwareness();

    // Собственное присутствие есть — и оно не попадает в снимок.
    expect(state.native.getLocalState()).toEqual({});
    expect(state.snapshot().size).toBe(0);
    expect(state.peerCount()).toBe(0);

    const update = encodeAwareness(state.native);
    expect(update.length).toBeLessThanOrEqual(PROTOCOL_LIMITS.maxAwarenessBytes);

    // Декодируем тем же кодеком, которым это прочитает второй участник.
    const peerDoc = new Y.Doc();
    const peerAwareness = new Awareness(peerDoc);
    try {
      applyAwarenessUpdate(peerAwareness, update, 'test');
      const presence = peerAwareness.getStates().get(state.native.clientID);

      expect(presence).toEqual({});
      expect(Object.keys(presence ?? {})).toEqual([]);
    } finally {
      peerAwareness.destroy();
      peerDoc.destroy();
    }
  });

  it('excludes the own client from the snapshot while it stays published', () => {
    const state = makeAwareness();
    state.apply(remoteUpdate(4242, { name: 'peer' }));

    // Присутствие собственного клиента существует в `getStates()`...
    expect(state.native.getStates().has(state.native.clientID)).toBe(true);
    // ...но «другой клиент» — это только чужой.
    expect(state.snapshot().has(state.native.clientID)).toBe(false);
    expect(state.snapshot().size).toBe(1);
    expect(state.peerCount()).toBe(1);
  });

  it('notifies subscribers after apply and stops after an idempotent unsubscribe', () => {
    const state = makeAwareness();
    const changes: Array<{ local: boolean; peerCount: number }> = [];
    const unsubscribe = state.subscribe((change) => {
      changes.push({ local: change.local, peerCount: change.peerCount });
    });

    state.apply(remoteUpdate(4242, { name: 'peer' }));
    expect(changes).toEqual([{ local: false, peerCount: 1 }]);

    // Отвергнутый по лимиту update не меняет состояние и не уведомляет.
    expect(() => state.apply(new Uint8Array(PROTOCOL_LIMITS.maxAwarenessBytes + 1))).toThrow();
    expect(changes).toHaveLength(1);
    expect(state.peerCount()).toBe(1);

    unsubscribe();
    unsubscribe();

    state.apply(remoteUpdate(4243, { name: 'other' }));
    expect(changes).toHaveLength(1);
    // Отписка не мешает состоянию применять чужие update.
    expect(state.peerCount()).toBe(2);
  });

  it('reports a local presence change so the engine can renew the frame', () => {
    const state = makeAwareness();
    const changes: boolean[] = [];
    state.subscribe((change) => {
      changes.push(change.local);
    });

    // Продление движка: clock обязан вырасти, иначе получатель его не примет.
    const before = encodeAwareness(state.native);
    state.renew();
    const after = encodeAwareness(state.native);

    expect(changes).toEqual([true]);
    // `renew()` уведомляет именно как локальное изменение (повод отправить кадр).
    expect(after.length).toBeGreaterThan(0);
    expect(after).not.toEqual(before);
    expect(state.peerCount()).toBe(0);

    // Тот же путь использует сама библиотека: её интервал делает ровно
    // `setLocalState(getLocalState())` (`y-protocols/awareness.js:61–63`).
    state.native.setLocalState(state.native.getLocalState());

    expect(changes).toEqual([true, true]);
  });

  it('lets the library time an un-renewed peer out, and a renewal brings it back', () => {
    // `lib0/time.js` держит ссылку на исходный `Date.now`, поэтому подмена часов
    // на состояние библиотеки не действует: «прошедшее время» моделируется
    // возрастом метаданных, а тик интервала двигают fake timers.
    vi.useFakeTimers();

    try {
      const state = makeAwareness();
      const peerDoc = new Y.Doc();
      const peer = new Awareness(peerDoc);

      try {
        const clientId = state.native.clientID;
        applyAwarenessUpdate(peer, encodeAwareness(state.native), 'test');
        expect(peer.getStates().has(clientId)).toBe(true);

        // Метка «последнее обновление» старше `outdatedTimeout`: ровно то, что
        // видит второй клиент, если продления не приходят.
        const meta = peer.meta.get(clientId);
        if (meta === undefined) throw new Error('test: no meta for the remote client');
        peer.meta.set(clientId, {
          clock: meta.clock,
          lastUpdated: Date.now() - outdatedTimeout,
        });

        // Один тик интервала библиотеки (3 с) — состояние снимается по таймауту.
        vi.advanceTimersByTime(3_000);
        expect(peer.getStates().has(clientId)).toBe(false);

        // Продление поднимает clock, и присутствие снова принимается: именно это
        // и спасает живой сокет от исчезновения через 30 с.
        state.renew();
        applyAwarenessUpdate(peer, encodeAwareness(state.native), 'test');

        expect(peer.getStates().has(clientId)).toBe(true);
      } finally {
        peer.destroy();
        peerDoc.destroy();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('notifies with an empty snapshot on destroy: the product sees zero peers', () => {
    const state = makeAwareness();
    state.apply(remoteUpdate(4242, { name: 'peer' }));

    const seen: Array<{ local: boolean; peers: number }> = [];
    state.subscribe((change) => {
      seen.push({ local: change.local, peers: change.peerCount });
    });

    state.destroy();

    // `local: false` — повода отправлять кадр присутствия в мёртвый сокет нет.
    expect(seen).toEqual([{ local: false, peers: 0 }]);
    expect(state.peerCount()).toBe(0);
    expect(state.snapshot().size).toBe(0);

    // После уничтожения подписка ничего не добавляет, а `renew()` молчит.
    state.renew();
    expect(seen).toHaveLength(1);

    const unsubscribe = state.subscribe(() => undefined);
    unsubscribe();
  });
});

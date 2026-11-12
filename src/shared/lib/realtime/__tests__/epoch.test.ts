import { afterEach, describe, expect, it } from 'vitest';

import { encodeServerFrame } from '../../../../protocol/frames';
import { encodeSyncUpdate } from '../../../../protocol/sync';
import {
  openRealtime,
  realtimeSocketsCount,
  subscribeRealtimeStatus,
  type RealtimeHandle,
  type RealtimeStatus,
} from '..';
import {
  DeferredTickets,
  FakeTickets,
  TEST_NOTE_ID,
  TEST_USER_ID,
  createHarness,
  remoteAwarenessUpdate,
  type Harness,
} from './harness';

/**
 * `epoch`-скоуп AC9 — защита от точного дефекта Epic 2 (7.1): смена аккаунта в
 * одном процессе не оставляет ни сокетов, ни таймеров, ни кадров прошлой сессии.
 *
 * Тест-страж смены аккаунта: `A(user1, note1)` открыт → `epoch++` →
 * `B(user2, note1)`. После смены `onUpdate` не получает ни одного кадра A,
 * `socketsCount()` равен 1 (сокет B), подписчиков старого handle — 0, а
 * повторный `openRealtime` со старым поколением не воскрешает сокет A.
 */

let harness: Harness | null = null;

afterEach(() => {
  harness?.destroy();
  harness = null;
});

function updateFrame(update: Uint8Array): Uint8Array {
  return encodeServerFrame({ frameType: 'SYNC', payload: encodeSyncUpdate(update) });
}

function awarenessFrame(update: Uint8Array): Uint8Array {
  return encodeServerFrame({ frameType: 'AWARENESS', payload: update });
}

interface OpenedA {
  readonly h: Harness;
  readonly tickets: FakeTickets;
  readonly handle: RealtimeHandle;
  readonly seen: RealtimeStatus[];
}

async function openUserOne(): Promise<OpenedA> {
  const tickets = new FakeTickets();
  const h = createHarness({ ticketProvider: tickets, userId: TEST_USER_ID });
  harness = h;

  const seen: RealtimeStatus[] = [];
  subscribeRealtimeStatus({ userId: TEST_USER_ID, noteId: TEST_NOTE_ID }, (status) =>
    seen.push(status),
  );

  const handle = await h.openAndConnect();
  return { h, tickets, handle, seen };
}

describe('realtime epoch scope (AC9)', () => {
  it('drops frames of a previous epoch before they reach the ports', async () => {
    const { h, handle } = await openUserOne();
    const socket = h.sockets[0];
    expect(handle.getStatus().status).toBe('connected');
    const before = h.updates.length;

    // Поколение сменилось без вызова openRealtime: движок узнаёт об этом на
    // первом же кадре.
    h.epoch.value = 1;

    socket?.receive(updateFrame(new Uint8Array([1, 2, 3])));
    await h.flush();

    expect(h.updates).toHaveLength(before);
    expect(realtimeSocketsCount()).toBe(0);
    // Старый handle снят с реестра и не держит подписчиков.
    expect(handle.statusListenerCount).toBe(0);
  });

  it('guard: A(user1) → epoch++ → B(user2) leaves exactly one socket and no A frames', async () => {
    const { h, tickets, handle: handleA } = await openUserOne();
    const socketA = h.sockets[0];
    expect(h.updates.length).toBeGreaterThan(0);

    // Подписка на статус A должна исчезнуть вместе с handle.
    expect(handleA.statusListenerCount).toBe(1);

    // Пользователь A «вышел», в том же процессе вошёл B.
    h.epoch.value = 1;
    const handleB = h.open({ userId: 'user-2', noteId: TEST_NOTE_ID });
    await h.flush();
    h.connectLast();
    await h.flush();

    // Апдейт B (его sync-step-2) — законный; дальше считаем только его.
    const updatesBefore = h.updates.length;

    expect(handleB.epoch).toBe(1);
    expect(realtimeSocketsCount()).toBe(1);
    expect(h.sockets).toHaveLength(2);
    expect(socketA?.readyState).not.toBe(1);

    // Кадры A больше не доходят до портов: сокет закрыт, handle снят.
    socketA?.receive(updateFrame(new Uint8Array([5, 5, 5])));
    await h.flush();
    expect(h.updates).toHaveLength(updatesBefore);

    expect(handleA.statusListenerCount).toBe(0);
    expect(handleA.sendUpdate(new Uint8Array([1]))).toBe(false);

    // Реестр чист: тикет B запрошен, A — нет.
    expect(tickets.calls).toBe(2);
    expect(handleB.getStatus().status).toBe('connected');
  });

  it('a late openRealtime from the previous epoch does not resurrect the socket', async () => {
    const { h, handle: handleA } = await openUserOne();

    h.epoch.value = 1;
    h.open({ userId: 'user-2', noteId: TEST_NOTE_ID });
    await h.flush();
    h.connectLast();
    await h.flush();
    const socketsAfterB = h.sockets.length;
    expect(realtimeSocketsCount()).toBe(1);

    // Запаздывающий рендер A со «старым» поколением в замыкании.
    const stale = openRealtime({
      userId: TEST_USER_ID,
      noteId: TEST_NOTE_ID,
      enabled: true,
      sessionState: 'AUTHENTICATED',
      getStateVector: () => new Uint8Array([0]),
      onUpdate: () => undefined,
      onDurableStateVector: () => undefined,
      onAccessRevoked: () => undefined,
      onNoteDeleted: () => undefined,
      getEpoch: () => 0,
      ticketProvider: new FakeTickets(),
      createSocket: h.createSocket,
      timers: h.timers,
      random: () => 1,
    });

    await h.flush();

    expect(h.sockets).toHaveLength(socketsAfterB);
    expect(realtimeSocketsCount()).toBe(1);
    expect(stale.getStatus().status).toBe('offline');
    expect(stale.sendUpdate(new Uint8Array([1]))).toBe(false);
    expect(handleA.statusListenerCount).toBe(0);
  });

  it('discards a ticket response that arrives after the epoch changed', async () => {
    const deferred = new DeferredTickets();
    const h = createHarness({ ticketProvider: deferred });
    harness = h;

    const handle = h.open();
    await h.flush();
    expect(deferred.requests).toHaveLength(1);

    h.epoch.value = 1;
    deferred.resolveNext({
      socketUrl: `wss://realtime.test/v1/realtime/notes/${TEST_NOTE_ID}?ticket=late`,
      noteGeneration: 1,
    });
    await h.flush();

    expect(h.sockets).toHaveLength(0);
    expect(realtimeSocketsCount()).toBe(0);
    expect(handle.getStatus().status).toBe('offline');
  });

  it('resets awareness and timers when the epoch changes', async () => {
    const { h, handle } = await openUserOne();
    const socket = h.sockets[0];
    socket?.receive(awarenessFrame(remoteAwarenessUpdate(99, { name: 'old-session' })));
    await h.flush();
    expect(handle.getAwareness().size).toBe(1);
    // Пинг уже расписан — таймер принадлежит сокету A.
    expect(h.timers.size).toBeGreaterThan(0);

    h.epoch.value = 1;
    h.open({ userId: 'user-2', noteId: TEST_NOTE_ID });
    await h.flush();
    h.connectLast();
    await h.flush();

    // Awareness старого handle уничтожен вместе с handle.
    expect(handle.getAwareness().size).toBe(0);
    // Остались только таймеры сокета B (его интервал PING).
    expect(h.timers.delays).toEqual([25_000]);
    expect(realtimeSocketsCount()).toBe(1);
  });

  it('keeps the same handle for a repeated open inside one epoch', async () => {
    const { h, handle } = await openUserOne();
    const again = h.open({ userId: TEST_USER_ID, noteId: TEST_NOTE_ID });
    await h.flush();

    expect(again).toBe(handle);
    expect(h.sockets).toHaveLength(1);
    expect(handle.epoch).toBe(0);
  });
});

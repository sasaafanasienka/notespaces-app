import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CLOSE_CODES } from '../../../../protocol/closeCodes';
import { SUB_PROTOCOL } from '../../../../protocol/frames';
import {
  closeAllRealtime,
  closeRealtime,
  getRealtimeStatus,
  realtimeSocketsCount,
  resetRealtimeForTests,
  type OpenRealtimeInput,
  type RealtimeHandle,
} from '..';
import { FakeWebSocket } from '../../../../test/webSocket';
import { TEST_NOTE_ID, TEST_USER_ID, createHarness, type Harness } from './harness';

/**
 * Реестр AC1: один сокет на `(userId, noteId)`.
 *
 * Проверяются: идемпотентность повторного `openRealtime`, разные ключи для
 * разных пар, освобождение таймеров при закрытии и отсутствие в публичном API
 * ключей, производных от workspace/connection/epoch (AD-2).
 */

let harness: Harness;

afterEach(() => {
  harness?.destroy();
});

function makeHarness(): Harness {
  harness = createHarness();
  return harness;
}

describe('realtime registry (AC1)', () => {
  it('creates exactly one socket per (userId, noteId)', async () => {
    const h = makeHarness();

    const first = h.open();
    const second = h.open();
    await h.flush();

    expect(second).toBe(first);
    expect(h.sockets).toHaveLength(1);
    expect(realtimeSocketsCount()).toBe(1);

    h.connectLast();
    await h.flush();
    expect(first.getStatus().status).toBe('connected');
  });

  it('creates one socket even when the constructor is called twice before open', async () => {
    const h = makeHarness();
    h.open();
    await h.flush();
    h.open();
    await h.flush();
    h.open();
    await h.flush();

    expect(h.sockets).toHaveLength(1);
  });

  it('uses different sockets for different users or notes', async () => {
    const h = makeHarness();

    h.open({ userId: 'user-1', noteId: TEST_NOTE_ID });
    await h.flush();
    h.connectLast();
    await h.flush();

    h.open({ userId: 'user-2', noteId: TEST_NOTE_ID });
    await h.flush();
    h.connectLast();
    await h.flush();

    h.open({ userId: 'user-1', noteId: '01JN0000000000000000000002' });
    await h.flush();
    h.connectLast();
    await h.flush();

    expect(h.sockets).toHaveLength(3);
    expect(realtimeSocketsCount()).toBe(3);
  });

  it('closes and forgets the socket on closeRealtime, freeing every timer', async () => {
    const h = makeHarness();

    h.openAndConnect();
    await h.flush();
    // Пинг уже расписан: таймер интервала живёт, пока жив сокет.
    expect(h.timers.size).toBeGreaterThan(0);

    closeRealtime({ userId: TEST_USER_ID, noteId: TEST_NOTE_ID });

    expect(realtimeSocketsCount()).toBe(0);
    expect(h.timers.size).toBe(0);
    expect(h.sockets[0]?.readyState).toBe(FakeWebSocket.CLOSED);
    expect(getRealtimeStatus({ userId: TEST_USER_ID, noteId: TEST_NOTE_ID })).toEqual({
      status: 'offline',
      lastError: null,
      attempt: 0,
      nextDelayMs: null,
    });

    // Повторное открытие создаёт новый сокет, а не «воскрешает» старый.
    const reopened: RealtimeHandle = h.open();
    await h.flush();
    expect(h.sockets).toHaveLength(2);
    expect(reopened.getStatus().status).toBe('offline');
  });

  it('closeAllRealtime closes every socket of every pair', async () => {
    const h = makeHarness();

    h.open({ userId: 'user-1', noteId: TEST_NOTE_ID });
    await h.flush();
    h.connectLast();
    h.open({ userId: 'user-2', noteId: TEST_NOTE_ID });
    await h.flush();
    h.connectLast();
    await h.flush();
    expect(realtimeSocketsCount()).toBe(2);

    closeAllRealtime();

    expect(realtimeSocketsCount()).toBe(0);
    expect(h.timers.size).toBe(0);
    for (const socket of h.sockets) expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it('closes during a scheduled backoff and never opens the socket again', async () => {
    const h = makeHarness();
    await h.openAndConnect();

    // Разрыв: попытка запланирована, таймер ждёт своей задержки.
    const socket = h.sockets[0];
    expect(socket).toBeDefined();
    h.server.close(socket, CLOSE_CODES.INTERNAL_ERROR);
    await h.flush();
    expect(h.timers.size).toBe(1);

    closeRealtime({ userId: TEST_USER_ID, noteId: TEST_NOTE_ID });

    expect(h.timers.size).toBe(0);
    await h.flush();
    expect(realtimeSocketsCount()).toBe(0);
    expect(h.sockets).toHaveLength(1);
  });

  it('is a no-op for an unknown pair and for a repeated close', async () => {
    makeHarness();
    expect(() => closeRealtime({ userId: 'ghost', noteId: 'ghost' })).not.toThrow();

    const h = harness;
    h.open();
    await h.flush();
    closeRealtime({ userId: TEST_USER_ID, noteId: TEST_NOTE_ID });
    expect(() => closeRealtime({ userId: TEST_USER_ID, noteId: TEST_NOTE_ID })).not.toThrow();
  });

  it('keys the registry by user and note only (AD-2)', async () => {
    const h = makeHarness();

    h.open({ userId: 'user-1', noteId: 'note-1' });
    await h.flush();
    // Те же пара — тот же handle; другие поля вызова не создают второй ключ.
    const same = h.open({ userId: 'user-1', noteId: 'note-1' });
    await h.flush();
    expect(h.sockets).toHaveLength(1);
    expect(same).toBe(h.handles[0]);
  });

  it('has no workspace-, connection- or epoch-derived members in the public API (AD-2)', () => {
    // Проверка типом: если такое поле появится, строка перестанет компилироваться.
    type ForbiddenInputKey = Extract<
      keyof OpenRealtimeInput,
      'workspaceId' | 'connectionId' | 'epochKey' | 'workspace'
    >;
    type ForbiddenHandleKey = Extract<
      keyof RealtimeHandle,
      'workspaceId' | 'connectionId' | 'epochKey' | 'workspace'
    >;
    expectTypeOf<ForbiddenInputKey>().toEqualTypeOf<never>();
    expectTypeOf<ForbiddenHandleKey>().toEqualTypeOf<never>();

    // Проверка исходников: ключ не мог появиться и в непроэкспортированных полях.
    const sources = readRealtimeSources();
    expect(sources.length).toBeGreaterThan(5);
    for (const [name, text] of sources) {
      expect(`${name}: ${String(text.includes('workspaceId'))}`).toBe(`${name}: false`);
      expect(`${name}: ${String(text.includes('connectionId'))}`).toBe(`${name}: false`);
    }
  });

  it('passes the subprotocol as a constructor argument and requests arraybuffer', async () => {
    const h = makeHarness();
    h.open();
    await h.flush();

    const socket = h.sockets[0];
    expect(socket).toBeDefined();
    expect(socket?.protocol).toBe(SUB_PROTOCOL);
    expect(socket?.binaryType).toBe('arraybuffer');
  });

  it('resetRealtimeForTests leaves no sockets, timers or handles behind', async () => {
    const h = makeHarness();
    h.open();
    await h.flush();
    h.connectLast();
    await h.flush();

    resetRealtimeForTests();

    expect(realtimeSocketsCount()).toBe(0);
    expect(h.timers.size).toBe(0);
  });
});

/** Production-файлы среза: ключ комнаты не мог появиться и во внутренних полях. */
function readRealtimeSources(): Array<[string, string]> {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const collected: Array<[string, string]> = [];

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    if (!entry.name.endsWith('.ts')) continue;
    collected.push([entry.name, readFileSync(join(root, entry.name), 'utf8')]);
  }
  return collected;
}

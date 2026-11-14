/**
 * Проводка сессии на композиционном корне (E6-S1, AC1, AC2).
 *
 * Здесь проверяется не движок сессии сам по себе (это `controller.test.ts`), а
 * то, что приложение действительно **собирает** так, как требует AD-36:
 *
 * - `getEpoch` доходит до HTTP-клиента, поэтому ответ тикета, пришедший после
 *   logout, отбрасывается до разбора и применения (AC1);
 * - `closeSockets: closeAllRealtime` — часть сборки, а не аргумент теста:
 *   `epoch + 1` → закрытие сокетов → `wipe` наблюдаемы трассой, и удаление
 *   проводки из `session/index.ts` валит именно этот тест (AC2).
 *
 * Подмена ровно та, которую разрешает стори: транспорт (`FakeTransport`-подобный
 * объект), vault, база (`openTestDatabase`), таймеры и сокет (`FakeWebSocket`).
 * Сети и реальных таймеров нет.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApiClient, type HttpResponse, type HttpTransport } from '@/shared/api';
import {
  REALTIME_ORIGIN,
  REALTIME_SUBPROTOCOL,
  REALTIME_TICKET_LENGTH,
  REALTIME_TICKET_MAX_AGE_MS,
} from '@/shared/config';
import {
  openRealtime,
  realtimeSocketsCount,
  resetRealtimeForTests,
  type RealtimeHandle,
} from '@/shared/lib/realtime';
import { insertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';
import { FakeWebSocket } from '@/test/webSocket';

import { createAppSession } from '..';
import type { SessionController } from '../controller';
import { TOKEN_KEYS, type TokenKey, type TokenVault } from '../vault/types';

/**
 * Обёртка `createApiClient` вместо подмены: клиент остаётся настоящим, а тест
 * видит, с какими опциями его собрали. Без этого «`getEpoch` передан» можно
 * утверждать только глазами.
 */
vi.mock('@/shared/api', async () => {
  const actual = await vi.importActual<typeof import('@/shared/api')>('@/shared/api');

  return { ...actual, createApiClient: vi.fn(actual.createApiClient) };
});

const ORIGIN = 'https://staging.test/v1';
const USER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const USER = {
  id: USER_ID,
  email: 'user@example.com',
  emailVerified: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

/** Тикет контрактной длины: настоящий секрет тесту не нужен. */
const TICKET = `${'T'.repeat(REALTIME_TICKET_LENGTH - 1)}t`;

let clock = 1_700_000_000_000;
let db: Db | undefined;

const idleTimers = {
  setInterval: () => 0,
  clearInterval: () => undefined,
};

interface MemoryVault extends TokenVault {
  readonly store: Map<TokenKey, string>;
}

function createMemoryVault(initial: Partial<Record<TokenKey, string>> = {}): MemoryVault {
  const store = new Map<TokenKey, string>(Object.entries(initial) as [TokenKey, string][]);

  return {
    store,
    async get(key) {
      return store.get(key) ?? null;
    },
    async set(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function storedTokens(): Partial<Record<TokenKey, string>> {
  return {
    [TOKEN_KEYS.access]: 'access-stored',
    [TOKEN_KEYS.refresh]: 'refresh-stored',
    [TOKEN_KEYS.accessExpiresAt]: '2026-11-10T00:00:00.000Z',
  };
}

function pair(suffix: string) {
  return {
    accessToken: `access-${suffix}`,
    accessTokenExpiresAt: '2026-11-11T00:00:00.000Z',
    refreshToken: `refresh-${suffix}`,
    refreshTokenExpiresAt: '2026-12-11T00:00:00.000Z',
    tokenType: 'Bearer',
  };
}

function requestPath(url: string): string {
  return new URL(url).pathname;
}

function jsonResponse(status: number, body: unknown): HttpResponse {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    text: JSON.stringify(body),
  };
}

/** Тело `201` ответа тикета: валидное, чтобы отказ был именно по поколению. */
function ticketBody(): string {
  return JSON.stringify({
    ticket: TICKET,
    websocketUrl: `${REALTIME_ORIGIN}/notes/${NOTE_ID}`,
    protocol: REALTIME_SUBPROTOCOL,
    noteGeneration: 1,
    expiresAt: new Date(clock + REALTIME_TICKET_MAX_AGE_MS - 1000).toISOString(),
  });
}

/**
 * Ответ на всё, что не объявлено тестом отдельно: пара токенов, принципал и
 * пустой `204` для logout.
 */
function defaultResponse(request: { readonly url: string }): HttpResponse {
  const path = requestPath(request.url);

  if (path === '/v1/auth/refresh') return jsonResponse(200, pair('rotated'));
  if (path === '/v1/me') return jsonResponse(200, USER);

  return { status: 204, headers: {}, text: '' };
}

/**
 * Обёртка базы: единственная точка, где видно `withExclusiveTransaction`, то
 * есть момент первого `DELETE`. Здесь и утверждается, что сокетов уже нет.
 */
function wrapDb(database: Db, onTransaction: () => void): Db {
  return {
    schemaVersion: database.schemaVersion,
    async close() {
      await database.close();
    },
    driver: {
      exec: (sql) => database.driver.exec(sql),
      run: (sql, params) => database.driver.run(sql, params),
      getAll: <T>(sql: string, params?: Parameters<Db['driver']['getAll']>[1]) =>
        database.driver.getAll<T>(sql, params),
      withExclusiveTransaction: async (task) => {
        onTransaction();

        return database.driver.withExclusiveTransaction(task);
      },
    },
  };
}

async function flush(times = 8): Promise<void> {
  for (let step = 0; step < times; step += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function seedSessionData(database: Db): Promise<void> {
  await insertMany(database.driver, [
    {
      id: NOTE_ID,
      workspaceId: 'workspace-1',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: 1,
      version: 1,
      updatedAt: '2026-11-14T00:00:00.000Z',
    },
  ]);
  await database.driver.run(
    'INSERT INTO yjs_snapshot (note_id, generation, state, last_used_at) VALUES (?, ?, ?, ?)',
    [NOTE_ID, 1, new Uint8Array([1, 2, 3]), 1],
  );
  await database.driver.run(
    'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, 0, 0)',
    [NOTE_ID, 1, 1, new Uint8Array([0x02])],
  );
  await database.driver.run(
    'INSERT INTO sync_state (user_id, cursor, watermark) VALUES (?, ?, ?)',
    [USER_ID, 'cursor-1', 'watermark-1'],
  );
}

async function tableCounts(database: Db): Promise<Record<string, number>> {
  const tables = ['notes', 'yjs_snapshot', 'yjs_updates', 'sync_state'] as const;
  const counts: Record<string, number> = {};

  for (const table of tables) {
    const rows = await database.driver.getAll<{ total: number }>(
      `SELECT COUNT(*) AS total FROM ${table}`,
    );
    counts[table] = rows[0]?.total ?? 0;
  }

  return counts;
}

/** Живой сокет `(userId, noteId)` на фейковом WebSocket: настоящий движок. */
function openSocket(
  getEpoch: () => number,
): { readonly handle: RealtimeHandle; readonly sockets: FakeWebSocket[] } {
  const sockets: FakeWebSocket[] = [];
  const handle = openRealtime({
    userId: USER_ID,
    noteId: NOTE_ID,
    enabled: true,
    sessionState: 'AUTHENTICATED',
    getStateVector: () => new Uint8Array([0]),
    onUpdate: () => {
      // Контент в этой стори не участвует.
    },
    onDurableStateVector: () => {
      // Компакция — E5/E6-S7.
    },
    onAccessRevoked: () => {
      // Барьер AD-32 — E6-S5.
    },
    onNoteDeleted: () => {
      // Удаление заметки не эмулируется.
    },
    getEpoch,
    ticketProvider: {
      async request(noteId) {
        return {
          socketUrl: `wss://realtime.test/v1/realtime/notes/${noteId}?ticket=T1`,
          noteGeneration: 1,
        };
      },
    },
    createSocket: (url, protocols) => {
      const socket = new FakeWebSocket(url, [...protocols]);
      sockets.push(socket);

      return socket;
    },
    timers: {
      setTimeout: () => 0,
      clearTimeout: () => undefined,
    },
    now: () => 0,
    random: () => 1,
  });

  return { handle, sockets };
}

beforeEach(() => {
  clock = 1_700_000_000_000;
  resetRealtimeForTests();
});

afterEach(async () => {
  resetRealtimeForTests();
  await db?.close();
  db = undefined;
  vi.restoreAllMocks();
});

describe('E6-S1 AC1: epoch доходит до HTTP-клиента', () => {
  it('passes a lazy getEpoch into the session client of the assembled composition', () => {
    const mocked = vi.mocked(createApiClient);
    const before = mocked.mock.calls.length;

    const controller = createAppSession({
      vault: createMemoryVault(),
      openDatabase: async () => {
        throw new Error('database access is not expected in this test');
      },
      transport: {
        request: (request) => Promise.resolve(defaultResponse(request)),
      },
      apiOrigin: ORIGIN,
      timers: idleTimers,
    });

    expect(mocked.mock.calls.length).toBe(before + 1);

    const options = mocked.mock.calls[before]?.[0];
    // Поколение читается замыканием, а не значением на момент сборки.
    expect(typeof options?.getEpoch).toBe('function');
    expect(options?.getEpoch?.()).toBe(controller.getEpoch());
  });

  it('drops a ticket whose response arrives after signOut, without parsing it', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );

    const database = await openTestDatabase();
    db = database;

    const vault = createMemoryVault(storedTokens());
    const gate: { release: ((response: HttpResponse) => void) | null } = { release: null };
    let unauthorizedCalls = 0;

    const transport: HttpTransport = {
      request(request) {
        if (request.url.includes('/realtime-ticket')) {
          return new Promise<HttpResponse>((resolve) => {
            gate.release = resolve;
          });
        }

        return Promise.resolve(defaultResponse(request));
      },
    };

    const controller = createAppSession({
      vault,
      openDatabase: async () => database,
      transport,
      apiOrigin: ORIGIN,
      now: () => clock,
      timers: idleTimers,
    });

    await controller.bootstrap();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'AUTHENTICATED',
      userId: USER_ID,
    });

    // Клиент тикета собран теми зависимостями, что и в `useOpenNote`:
    // access-токен, refresh и поколение берутся у собранной сессии, а не у
    // литерала в тесте.
    const client = createApiClient({
      transport,
      apiOrigin: ORIGIN,
      getAccessToken: () => controller.getAccessToken(),
      onUnauthorized: () => {
        unauthorizedCalls += 1;

        return controller.refreshAccess();
      },
      getEpoch: () => controller.getEpoch(),
      now: () => clock,
    });

    const epochBefore = controller.getEpoch();
    const pending = client.createRealtimeTicket({ noteId: NOTE_ID });

    for (let step = 0; step < 8 && gate.release === null; step += 1) {
      await flush(1);
    }
    expect(gate.release).not.toBeNull();

    // Logout между отправкой и ответом: поколение сменилось (AC1).
    await controller.signOut();
    expect(controller.getEpoch()).toBe(epochBefore + 1);

    gate.release?.({
      status: 201,
      headers: { 'content-type': 'application/json' },
      text: ticketBody(),
    });

    const result = await pending;

    // Ответ старого поколения отброшен целиком: ни тикета, ни URL.
    expect(result).toEqual({ applied: false });
    expect(Object.keys(result)).toEqual(['applied']);
    expect(unauthorizedCalls).toBe(0);
    expect(controller.getSnapshot()).toMatchObject({ state: 'LOGGED_OUT', userId: null });
    expect(vault.store.size).toBe(0);

    const logged = consoleSpies
      .flatMap((spy) => spy.mock.calls.flat())
      .map((argument) => (typeof argument === 'string' ? argument : JSON.stringify(argument)))
      .join('\n');

    expect(logged).not.toContain(TICKET);
    expect(logged).not.toContain('access-rotated');
    expect(logged).not.toContain('refresh-rotated');
  });
});

describe('E6-S1 AC2: logout — epoch, затем сокеты, затем wipe', () => {
  it('closes sockets before the first DELETE and increments the epoch exactly once', async () => {
    const database = await openTestDatabase();
    db = database;
    await seedSessionData(database);

    const vault = createMemoryVault(storedTokens());
    const order: string[] = [];
    const wrapped = wrapDb(database, () => {
      // Граница AC2: к первому DELETE реестр сокетов обязан быть пустым.
      expect(realtimeSocketsCount()).toBe(0);
      order.push('wipe');
    });

    const holder: { controller: SessionController | null } = { controller: null };
    let epochBefore = 0;

    const transport: HttpTransport = {
      request(request) {
        const path = requestPath(request.url);

        if (path === '/v1/auth/logout') {
          // К этому моменту выход уже прошёл шаги epoch и сокетов.
          expect(holder.controller?.getEpoch()).toBe(epochBefore + 1);
          expect(realtimeSocketsCount()).toBe(0);
          order.push('logout');
        }

        return Promise.resolve(defaultResponse(request));
      },
    };

    const controller = createAppSession({
      vault,
      openDatabase: async () => wrapped,
      transport,
      apiOrigin: ORIGIN,
      now: () => clock,
      timers: idleTimers,
    });
    holder.controller = controller;

    await controller.bootstrap();
    expect(controller.getSnapshot()).toMatchObject({ state: 'AUTHENTICATED', userId: USER_ID });

    // Живой сокет пары `(userId, noteId)` открыт до выхода (AC2).
    const socket = openSocket(() => controller.getEpoch());
    await flush();
    expect(socket.sockets).toHaveLength(1);
    socket.sockets[0]?.open();
    await flush();
    expect(realtimeSocketsCount()).toBe(1);

    // Каждое изменение поколения видно подписчику: инкремент обязан быть один.
    const epochs: number[] = [];
    controller.subscribe(() => {
      const current = controller.getSnapshot().epoch;
      if (epochs.at(-1) !== current) epochs.push(current);
    });

    epochBefore = controller.getEpoch();
    await controller.signOut();

    expect(controller.getEpoch()).toBe(epochBefore + 1);
    expect(epochs).toEqual([epochBefore + 1]);
    expect(realtimeSocketsCount()).toBe(0);
    expect(socket.sockets[0]?.readyState).toBe(FakeWebSocket.CLOSED);
    expect(order).toEqual(['logout', 'wipe']);
    expect(vault.store.size).toBe(0);
    expect(controller.getSnapshot()).toMatchObject({ state: 'LOGGED_OUT', userId: null });
    expect(await tableCounts(database)).toEqual({
      notes: 0,
      yjs_snapshot: 0,
      yjs_updates: 0,
      sync_state: 0,
    });
  });

  it('completes the local logout when closing sockets throws', async () => {
    const database = await openTestDatabase();
    db = database;
    await seedSessionData(database);

    const vault = createMemoryVault(storedTokens());
    const closeSockets = vi.fn(() => {
      throw new Error('socket registry is unavailable');
    });

    const controller = createAppSession({
      vault,
      openDatabase: async () => database,
      transport: { request: (request) => Promise.resolve(defaultResponse(request)) },
      apiOrigin: ORIGIN,
      now: () => clock,
      timers: idleTimers,
      closeSockets,
    });

    await controller.bootstrap();
    await controller.signOut();

    expect(closeSockets).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot()).toMatchObject({ state: 'LOGGED_OUT', userId: null });
    expect(vault.store.size).toBe(0);
    expect(await tableCounts(database)).toEqual({
      notes: 0,
      yjs_snapshot: 0,
      yjs_updates: 0,
      sync_state: 0,
    });
  });

  it('increments the epoch once per exit and leaves no rows after a repeat', async () => {
    const database = await openTestDatabase();
    db = database;
    await seedSessionData(database);

    const vault = createMemoryVault(storedTokens());
    const controller = createAppSession({
      vault,
      openDatabase: async () => database,
      transport: { request: (request) => Promise.resolve(defaultResponse(request)) },
      apiOrigin: ORIGIN,
      now: () => clock,
      timers: idleTimers,
    });

    await controller.bootstrap();
    const epochBefore = controller.getEpoch();

    await controller.signOut();
    // Один выход — ровно один инкремент, а не два (порядок шагов AC2).
    expect(controller.getEpoch()).toBe(epochBefore + 1);

    // Повторный явный выход — новый выход: семантика AD-36 не меняется,
    // но строк и токенов после него по-прежнему нет.
    await controller.signOut();
    expect(controller.getEpoch()).toBe(epochBefore + 2);
    expect(await tableCounts(database)).toEqual({
      notes: 0,
      yjs_snapshot: 0,
      yjs_updates: 0,
      sync_state: 0,
    });
    expect(vault.store.size).toBe(0);
  });
});

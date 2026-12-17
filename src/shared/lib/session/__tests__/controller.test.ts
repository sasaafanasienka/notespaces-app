import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createApiClient, type HttpResponse, type HttpTransport } from '@/shared/api';
import { FakeTransport, type FakeStep } from '@/shared/api/__tests__/fakeTransport';
import { openTestDatabase } from '@/test/database';
import type { Db } from '@/shared/lib/storage';
import { count, insertMany } from '@/shared/lib/storage';
import { createSessionApi } from '../api';
import {
  createSessionController,
  createWiredSessionController,
  type SessionAppState,
  type SessionController,
  type SessionRetryTimers,
} from '../controller';
import type { SessionTokenPair } from '../api';
import { TOKEN_KEYS, type TokenKey, type TokenVault } from '../vault/types';

/**
 * Движок сессии (AC2, AC3, AC5, AC6).
 *
 * Тесты идут через настоящий `shared/api`-клиент и `FakeTransport`: сеть
 * подменена сценарием ответов, поэтому проверяется вся цепочка «запрос →
 * `401` → single-flight refresh → повтор», а не мок движка. Время, `requestId`
 * и база инъектированы — реальных таймеров и настоящего SecureStore нет.
 */

const ORIGIN = 'https://staging.test/v1';
const USER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const USER = {
  id: USER_ID,
  email: 'user@example.com',
  emailVerified: false,
  createdAt: '2026-01-01T00:00:00.000Z',
};

function pair(suffix: string): SessionTokenPair {
  return {
    accessToken: `access-${suffix}`,
    accessTokenExpiresAt: '2026-11-11T00:00:00.000Z',
    refreshToken: `refresh-${suffix}`,
    refreshTokenExpiresAt: '2026-12-11T00:00:00.000Z',
    tokenType: 'Bearer',
  };
}

function jsonStep(status: number, body: unknown): FakeStep {
  return {
    status,
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  };
}

function problemStep(status: number, code: string): FakeStep {
  return jsonStep(status, {
    type: 'about:blank',
    title: 'Request failed',
    status,
    code,
    traceId: 'trace-1',
  });
}

const CONTENT_BODY = {
  noteId: '01K8E9J6DGNQ4X2ZH4T7W3C5YN',
  noteGeneration: 3,
  schemaVersion: 1,
  stateVector: 'AQEC',
  update: 'AQIBAA==',
  savedRevision: 1,
};

function contentStep(): FakeStep {
  return {
    status: 200,
    body: JSON.stringify(CONTENT_BODY),
    headers: { etag: '"ncb1.Jg3G3Gipzvjg5uthCr0sC5xldltxZQu7XCH58dZ4oEc"' },
  };
}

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

interface Harness {
  readonly controller: SessionController;
  readonly transport: FakeTransport;
  readonly vault: MemoryVault;
  readonly contentClient: ReturnType<typeof createApiClient>;
}

let clock = 1_700_000_000_000;

const idleTimers: SessionRetryTimers = {
  setInterval: () => 0,
  clearInterval: () => undefined,
};

function createManualTimers(): {
  readonly timers: SessionRetryTimers;
  delay: () => number | null;
  fire: () => void;
} {
  let scheduled: { ms: number; fn: () => void } | null = null;

  return {
    timers: {
      setInterval(fn, ms) {
        scheduled = { ms, fn };
        return 1;
      },
      clearInterval() {
        scheduled = null;
      },
    },
    delay: () => scheduled?.ms ?? null,
    fire() {
      scheduled?.fn();
    },
  };
}

async function settle(): Promise<void> {
  for (let step = 0; step < 8; step += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function createHarness(options: {
  steps?: readonly FakeStep[];
  vault?: MemoryVault;
  openDatabase?: () => Promise<Db>;
  requestIds?: string[];
  timers?: SessionRetryTimers;
  appState?: SessionAppState;
} = {}): Harness {
  const transport = new FakeTransport(options.steps ?? []);
  const vault = options.vault ?? createMemoryVault();
  const requestIds = [...(options.requestIds ?? ['request-1', 'request-2', 'request-3'])];

  const holder: { controller: SessionController | null } = { controller: null };

  const api = createSessionApi({
    transport,
    apiOrigin: ORIGIN,
    getAccessToken: () => holder.controller?.getAccessToken() ?? null,
    onUnauthorized: () =>
      holder.controller === null
        ? Promise.reject(new Error('controller is not ready'))
        : holder.controller.refreshAccess(),
  });

  const controller = createSessionController({
    api,
    vault,
    openDatabase:
      options.openDatabase ??
      (async () => {
        throw new Error('database access is not expected in this test');
      }),
    now: () => clock,
    createRequestId: () => requestIds.shift() ?? 'request-fallback',
    // Без этого `DEGRADED` оставляет живой `setInterval`, и vitest не выходит.
    timers: options.timers ?? idleTimers,
    appState: options.appState,
  });

  holder.controller = controller;

  // Отдельный клиент — «любой запрос приложения», получающий `401` (AC3).
  const contentClient = createApiClient({
    transport,
    apiOrigin: ORIGIN,
    getAccessToken: () => controller.getAccessToken(),
    onUnauthorized: () => controller.refreshAccess(),
    sleep: async () => {},
  });

  return { controller, transport, vault, contentClient };
}

function storedTokens(): Partial<Record<TokenKey, string>> {
  return {
    [TOKEN_KEYS.access]: 'access-stored',
    [TOKEN_KEYS.refresh]: 'refresh-stored',
    [TOKEN_KEYS.accessExpiresAt]: '2026-11-10T00:00:00.000Z',
  };
}

function requestPath(url: string): string {
  return new URL(url).pathname;
}

beforeEach(() => {
  clock = 1_700_000_000_000;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('session controller: bootstrap (AC2)', () => {
  it('is LOGGED_OUT when the vault has no refresh token', async () => {
    const { controller, transport } = createHarness();

    await controller.bootstrap();

    expect(controller.getSnapshot()).toMatchObject({
      state: 'LOGGED_OUT',
      restoring: false,
      userId: null,
    });
    expect(transport.requests).toHaveLength(0);
  });

  it('always refreshes on a cold start and confirms the principal via GET /me', async () => {
    const { controller, transport, vault } = createHarness({
      steps: [jsonStep(200, pair('rotated')), jsonStep(200, USER)],
      vault: createMemoryVault(storedTokens()),
    });

    await controller.bootstrap();

    expect(controller.getSnapshot()).toMatchObject({
      state: 'AUTHENTICATED',
      restoring: false,
      userId: USER_ID,
      email: USER.email,
      epoch: 0,
    });

    const [refreshRequest, meRequest] = transport.requests;
    expect(refreshRequest?.method).toBe('POST');
    expect(requestPath(refreshRequest?.url ?? '')).toBe('/v1/auth/refresh');
    expect(JSON.parse(refreshRequest?.body ?? '{}')).toMatchObject({
      refreshToken: 'refresh-stored',
    });
    expect(meRequest?.method).toBe('GET');
    expect(requestPath(meRequest?.url ?? '')).toBe('/v1/me');
    expect(meRequest?.headers['Authorization']).toBe('Bearer access-rotated');

    // Пара ротирована и сохранена: старый refresh больше не используется.
    expect(vault.store.get(TOKEN_KEYS.access)).toBe('access-rotated');
    expect(vault.store.get(TOKEN_KEYS.refresh)).toBe('refresh-rotated');
    expect(vault.store.get(TOKEN_KEYS.accessExpiresAt)).toBe(pair('rotated').accessTokenExpiresAt);
  });

  it('is DEGRADED when the refresh request fails on the network', async () => {
    const { controller, transport, vault } = createHarness({
      steps: [{ fail: 'network' }],
      vault: createMemoryVault(storedTokens()),
    });

    await controller.bootstrap();

    expect(controller.getSnapshot().state).toBe('DEGRADED');
    // Токены остаются: офлайн-чтение разрешено, данные не чистятся (AD-37).
    expect(vault.store.get(TOKEN_KEYS.refresh)).toBe('refresh-stored');
    expect(transport.requests).toHaveLength(1);
  });

  it('is REJECTED and deletes the tokens when the server refuses the refresh (401)', async () => {
    const { controller, transport, vault } = createHarness({
      steps: [problemStep(401, 'UNAUTHORIZED')],
      vault: createMemoryVault(storedTokens()),
    });

    await controller.bootstrap();

    expect(controller.getSnapshot().state).toBe('REJECTED');
    expect(vault.store.size).toBe(0);
    // Отказ не повторяется: replay отозвал бы семейство (AC3).
    expect(transport.requests).toHaveLength(1);
  });

  it('is REJECTED without retry on a 409 TOKEN_REUSE_DETECTED', async () => {
    const { controller, transport, vault } = createHarness({
      steps: [problemStep(409, 'TOKEN_REUSE_DETECTED')],
      vault: createMemoryVault(storedTokens()),
    });

    await controller.bootstrap();

    expect(controller.getSnapshot().state).toBe('REJECTED');
    expect(vault.store.size).toBe(0);
    expect(transport.requests).toHaveLength(1);
  });

  it('returns from DEGRADED to AUTHENTICATED and restores the principal (AC1)', async () => {
    const { controller, transport } = createHarness({
      steps: [
        { fail: 'network' },
        jsonStep(200, pair('rotated')),
        jsonStep(200, USER),
      ],
      vault: createMemoryVault(storedTokens()),
    });

    await controller.bootstrap();
    expect(controller.getSnapshot().state).toBe('DEGRADED');
    // Офлайн-холодный старт: токены есть, принципала ещё нет.
    expect(controller.getSnapshot().userId).toBeNull();

    clock += 5_000;
    await controller.refreshAccess();
    // `/me` уходит вне single-flight, поэтому его результат — следующая
    // микрозадача (не таймер).
    await new Promise((resolve) => setImmediate(resolve));

    expect(controller.getSnapshot().state).toBe('AUTHENTICATED');
    // Realtime-ключ — `(userId, noteId)` (AD-2): без userId сокет не открыть.
    expect(controller.getSnapshot().userId).toBe(USER_ID);
    expect(transport.requests.map((request) => requestPath(request.url))).toEqual([
      '/v1/auth/refresh',
      '/v1/auth/refresh',
      '/v1/me',
    ]);
  });

  it('runs the refresh once even if bootstrap is called twice', async () => {
    const { controller, transport } = createHarness({
      steps: [jsonStep(200, pair('rotated')), jsonStep(200, USER)],
      vault: createMemoryVault(storedTokens()),
    });

    await Promise.all([controller.bootstrap(), controller.bootstrap()]);

    expect(
      transport.requests.filter((request) => requestPath(request.url) === '/v1/auth/refresh'),
    ).toHaveLength(1);
  });
});

describe('session controller: sign-in and registration (AC7)', () => {
  it('signs in through /auth/login and stores the pair', async () => {
    const { controller, transport, vault } = createHarness({
      steps: [jsonStep(200, pair('login')), jsonStep(200, USER)],
    });

    await controller.bootstrap();
    await controller.signIn({ email: 'user@example.com', password: 'secret' });

    expect(controller.getSnapshot()).toMatchObject({
      state: 'AUTHENTICATED',
      userId: USER_ID,
    });
    expect(vault.store.get(TOKEN_KEYS.refresh)).toBe('refresh-login');

    const [loginRequest, meRequest] = transport.requests;
    expect(requestPath(loginRequest?.url ?? '')).toBe('/v1/auth/login');
    // Учётные данные уходят телом, а не в URL (AD-36).
    expect(loginRequest?.url).not.toContain('secret');
    expect(JSON.parse(loginRequest?.body ?? '{}')).toEqual({
      email: 'user@example.com',
      password: 'secret',
    });
    expect(meRequest?.headers['Authorization']).toBe('Bearer access-login');
  });

  it('rejects a wrong password with a typed 401 and does not try to refresh', async () => {
    const { controller, transport, vault } = createHarness({
      steps: [problemStep(401, 'UNAUTHORIZED')],
    });

    await controller.bootstrap();
    await expect(
      controller.signIn({ email: 'user@example.com', password: 'wrong' }),
    ).rejects.toMatchObject({ status: 401 });

    expect(transport.requests).toHaveLength(1);
    expect(vault.store.size).toBe(0);
    expect(controller.getSnapshot().state).toBe('LOGGED_OUT');
  });

  it('registers through /auth/register', async () => {
    const { controller, transport } = createHarness({
      steps: [jsonStep(200, pair('register')), jsonStep(200, USER)],
    });

    await controller.bootstrap();
    await controller.register({ email: 'new@example.com', password: 'secret' });

    expect(requestPath(transport.requests[0]?.url ?? '')).toBe('/v1/auth/register');
    expect(controller.getSnapshot().state).toBe('AUTHENTICATED');
  });
});

describe('session controller: single-flight refresh (AC3)', () => {
  it('performs exactly one refresh for N parallel 401 responses', async () => {
    const { controller, transport, contentClient } = createHarness({
      steps: [
        jsonStep(200, pair('login')),
        jsonStep(200, USER),
        problemStep(401, 'UNAUTHORIZED'),
        problemStep(401, 'UNAUTHORIZED'),
        problemStep(401, 'UNAUTHORIZED'),
        jsonStep(200, pair('rotated')),
        contentStep(),
        contentStep(),
        contentStep(),
      ],
    });

    await controller.bootstrap();
    await controller.signIn({ email: 'user@example.com', password: 'secret' });

    const results = await Promise.all([
      contentClient.getNoteContent({ noteId: 'note-a' }),
      contentClient.getNoteContent({ noteId: 'note-a' }),
      contentClient.getNoteContent({ noteId: 'note-a' }),
    ]);

    expect(results).toHaveLength(3);
    expect(results.every((result) => result.kind === 'content')).toBe(true);

    const refreshCalls = transport.requests.filter(
      (request) => requestPath(request.url) === '/v1/auth/refresh',
    );
    expect(refreshCalls).toHaveLength(1);

    // Один `requestId` на попытку, и он есть в теле (AD-12).
    const body = JSON.parse(refreshCalls[0]?.body ?? '{}');
    expect(typeof body.requestId).toBe('string');
    expect(body.requestId.length).toBeGreaterThan(0);
    expect(body.refreshToken).toBe('refresh-login');

    // Повторы ушли уже с новым access-токеном: три исходных запроса с 401 и
    // три повтора после единственного refresh.
    const contentRequests = transport.requests.filter((request) =>
      requestPath(request.url).endsWith('/content'),
    );
    expect(contentRequests).toHaveLength(6);

    const retried = contentRequests.filter(
      (request) => request.headers['Authorization'] === 'Bearer access-rotated',
    );
    expect(retried).toHaveLength(3);

    const original = contentRequests.filter(
      (request) => request.headers['Authorization'] === 'Bearer access-login',
    );
    expect(original).toHaveLength(3);
  });

  it('reuses the same requestId inside the retry window and rotates it after 30 s', async () => {
    const { controller, transport } = createHarness({
      steps: [
        { fail: 'network' },
        { fail: 'network' },
        { fail: 'network' },
      ],
      vault: createMemoryVault(storedTokens()),
      requestIds: ['request-1', 'request-2'],
    });

    await controller.bootstrap();
    expect(controller.getSnapshot().state).toBe('DEGRADED');

    clock += 10_000; // 10 с — внутри окна (трасса lost response exact retry)
    await expect(controller.refreshAccess()).rejects.toBeDefined();

    clock += 21_000; // 31 с от первой попытки — окно истекло (трасса retry after grace)
    await expect(controller.refreshAccess()).rejects.toBeDefined();

    const requestIds = transport.requests.map(
      (request) => (JSON.parse(request.body ?? '{}') as { requestId?: string }).requestId,
    );

    expect(requestIds).toEqual(['request-1', 'request-1', 'request-2']);
  });
});

describe('session controller: повтор, пока userId пуст (E3H-S1)', () => {
  it('repeats refresh on a 5000 ms timer and keeps requestId inside the window', async () => {
    const manual = createManualTimers();
    const { controller, transport } = createHarness({
      steps: [{ fail: 'network' }, { fail: 'network' }, { fail: 'network' }],
      vault: createMemoryVault(storedTokens()),
      requestIds: ['request-1', 'request-2'],
      timers: manual.timers,
    });

    await controller.bootstrap();
    expect(controller.getSnapshot()).toMatchObject({ state: 'DEGRADED', userId: null });
    expect(manual.delay()).toBe(5000);

    clock += 10_000;
    manual.fire();
    await settle();

    clock += 21_000;
    manual.fire();
    await settle();

    const requestIds = transport.requests.map(
      (request) => (JSON.parse(request.body ?? '{}') as { requestId?: string }).requestId,
    );

    expect(requestIds).toEqual(['request-1', 'request-1', 'request-2']);
  });

  it('retries GET /me after the one-shot restore fails and does not rotate the pair', async () => {
    const manual = createManualTimers();
    const { controller, transport } = createHarness({
      steps: [
        { fail: 'network' },
        jsonStep(200, pair('rotated')),
        problemStep(500, 'INTERNAL'),
        jsonStep(200, USER),
      ],
      vault: createMemoryVault(storedTokens()),
      timers: manual.timers,
    });

    await controller.bootstrap();
    expect(controller.getSnapshot()).toMatchObject({ state: 'DEGRADED', userId: null });

    manual.fire();
    await settle();

    expect(controller.getSnapshot()).toMatchObject({
      state: 'AUTHENTICATED',
      userId: null,
    });

    manual.fire();
    await settle();

    expect(controller.getSnapshot()).toMatchObject({
      state: 'AUTHENTICATED',
      userId: USER_ID,
    });
    expect(transport.requests.map((request) => requestPath(request.url))).toEqual([
      '/v1/auth/refresh',
      '/v1/auth/refresh',
      '/v1/me',
      '/v1/me',
    ]);
  });

  it('runs the same retry immediately when the app becomes active', async () => {
    const manual = createManualTimers();
    const sink: { emit: ((state: string) => void) | null } = { emit: null };
    const appState: SessionAppState = {
      currentState: 'background',
      addEventListener(_type, listener) {
        sink.emit = listener;
        return {
          remove() {
            sink.emit = null;
          },
        };
      },
    };
    const { controller, transport } = createHarness({
      steps: [{ fail: 'network' }, jsonStep(200, pair('back')), jsonStep(200, USER)],
      vault: createMemoryVault(storedTokens()),
      timers: manual.timers,
      appState,
    });

    await controller.bootstrap();
    expect(transport.requests).toHaveLength(1);
    expect(manual.delay()).toBe(5000);

    sink.emit?.('background');
    await settle();
    expect(transport.requests).toHaveLength(1);

    sink.emit?.('active');
    await settle();

    expect(controller.getSnapshot()).toMatchObject({
      state: 'AUTHENTICATED',
      userId: USER_ID,
    });
    expect(transport.requests.map((request) => requestPath(request.url))).toEqual([
      '/v1/auth/refresh',
      '/v1/auth/refresh',
      '/v1/me',
    ]);
  });

  it('retries refresh while DEGRADED even when userId is already known', async () => {
    const manual = createManualTimers();
    const { controller, transport } = createHarness({
      steps: [
        jsonStep(200, pair('login')),
        jsonStep(200, USER),
        { fail: 'network' },
        { fail: 'network' },
      ],
      timers: manual.timers,
    });

    await controller.bootstrap();
    await controller.signIn({ email: 'user@example.com', password: 'secret' });
    expect(controller.getSnapshot()).toMatchObject({
      state: 'AUTHENTICATED',
      userId: USER_ID,
    });

    await expect(controller.refreshAccess()).rejects.toBeDefined();
    expect(controller.getSnapshot()).toMatchObject({ state: 'DEGRADED', userId: USER_ID });
    expect(manual.delay()).toBe(5000);

    const before = transport.requests.length;
    manual.fire();
    await settle();

    expect(transport.requests.length).toBe(before + 1);
    expect(requestPath(transport.requests.at(-1)?.url ?? '')).toBe('/v1/auth/refresh');
  });

  it('does not schedule a retry after the server rejects the refresh', async () => {
    const manual = createManualTimers();
    const { controller, transport } = createHarness({
      steps: [problemStep(401, 'UNAUTHORIZED')],
      vault: createMemoryVault(storedTokens()),
      timers: manual.timers,
    });

    await controller.bootstrap();

    expect(controller.getSnapshot().state).toBe('REJECTED');
    expect(manual.delay()).toBeNull();

    manual.fire();
    await settle();

    expect(transport.requests).toHaveLength(1);
  });
});

describe('session controller: epoch and wipe (AC5, AC6)', () => {
  let db: Db | null = null;

  afterEach(async () => {
    await db?.close();
    db = null;
  });

  async function openDatabase(): Promise<Db> {
    if (db === null) {
      db = await openTestDatabase();
    }

    return db;
  }

  async function seedSessionData(database: Db): Promise<void> {
    await insertMany(database.driver, [
      {
        id: 'note-1',
        workspaceId: 'workspace-1',
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-11-11T00:00:00.000Z',
      },
    ]);
    await database.driver.run(
      'INSERT INTO sync_state (user_id, cursor, watermark) VALUES (?, ?, ?)',
      [USER_ID, 'cursor-1', 'watermark-1'],
    );
    await database.driver.run(
      'INSERT INTO yjs_snapshot (note_id, generation, state, last_used_at) VALUES (?, ?, ?, ?)',
      ['note-1', 1, new Uint8Array([1, 2, 3]), 1],
    );
  }

  async function tableCounts(database: Db): Promise<Record<string, number>> {
    const tables = ['notes', 'yjs_snapshot', 'sync_state'] as const;
    const counts: Record<string, number> = {};

    for (const table of tables) {
      const rows = await database.driver.getAll<{ total: number }>(
        `SELECT COUNT(*) AS total FROM ${table}`,
      );
      counts[table] = rows[0]?.total ?? 0;
    }

    return counts;
  }

  it('wipes notes, snapshots and sync_state in one transaction on explicit logout', async () => {
    const database = await openDatabase();
    await seedSessionData(database);

    const { controller, transport, vault } = createHarness({
      steps: [{ status: 204 }],
      vault: createMemoryVault(storedTokens()),
      openDatabase,
    });

    await controller.bootstrap();
    const epochBefore = controller.getEpoch();

    await controller.signOut();

    expect(controller.getEpoch()).toBe(epochBefore + 1);
    expect(controller.getSnapshot()).toMatchObject({ state: 'LOGGED_OUT', userId: null });
    expect(vault.store.size).toBe(0);
    expect(controller.getAccessToken()).toBeNull();
    expect(await tableCounts(database)).toEqual({
      notes: 0,
      yjs_snapshot: 0,
      sync_state: 0,
    });
    expect(transport.requests.filter((request) => requestPath(request.url) === '/v1/auth/logout')).toHaveLength(
      1,
    );
  });

  it('still wipes locally when the logout request fails on the network', async () => {
    const database = await openDatabase();
    await seedSessionData(database);

    const { controller } = createHarness({
      steps: [{ fail: 'network' }],
      vault: createMemoryVault(storedTokens()),
      openDatabase,
    });

    await controller.bootstrap();
    await controller.signOut();

    expect(controller.getSnapshot().state).toBe('LOGGED_OUT');
    expect((await tableCounts(database)).notes).toBe(0);
  });

  it('does not wipe on DEGRADED or REJECTED (AD-37)', async () => {
    const database = await openDatabase();
    await seedSessionData(database);

    const degraded = createHarness({
      steps: [{ fail: 'network' }],
      vault: createMemoryVault(storedTokens()),
      openDatabase,
    });
    await degraded.controller.bootstrap();
    expect(degraded.controller.getSnapshot().state).toBe('DEGRADED');
    expect((await tableCounts(database)).notes).toBe(1);

    const rejected = createHarness({
      steps: [problemStep(401, 'UNAUTHORIZED')],
      vault: createMemoryVault(storedTokens()),
      openDatabase,
    });
    await rejected.controller.bootstrap();
    expect(rejected.controller.getSnapshot().state).toBe('REJECTED');
    expect((await tableCounts(database)).notes).toBe(1);
    expect((await tableCounts(database)).sync_state).toBe(1);
  });

  it('discards a write whose result arrives after logout (epoch, AC5)', async () => {
    const database = await openDatabase();

    const { controller } = createHarness({
      steps: [{ status: 204 }],
      vault: createMemoryVault(storedTokens()),
      openDatabase,
    });

    await controller.bootstrap();

    const epoch = controller.getEpoch();
    let release: (rows: { readonly id: string }[]) => void = () => {};
    const network = new Promise<{ readonly id: string }[]>((resolve) => {
      release = resolve;
    });

    const applying = (async () => {
      const rows = await network;
      return controller.applyInEpoch(epoch, async (driver) => {
        await insertMany(driver, [
          {
            id: rows[0]?.id ?? 'late-note',
            workspaceId: 'workspace-1',
            type: 'TEXT',
            lifecycle: 'READY',
            noteGeneration: 1,
            version: 1,
            updatedAt: '2026-11-11T00:00:00.000Z',
          },
        ]);
        return rows.length;
      });
    })();

    await controller.signOut();
    release([{ id: 'late-note' }]);

    await expect(applying).resolves.toEqual({ applied: false });
    expect(await count(database.driver, 'workspace-1')).toBe(0);
    expect((await tableCounts(database)).notes).toBe(0);
  });

  it('applies a write when the epoch is still current', async () => {
    const database = await openDatabase();

    const { controller } = createHarness({
      steps: [{ fail: 'network' }],
      vault: createMemoryVault(storedTokens()),
      openDatabase,
    });

    await controller.bootstrap();

    const result = await controller.applyInEpoch(controller.getEpoch(), async (driver) => {
      await insertMany(driver, [
        {
          id: 'note-current',
          workspaceId: 'workspace-1',
          type: 'TEXT',
          lifecycle: 'READY',
          noteGeneration: 1,
          version: 1,
          updatedAt: '2026-11-11T00:00:00.000Z',
        },
      ]);
      return 'ok';
    });

    expect(result).toEqual({ applied: true, value: 'ok' });
    expect(await count(database.driver, 'workspace-1')).toBe(1);
  });

  it('rejects a write with a stale epoch before touching the database', async () => {
    const database = await openDatabase();

    const { controller } = createHarness({
      steps: [{ status: 204 }],
      vault: createMemoryVault(storedTokens()),
      openDatabase,
    });

    await controller.bootstrap();
    const staleEpoch = controller.getEpoch();
    await controller.signOut();

    const task = vi.fn(async () => 'written');
    const result = await controller.applyInEpoch(staleEpoch, task);

    expect(result).toEqual({ applied: false });
    expect(task).not.toHaveBeenCalled();
    expect((await tableCounts(database)).notes).toBe(0);
  });

  it('drops a late refresh and /me after signOut without restoring tokens', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const marker = 'me-body-E3H-S1-marker';
    const gate: { release: ((response: HttpResponse) => void) | null } = { release: null };
    const transport: HttpTransport = {
      request(request) {
        if (request.url.includes('/auth/refresh')) {
          return new Promise<HttpResponse>((resolve) => {
            gate.release = resolve;
          });
        }

        if (request.url.includes('/me')) {
          return Promise.resolve({
            status: 200,
            headers: { 'content-type': 'application/json' },
            text: JSON.stringify({ ...USER, email: marker }),
          });
        }

        return Promise.resolve({ status: 204, headers: {}, text: '' });
      },
    };
    const vault = createMemoryVault(storedTokens());
    const holder: { controller: SessionController | null } = { controller: null };
    const api = createSessionApi({
      transport,
      apiOrigin: ORIGIN,
      getAccessToken: () => holder.controller?.getAccessToken() ?? null,
      onUnauthorized: () => holder.controller?.refreshAccess() ?? Promise.resolve(),
    });
    const controller = createSessionController({
      api,
      vault,
      openDatabase,
      now: () => clock,
      createRequestId: () => 'request-late',
      timers: idleTimers,
    });
    holder.controller = controller;

    const bootstrap = controller.bootstrap();

    for (let step = 0; step < 8 && gate.release === null; step += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }

    expect(gate.release).not.toBeNull();

    await controller.signOut();
    gate.release?.({
      status: 200,
      headers: { 'content-type': 'application/json' },
      text: JSON.stringify(pair('late-E3H')),
    });
    await bootstrap;
    await settle();

    expect(controller.getSnapshot()).toMatchObject({ state: 'LOGGED_OUT', userId: null });
    expect(controller.getAccessToken()).toBeNull();
    expect(vault.store.size).toBe(0);

    const logged = consoleSpies
      .flatMap((spy) => spy.mock.calls.flat())
      .map((argument) => (typeof argument === 'string' ? argument : JSON.stringify(argument)))
      .join('\n');

    expect(logged).not.toContain('access-late-E3H');
    expect(logged).not.toContain('refresh-late-E3H');
    expect(logged).not.toContain(marker);
  });
});

describe('session controller: secrets (AC4, AD-39)', () => {
  it('never writes tokens to console, SQL or URLs', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => {}),
    );
    const database = await openTestDatabase();

    try {
      const { controller, transport } = createHarness({
        steps: [jsonStep(200, pair('login')), jsonStep(200, USER), { status: 204 }],
        openDatabase: async () => database,
      });

      await controller.bootstrap();
      await controller.signIn({ email: 'user@example.com', password: 'secret' });
      await controller.signOut();

      const logged = consoleSpies
        .flatMap((spy) => spy.mock.calls.flat())
        .map((argument) => (typeof argument === 'string' ? argument : JSON.stringify(argument)))
        .join('\n');

      expect(logged).not.toContain('access-login');
      expect(logged).not.toContain('refresh-login');
      expect(logged).not.toContain('secret');

      // Ни один URL не несёт токен: он живёт только в Authorization (AD-36).
      for (const request of transport.requests) {
        expect(request.url).not.toContain('access-login');
        expect(request.url).not.toContain('refresh-login');
      }

      // SQL не содержит токенов: в базе нет ни строки с ними.
      const rows = await database.driver.getAll<Record<string, unknown>>('SELECT * FROM notes');
      expect(rows).toEqual([]);
    } finally {
      await database.close();
    }
  });

  it('sends Authorization only for authenticated calls and never in URLs', async () => {
    const { controller, transport } = createHarness({
      steps: [jsonStep(200, pair('login')), jsonStep(200, USER)],
    });

    await controller.bootstrap();
    await controller.signIn({ email: 'user@example.com', password: 'secret' });

    const loginRequest = transport.requests[0];
    expect(loginRequest?.headers['Authorization']).toBeUndefined();
    expect(loginRequest?.headers['Content-Type']).toBe('application/json');
    expect(loginRequest?.headers['Accept']).toBe('application/json');

    const meRequest = transport.requests[1];
    expect(meRequest?.headers['Authorization']).toBe('Bearer access-login');
  });
});

describe('session controller: typed client contract', () => {
  it('sends exactly one Authorization header and never duplicates it by case', async () => {
    const { controller, transport } = createHarness({
      steps: [jsonStep(200, pair('login')), jsonStep(200, USER)],
    });

    await controller.bootstrap();
    await controller.signIn({ email: 'user@example.com', password: 'secret' });

    for (const request of transport.requests) {
      const authorizationNames = Object.keys(request.headers).filter(
        (name) => name.toLowerCase() === 'authorization',
      );
      expect(authorizationNames.length).toBeLessThanOrEqual(1);
    }
  });

  it('exposes the refresh transport used by the client', () => {
    const transport: HttpTransport = new FakeTransport();
    expect(typeof transport.request).toBe('function');
  });
});

describe('session controller: офлайн-старт и принципал (E6-S1, AC3)', () => {
  let database: Db | null = null;

  afterEach(async () => {
    await database?.close();
    database = null;
  });

  async function openDatabase(): Promise<Db> {
    if (database === null) {
      database = await openTestDatabase();
    }

    return database;
  }

  it('restores nothing on an offline cold start and still reads local rows', async () => {
    const db = await openDatabase();
    await insertMany(db.driver, [
      {
        id: 'note-local',
        workspaceId: 'workspace-1',
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-11-14T00:00:00.000Z',
      },
    ]);

    const { controller, transport, vault } = createHarness({
      steps: [{ fail: 'network' }],
      vault: createMemoryVault(storedTokens()),
      openDatabase,
    });

    await controller.bootstrap();

    // Офлайн-холодный старт: токены есть, принципала нет, восстановление не идёт.
    expect(controller.getSnapshot()).toMatchObject({
      state: 'DEGRADED',
      userId: null,
      restoring: false,
    });
    // Ни тикета, ни сокета: журнал запросов — только refresh (AD-2, AD-33).
    expect(transport.requests.map((request) => requestPath(request.url))).toEqual([
      '/v1/auth/refresh',
    ]);
    // Данные не вычищены и читаются из SQLite без сети (AD-24, AD-37).
    const rows = await db.driver.getAll<{ id: string }>('SELECT id FROM notes ORDER BY id');
    expect(rows).toEqual([{ id: 'note-local' }]);
    expect(vault.store.get(TOKEN_KEYS.refresh)).toBe('refresh-stored');
  });

  it('keeps AUTHENTICATED without a principal when /me fails on the network', async () => {
    const manual = createManualTimers();
    const { controller, transport } = createHarness({
      steps: [
        { fail: 'network' },
        jsonStep(200, pair('rotated')),
        { fail: 'network' },
        // Серия повторов GET закрывается сразу: `aborted` не ретраится, и
        // тесту не нужны настоящие паузы клиента между попытками.
        { fail: 'aborted' },
        { fail: 'aborted' },
      ],
      vault: createMemoryVault(storedTokens()),
      timers: manual.timers,
    });

    await controller.bootstrap();
    expect(controller.getSnapshot()).toMatchObject({ state: 'DEGRADED', userId: null });

    // Сеть вернулась: refresh прошёл, `/me` упал сетью.
    manual.fire();
    await settle();

    expect(controller.getSnapshot()).toMatchObject({
      state: 'AUTHENTICATED',
      userId: null,
      restoring: false,
    });
    // Отказ сети — не отказ сервера: `REJECTED` не выставляется, токены целы.
    expect(controller.getSnapshot().state).not.toBe('REJECTED');
    expect(controller.getAccessToken()).toBe('access-rotated');
    expect(transport.requests.map((request) => requestPath(request.url))).toEqual([
      '/v1/auth/refresh',
      '/v1/auth/refresh',
      '/v1/me',
    ]);
    // Повтор продолжается тем же интервалом, а не новым таймером.
    expect(manual.delay()).toBe(5000);
  });

  it('does not restore the principal when /me resolves after signOut', async () => {
    const db = await openDatabase();
    const gate: { release: ((response: HttpResponse) => void) | null } = { release: null };
    const transport: HttpTransport = {
      request(request) {
        const path = requestPath(request.url);

        if (path === '/v1/auth/refresh') {
          return Promise.resolve({
            status: 200,
            headers: { 'content-type': 'application/json' },
            text: JSON.stringify(pair('rotated')),
          });
        }

        if (path === '/v1/me') {
          return new Promise<HttpResponse>((resolve) => {
            gate.release = resolve;
          });
        }

        return Promise.resolve({ status: 204, headers: {}, text: '' });
      },
    };
    const vault = createMemoryVault(storedTokens());

    // Собранный композиционный корень, а не ручная подстановка зависимостей.
    const controller = createWiredSessionController({
      vault,
      openDatabase: async () => db,
      transport,
      apiOrigin: ORIGIN,
      now: () => clock,
      timers: idleTimers,
    });

    const bootstrap = controller.bootstrap();

    for (let step = 0; step < 8 && gate.release === null; step += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(gate.release).not.toBeNull();

    await controller.signOut();
    const epochAfterLogout = controller.getEpoch();

    gate.release?.({
      status: 200,
      headers: { 'content-type': 'application/json' },
      text: JSON.stringify(USER),
    });
    await bootstrap;
    await settle();

    // Ответ `/me` старого поколения не воскрешает принципал (AD-36).
    expect(controller.getSnapshot()).toMatchObject({ state: 'LOGGED_OUT', userId: null });
    expect(controller.getEpoch()).toBe(epochAfterLogout);
    expect(controller.getAccessToken()).toBeNull();
    expect(vault.store.size).toBe(0);
  });
});

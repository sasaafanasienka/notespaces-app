/**
 * Общая оснастка тестов оркестратора сессии (E6-S7).
 *
 * Две фикстуры по двум разным вопросам, и ни одного утверждения:
 *
 * - `openSessionFixture` — **настоящая** SQLite, настоящий `FakeTransport`,
 *   настоящие `createPushRunner`/`createPullRunner` и записывающие порты тикетов,
 *   обмена и компакции. Этим доказывается порядок и единственность на реальных
 *   движках S3/S4, а не на поддельных промисах.
 * - `openScriptedSession` — те же порты с управляемыми промисами push и pull.
 *   Нужна там, где проверяется состояние движка (single-flight, флаг
 *   дополнительного прогона, рестарт), а не сеть.
 *
 * Ни один тест не ходит в сеть: HTTP — `FakeTransport`, сокет не поднимается.
 */

import { createApiClient, type ApiClient } from '@/shared/api';
import { FakeTransport, type FakeStep } from '@/shared/api/__tests__/fakeTransport';
import type { Db, SqlDriver } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { enqueueCommand, type EnqueueCommandInput, type OutboxCommand } from '../outbox';
import { commandIds } from '../outbox/__tests__/support';
import { createPullRunner, type PullRunResult } from '../pull';
import { createPushRunner, type PushRunResult } from '../push';
import {
  createSyncSession,
  type SyncDurableStateVector,
  type SyncExchangeStep,
  type SyncRunResult,
  type SyncSession,
  type SyncSessionState,
  type SyncTicketStep,
  type SyncTriggerReason,
} from '../session';

/** База API теста: сравнение URL целиком, без реального хоста. */
export const TEST_API_ORIGIN = 'https://api.test/v1';

/** Access-токен теста: проверяется, что он едет только заголовком. */
export const TEST_ACCESS_TOKEN = 'access-session-1';

/** Пользователь теста: ключ `sync_state` (AD-37). */
export const TEST_USER_ID = '01JUSER000000000000000000A';

/** Workspace теста: ULID-подобная строка, чтобы фикстура была похожа на контракт. */
export const TEST_WORKSPACE_ID = '01JWORKSPACE0000000000000A';

/** Две заметки теста: открытая и «изменённая, но не открытая» (AC5). */
export const TEST_OPEN_NOTE_ID = '01JNOTE00000000000000000001';
export const TEST_CLOSED_NOTE_ID = '01JNOTE00000000000000000002';

/** DV теста: байты не разбираются движком, поэтому форма — ровно длина. */
export function durableStateVector(bytes: readonly number[] = [0, 0]): Uint8Array {
  return new Uint8Array(bytes);
}

/** Вызов порта в порядке прогона: ровно то, что доказывает AC1. */
export type PortTraceEntry = 'push' | 'pull' | 'tickets' | 'yjs-exchange' | 'compaction';

/** Записанный вызов шага `tickets`. */
export interface TicketCall {
  readonly noteIds: readonly string[];
}

/** Записанный вызов шага `yjs-exchange`. */
export interface ExchangeCall {
  readonly noteIds: readonly string[];
}

/** Записанный вызов компакции: те же поля, что получил порт. */
export interface CompactionCall {
  readonly noteId: string;
  readonly generation: number;
  readonly bytes: number;
}

/** Управляемое состояние сессии, которое тест меняет по ходу прогона. */
export interface SessionControl {
  userId: string | null;
  sessionState: SyncSessionState;
  epoch: number;
  openNoteIds: readonly string[];
  /** DV, которые «придут» на шаге обмена: `noteId → байты`. */
  readonly durableStateVectors: Map<string, { generation: number; bytes: Uint8Array }>;
  /** Заметки, тикет для которых не выдаётся (AC5). */
  readonly ticketFailures: Set<string>;
  /** Заметки, компакция которых бросает (AC7: хвост остаётся). */
  readonly compactionFailures: Set<string>;
  /** Хук после шага pull: смена epoch/личности посреди прогона (AC4). */
  afterPull: (() => void) | null;
}

/** Фикстура с настоящими движками S3/S4 и настоящей базой. */
export interface SessionFixture {
  readonly db: Db;
  readonly transport: FakeTransport;
  readonly client: ApiClient;
  readonly session: SyncSession;
  readonly control: SessionControl;
  /** Вызовы портов в порядке прогона. */
  readonly trace: PortTraceEntry[];
  readonly ticketCalls: TicketCall[];
  readonly exchangeCalls: ExchangeCall[];
  readonly compactionCalls: CompactionCall[];
  /** Ставит команду в очередь детерминированным `commandId`. */
  enqueue(input: EnqueueCommandInput): Promise<OutboxCommand>;
  /** Один прогон движка. */
  run(reason?: SyncTriggerReason): Promise<SyncRunResult>;
}

export interface OpenSessionFixtureOptions {
  readonly steps?: readonly FakeStep[];
  readonly db?: Db;
  readonly userId?: string | null;
  readonly sessionState?: SyncSessionState;
  readonly openNoteIds?: readonly string[];
}

/** Пишет курсор напрямую: доказательство «курсор уже есть» (AC1). */
export async function setCursor(
  driver: SqlDriver,
  userId: string,
  cursor: string,
  watermark = 'watermark-0',
  authorizationGeneration = 1,
): Promise<void> {
  await driver.run(
    `INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       cursor = excluded.cursor,
       watermark = excluded.watermark,
       authorization_generation = excluded.authorization_generation`,
    [userId, cursor, watermark, authorizationGeneration],
  );
}

/** Состояние курсора после прогона. */
export async function readSessionCursor(
  driver: SqlDriver,
  userId: string,
): Promise<{ cursor: string | null; watermark: string | null; authorizationGeneration: number }> {
  const rows = await driver.getAll<{
    cursor: string | null;
    watermark: string | null;
    authorization_generation: number;
  }>(
    `SELECT cursor, watermark, authorization_generation FROM sync_state WHERE user_id = ?`,
    [userId],
  );
  const row = rows[0];

  return row === undefined
    ? { cursor: null, watermark: null, authorizationGeneration: 0 }
    : {
        cursor: row.cursor,
        watermark: row.watermark,
        authorizationGeneration: row.authorization_generation,
      };
}

/**
 * Собирает фикстуру на настоящей SQLite и настоящих движках push/pull.
 *
 * `sleep` подменён: сеть в тестах объявлена сценарием, а реальных таймеров нет
 * (NFR2). Задержки пишутся в массив — их проверяют тесты повторов, а не ожидание.
 */
export async function openSessionFixture(
  options: OpenSessionFixtureOptions = {},
): Promise<SessionFixture> {
  const db = options.db ?? (await openTestDatabase());
  const transport = new FakeTransport(options.steps ?? []);
  const nextCommandId = commandIds();

  const client = createApiClient({
    transport,
    apiOrigin: TEST_API_ORIGIN,
    apiV2Origin: 'https://api.test/v2',
    getAccessToken: () => TEST_ACCESS_TOKEN,
    sleep: async () => undefined,
    random: () => 0.5,
    baseDelayMs: 500,
  });

  const control: SessionControl = {
    userId: options.userId === undefined ? TEST_USER_ID : options.userId,
    sessionState: options.sessionState ?? 'AUTHENTICATED',
    epoch: 1,
    openNoteIds: options.openNoteIds ?? [],
    durableStateVectors: new Map(),
    ticketFailures: new Set(),
    compactionFailures: new Set(),
    afterPull: null,
  };

  const trace: PortTraceEntry[] = [];
  const ticketCalls: TicketCall[] = [];
  const exchangeCalls: ExchangeCall[] = [];
  const compactionCalls: CompactionCall[] = [];

  const pushRunner = createPushRunner({
    driver: db.driver,
    client,
    getEpoch: () => control.epoch,
  });
  const pullRunner = createPullRunner({
    driver: db.driver,
    client,
    getUserId: () => control.userId,
    getEpoch: () => control.epoch,
  });

  const session = createSyncSession({
    driver: db.driver,
    push: {
      async push(): Promise<PushRunResult> {
        trace.push('push');

        return pushRunner.push();
      },
    },
    pull: {
      async pull(): Promise<PullRunResult> {
        trace.push('pull');

        const result = await pullRunner.pull();

        // Хук после pull: тест AC4 меняет epoch/личность прямо здесь.
        control.afterPull?.();

        return result;
      },
    },
    getSessionState: () => control.sessionState,
    getUserId: () => control.userId,
    getEpoch: () => control.epoch,
    readOpenNoteIds: () => control.openNoteIds,
    requestTickets: async (noteIds): Promise<SyncTicketStep> => {
      trace.push('tickets');
      ticketCalls.push({ noteIds: [...noteIds] });

      const failed = noteIds
        .filter((noteId) => control.ticketFailures.has(noteId))
        .map((noteId) => ({ noteId, code: 'TICKET_FAILED' }));

      return { requested: noteIds.length - failed.length, failed };
    },
    exchange: async (noteIds): Promise<SyncExchangeStep> => {
      trace.push('yjs-exchange');
      exchangeCalls.push({ noteIds: [...noteIds] });

      const notes: SyncDurableStateVector[] = [];

      for (const noteId of noteIds) {
        const record = control.durableStateVectors.get(noteId);

        if (record === undefined) continue;

        notes.push({
          noteId,
          generation: record.generation,
          durableStateVector: record.bytes,
        });
      }

      return { notes };
    },
    compact: async (input): Promise<void> => {
      trace.push('compaction');
      compactionCalls.push({
        noteId: input.noteId,
        generation: input.generation,
        bytes: input.durableStateVector.length,
      });

      if (control.compactionFailures.has(input.noteId)) {
        throw new Error('COMPACTION_FAILED');
      }
    },
    now: () => Date.now(),
  });

  return {
    db,
    transport,
    client,
    session,
    control,
    trace,
    ticketCalls,
    exchangeCalls,
    compactionCalls,
    enqueue: (input) => enqueueCommand(db.driver, input, { createCommandId: nextCommandId }),
    run: (reason = 'gesture') => session.runSync(reason),
  };
}

/** Управляемый промис: тест решает, когда шаг завершится. */
export interface Gate<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function createGate<T>(): Gate<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;

  const promise = new Promise<T>((resolveFn, rejectFn) => {
    resolve = resolveFn;
    reject = rejectFn;
  });

  return { promise, resolve, reject };
}

/** Полный результат pull «дочитано»: поля контракта, чтобы типы не врали. */
export function completePull(overrides: { pages?: number; snapshot?: boolean } = {}): PullRunResult {
  return {
    outcome: 'complete',
    pages: overrides.pages ?? 1,
    changes: 0,
    applied: 0,
    ignored: 0,
    classified: 0,
    skipped: 0,
    fenced: 0,
    duplicates: 0,
    cursor: 'cursor-1',
    watermark: 'watermark-1',
    authorizationGeneration: 1,
    snapshot: overrides.snapshot ?? false,
    snapshotCompleted: false,
    purges: [],
    unfenced: [],
    stoppedWorkspaces: [],
    countsByKind: {},
  };
}

/** Фикстура с управляемыми push/pull: проверяет состояние движка, а не сеть. */
export interface ScriptedSession {
  readonly db: Db;
  readonly session: SyncSession;
  readonly calls: {
    push: number;
    pull: number;
    tickets: number;
    exchange: number;
    compaction: number;
  };
  /** Ворота первого push; последующие push завершаются пустым результатом. */
  readonly pushGate: Gate<PushRunResult>;
  /** Ворота первого pull; последующие pull завершаются `completePull()`. */
  readonly pullGate: Gate<PullRunResult>;
}

export interface OpenScriptedSessionOptions {
  readonly hold: 'push' | 'pull';
  /** Результат первого pull; по умолчанию — «дочитано без снапшота». */
  readonly firstPull?: PullRunResult;
  /** Результат первого push; по умолчанию — «отправлять нечего». */
  readonly firstPush?: PushRunResult;
}

/**
 * Собирает движок, у которого первый push или pull висит до `release()`.
 *
 * Так проверяются ровно те свойства, которые нельзя увидеть в сети: второй
 * вызов получает тот же промис, а пять триггеров дают один дополнительный прогон.
 */
export async function openScriptedSession(
  options: OpenScriptedSessionOptions,
): Promise<ScriptedSession> {
  const db = await openTestDatabase();
  const pullGate = createGate<PullRunResult>();
  const pushGate = createGate<PushRunResult>();
  const calls = { push: 0, pull: 0, tickets: 0, exchange: 0, compaction: 0 };

  const session = createSyncSession({
    driver: db.driver,
    push: {
      push(): Promise<PushRunResult> {
        calls.push += 1;

        if (calls.push === 1 && options.hold === 'push') return pushGate.promise;

        return Promise.resolve(options.firstPush ?? { outcome: 'empty' });
      },
    },
    pull: {
      pull(): Promise<PullRunResult> {
        calls.pull += 1;

        if (calls.pull === 1 && options.hold === 'pull') return pullGate.promise;

        return Promise.resolve(options.firstPull ?? completePull());
      },
    },
    getSessionState: () => 'AUTHENTICATED',
    getUserId: () => TEST_USER_ID,
    getEpoch: () => 1,
    readOpenNoteIds: () => [],
    requestTickets: async (): Promise<SyncTicketStep> => {
      calls.tickets += 1;

      return { requested: 0, failed: [] };
    },
    exchange: async (): Promise<SyncExchangeStep> => {
      calls.exchange += 1;

      return { notes: [] };
    },
    compact: async (): Promise<void> => {
      calls.compaction += 1;
    },
    now: () => Date.now(),
  });

  return { db, session, calls, pushGate, pullGate };
}

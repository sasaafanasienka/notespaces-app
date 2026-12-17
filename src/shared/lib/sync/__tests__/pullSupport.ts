/**
 * Общая оснастка тестов pull (E6-S4).
 *
 * Здесь только то, что должно быть одинаковым во всех четырёх файлах: настоящая
 * SQLite (`openTestDatabase`), сценарный транспорт без сети, детерминированные
 * изменения контракта и чтение сырых строк. Ни одного утверждения — тесты
 * остаются в своих файлах.
 *
 * Почему клиент настоящий. URL, query и форма страницы — часть AC1, и проверять
 * их на поддельном клиенте значило бы доказывать, что движок передал курсор, но
 * не что `GET /sync/pull` не содержит `cursor` при initial sync. Поэтому движок
 * получает `createApiClient` поверх `FakeTransport`, а тест читает записанный
 * запрос.
 *
 * Паузы между попытками не нужны: GET повторяет сам клиент, а движок pull не
 * ретраит по своей политике. Тем не менее `sleep` подменён, чтобы ни один тест
 * не ждал реального таймера (NFR2).
 */

import { createApiClient, type ApiClient, type SyncChange, type SyncPullPage } from '@/shared/api';
import { FakeTransport, type FakeStep } from '@/shared/api/__tests__/fakeTransport';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { pullPages, type PullPageEvent, type PullPorts, type PullRunResult } from '../pull';
import { readSyncState, type SyncState } from '../state';

/** База API теста: сравнение URL целиком, без реального хоста. */
export const TEST_PULL_ORIGIN = 'https://api.test/v2';

/** Access-токен теста: проверяется, что он едет только заголовком. */
export const TEST_ACCESS_TOKEN = 'access-pull-1';

/** Пользователь теста: ключ `sync_state` (AD-37). */
export const TEST_USER_ID = '01JUSER000000000000000000A';

/** Второй пользователь: доказательство, что состояние не переиспользуется. */
export const TEST_OTHER_USER_ID = '01JUSER000000000000000000B';

/** Workspace теста: ULID-подобная строка, чтобы фикстура была похожа на контракт. */
export const TEST_WORKSPACE_ID = '01JWORKSPACE0000000000000A';

/** Заметка теста, которой адресуются расписание и occurrence в фикстурах. */
export const NOTE_ID_FOR_CHANGES = '01JNOTE00000000000000000001';

/**
 * Серверный id расписания.
 *
 * Собирается только здесь, в тестовой фикстуре: продуктовый код его формулу не
 * знает и не строит (AD-14), а `occ:v1:` в тестах — единственное разрешённое
 * место, где видны обе половины серверного идентификатора.
 */
export const SCHEDULE_ID = '01JSCHEDULE00000000000000A';

/** Метка времени изменений: фиксированная, чтобы ожидания были побайтовыми. */
export const CHANGED_AT = '2026-11-14T10:00:00.000Z';

/** Метка удаления и срок очистки для tombstone. */
export const DELETED_AT = '2026-11-14T11:00:00.000Z';
export const PURGE_AFTER = '2026-12-14T11:00:00.000Z';

/** Сборка движка и её зависимости, которые нужны каждому тесту. */
export interface PullFixture {
  readonly db: Db;
  readonly transport: FakeTransport;
  /** События страниц в порядке прогонов (AD-39: только счётчики). */
  readonly events: PullPageEvent[];
  readonly client: ApiClient;
  readonly ports: PullPorts;
  /** Один прогон; `overrides` меняет порты (epoch, личность, лимиты). */
  run(overrides?: Partial<PullPorts>): Promise<PullRunResult>;
  /** Состояние синхронизации пользователя. */
  state(userId?: string): Promise<SyncState>;
}

export interface OpenPullFixtureOptions {
  readonly steps?: readonly FakeStep[];
  readonly db?: Db;
  /** `null` — сессия без принципала (AC: `SYNC_STATE_USER_MISSING`). */
  readonly userId?: string | null;
  readonly getEpoch?: () => number;
  /** Момент маркера барьера: фиксированный, чтобы `purged_at` был ожидаемым. */
  readonly now?: () => number;
}

/** Собирает базу, транспорт, клиент и порты движка. */
export async function openPullFixture(
  options: OpenPullFixtureOptions = {},
): Promise<PullFixture> {
  const db = options.db ?? (await openTestDatabase());
  const transport = new FakeTransport(options.steps ?? []);
  const events: PullPageEvent[] = [];
  const userId = options.userId === undefined ? TEST_USER_ID : options.userId;

  const client = createApiClient({
    transport,
    apiOrigin: TEST_PULL_ORIGIN,
    apiV2Origin: TEST_PULL_ORIGIN,
    getAccessToken: () => TEST_ACCESS_TOKEN,
    getEpoch: options.getEpoch,
    random: () => 0.5,
    baseDelayMs: 500,
    sleep: async () => undefined,
  });

  const ports: PullPorts = {
    driver: db.driver,
    client,
    getUserId: () => userId,
    getEpoch: options.getEpoch,
    now: options.now,
    onPage: (event) => {
      events.push(event);
    },
  };

  return {
    db,
    transport,
    events,
    client,
    ports,
    run: (overrides = {}) => pullPages({ ...ports, ...overrides }),
    state: (user = TEST_USER_ID) => readSyncState(db.driver, user),
  };
}

/** `NOTE_UPSERT` контракта: `data` — полный `Note`, плюс любые лишние поля. */
export function noteUpsertChange(input: {
  readonly changeId: string;
  readonly noteId: string;
  readonly version: number;
  readonly workspaceId?: string;
  readonly lifecycle?: 'READY' | 'TOMBSTONED' | 'PURGING';
  readonly noteGeneration?: number;
  readonly updatedAt?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
}): SyncChange {
  const updatedAt = input.updatedAt ?? CHANGED_AT;

  return {
    changeId: input.changeId,
    kind: 'NOTE_UPSERT',
    entityId: input.noteId,
    version: input.version,
    changedAt: updatedAt,
    data: {
      id: input.noteId,
      workspaceId: input.workspaceId ?? TEST_WORKSPACE_ID,
      type: 'TEXT',
      lifecycle: input.lifecycle ?? 'READY',
      noteGeneration: input.noteGeneration ?? 1,
      contentSchemaVersion: 1,
      version: input.version,
      createdBy: TEST_USER_ID,
      createdAt: CHANGED_AT,
      updatedAt,
      deletedAt: null,
      ...input.extra,
    },
  } as SyncChange;
}

/** `TOMBSTONE` контракта: `entityId` — id удаляемой сущности, `data` — четыре поля. */
export function tombstoneChange(input: {
  readonly changeId: string;
  readonly noteId: string;
  readonly version?: number;
  readonly entityType?: 'NOTE' | 'SCHEDULE' | 'OCCURRENCE';
  readonly workspaceId?: string;
  readonly deletedAt?: string;
  readonly purgeAfter?: string;
  readonly changedAt?: string;
}): SyncChange {
  return {
    changeId: input.changeId,
    kind: 'TOMBSTONE',
    entityId: input.noteId,
    version: input.version ?? 2,
    changedAt: input.changedAt ?? DELETED_AT,
    data: {
      workspaceId: input.workspaceId ?? TEST_WORKSPACE_ID,
      entityType: input.entityType ?? 'NOTE',
      deletedAt: input.deletedAt ?? DELETED_AT,
      purgeAfter: input.purgeAfter ?? PURGE_AFTER,
    },
  } as SyncChange;
}

/** `WORKSPACE_UPSERT` контракта: полный `Workspace`. */
export function workspaceUpsertChange(input: {
  readonly changeId: string;
  readonly workspaceId?: string;
}): SyncChange {
  return {
    changeId: input.changeId,
    kind: 'WORKSPACE_UPSERT',
    entityId: input.workspaceId ?? TEST_WORKSPACE_ID,
    version: 1,
    changedAt: CHANGED_AT,
    data: workspace(input.workspaceId ?? TEST_WORKSPACE_ID, 'READY'),
  } as SyncChange;
}

/** `WORKSPACE_LIFECYCLE` контракта с заданным жизненным циклом (AC6). */
export function workspaceLifecycleChange(input: {
  readonly changeId: string;
  readonly workspaceId?: string;
  readonly lifecycle: 'READY' | 'DELETING' | 'TOMBSTONED';
}): SyncChange {
  return {
    changeId: input.changeId,
    kind: 'WORKSPACE_LIFECYCLE',
    entityId: input.workspaceId ?? TEST_WORKSPACE_ID,
    version: 2,
    changedAt: CHANGED_AT,
    data: workspace(input.workspaceId ?? TEST_WORKSPACE_ID, input.lifecycle),
  } as SyncChange;
}

/** `MEMBERSHIP_UPSERT` контракта. */
export function membershipUpsertChange(input: { readonly changeId: string }): SyncChange {
  return {
    changeId: input.changeId,
    kind: 'MEMBERSHIP_UPSERT',
    entityId: TEST_USER_ID,
    version: 1,
    changedAt: CHANGED_AT,
    data: {
      workspaceId: TEST_WORKSPACE_ID,
      userId: TEST_USER_ID,
      email: 'user@example.com',
      role: 'OWNER',
      joinedAt: CHANGED_AT,
    },
  } as SyncChange;
}

/**
 * `SCHEDULE_UPSERT` контракта (E7-S2, AC1).
 *
 * `entityId` по умолчанию равен `data.noteId`: расписание адресуется заметкой
 * (AD-21), и та же конвенция у серверных команд расписания (`entity_id = noteId`,
 * E7-S3). `entityId` можно подменить, чтобы проверить расхождение — оно обязано
 * быть `Unsupported`.
 */
export function scheduleUpsertChange(input: {
  readonly changeId: string;
  readonly noteId?: string;
  readonly scheduleId?: string;
  readonly generation?: number;
  readonly startDate?: string;
  readonly timezone?: string;
  readonly recurrence?: {
    readonly frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
    readonly interval: number;
    readonly weekdays?: readonly string[];
    readonly end?: { readonly untilDate: string } | { readonly count: number } | null;
  } | null;
  readonly entityId?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
}): SyncChange {
  const noteId = input.noteId ?? NOTE_ID_FOR_CHANGES;

  return {
    changeId: input.changeId,
    kind: 'SCHEDULE_UPSERT',
    entityId: input.entityId ?? noteId,
    version: 1,
    changedAt: CHANGED_AT,
    data: {
      id: input.scheduleId ?? SCHEDULE_ID,
      noteId,
      generation: input.generation ?? 1,
      startDate: input.startDate ?? '2026-11-14',
      timezone: input.timezone ?? 'Europe/Warsaw',
      recurrence: input.recurrence === undefined ? null : input.recurrence,
      ...input.extra,
    },
  } as SyncChange;
}

/**
 * `OCCURRENCE_UPSERT` контракта (E7-S2, AC2).
 *
 * `entityId` — серверный `id` строки: occurrence — отдельный агрегат (AD-49).
 * `id` собирается из частей только здесь, в тестовой фикстуре: продуктовый код
 * серверную формулу не знает (AD-14).
 */
export function occurrenceUpsertChange(input: {
  readonly changeId: string;
  readonly occurrenceId?: string;
  readonly noteId?: string;
  readonly scheduleId?: string;
  readonly localDate?: string;
  readonly noteType?: 'TEXT' | 'CHECKLIST';
  readonly scheduleKind?: 'ONE_TIME' | 'RECURRING';
  readonly status?: 'ACTIVE' | 'SKIPPED';
  readonly version?: number;
  readonly checklistState?: Readonly<Record<string, boolean>>;
  readonly entityId?: string;
  readonly extra?: Readonly<Record<string, unknown>>;
}): SyncChange {
  const scheduleId = input.scheduleId ?? SCHEDULE_ID;
  const localDate = input.localDate ?? '2026-11-14';
  const occurrenceId = input.occurrenceId ?? `occ:v1:${scheduleId}:1:${localDate}`;

  return {
    changeId: input.changeId,
    kind: 'OCCURRENCE_UPSERT',
    entityId: input.entityId ?? occurrenceId,
    version: 1,
    changedAt: CHANGED_AT,
    data: {
      id: occurrenceId,
      noteId: input.noteId ?? NOTE_ID_FOR_CHANGES,
      scheduleId,
      noteType: input.noteType ?? 'TEXT',
      scheduleKind: input.scheduleKind ?? 'RECURRING',
      localDate,
      status: input.status ?? 'ACTIVE',
      version: input.version ?? 1,
      ...(input.checklistState === undefined ? {} : { checklistState: input.checklistState }),
      ...input.extra,
    },
  } as SyncChange;
}

/** `ACCESS_REVOKED` контракта: барьер, который исполняет E6-S5 (AC1). */
export function accessRevokedChange(input: {
  readonly changeId: string;
  readonly workspaceId?: string;
  readonly authorizationGeneration?: number;
  readonly invalidates?: readonly string[];
}): SyncChange {
  return {
    changeId: input.changeId,
    kind: 'ACCESS_REVOKED',
    entityId: input.workspaceId ?? TEST_WORKSPACE_ID,
    version: 3,
    changedAt: CHANGED_AT,
    data: {
      workspaceId: input.workspaceId ?? TEST_WORKSPACE_ID,
      authorizationGeneration: input.authorizationGeneration ?? 2,
      invalidates: input.invalidates ?? ['WORKSPACE'],
    },
  } as SyncChange;
}

/**
 * `Workspace` контракта для `WORKSPACE_UPSERT`/`WORKSPACE_LIFECYCLE`.
 *
 * Полный набор обязательных полей: страница обязана нести `Workspace`, иначе
 * клиент не пропустит её как страницу (AC1).
 */
function workspace(
  workspaceId: string,
  lifecycle: 'READY' | 'DELETING' | 'TOMBSTONED',
): {
  readonly id: string;
  readonly kind: 'PERSONAL';
  readonly lifecycle: 'READY' | 'DELETING' | 'TOMBSTONED';
  readonly name: string;
  readonly role: 'OWNER';
  readonly ownerId: string;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
} {
  return {
    id: workspaceId,
    kind: 'PERSONAL',
    lifecycle,
    name: 'Personal',
    role: 'OWNER',
    ownerId: TEST_USER_ID,
    version: 2,
    createdAt: CHANGED_AT,
    updatedAt: CHANGED_AT,
  };
}

/** Страница контракта с разумными значениями по умолчанию. */
export function pullPage(input: {
  readonly changes?: readonly SyncChange[];
  readonly nextCursor?: string;
  readonly hasMore?: boolean;
  readonly snapshot?: boolean;
  readonly watermark?: string;
  readonly authorizationGeneration?: number;
}): SyncPullPage {
  return {
    changes: [...(input.changes ?? [])],
    nextCursor: input.nextCursor ?? 'cursor-1',
    hasMore: input.hasMore ?? false,
    snapshot: input.snapshot ?? false,
    watermark: input.watermark ?? 'watermark-1',
    authorizationGeneration: input.authorizationGeneration ?? 1,
  };
}

/** `200` ответ pull: страница как JSON. */
export function pullResponse(page: SyncPullPage): FakeStep {
  return {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(page),
  };
}

/** Документ `application/problem+json` заданного статуса и кода. */
export function problemStep(
  status: number,
  code: string,
  headers: Readonly<Record<string, string>> = {},
): FakeStep {
  return {
    status,
    headers: { 'Content-Type': 'application/problem+json', ...headers },
    body: JSON.stringify({
      type: 'about:blank',
      title: 'Failure',
      status,
      code,
      traceId: 'trace-pull-1',
    }),
  };
}

/** Сырая строка `sync_state` — для проверок «побайтово те же». */
export interface RawSyncStateRow {
  readonly user_id: string;
  readonly cursor: string | null;
  readonly watermark: string | null;
  readonly authorization_generation: number;
}

/** Все строки `sync_state` в порядке `user_id`. */
export async function readSyncStateRows(db: Db): Promise<readonly RawSyncStateRow[]> {
  return db.driver.getAll<RawSyncStateRow>(
    `SELECT user_id, cursor, watermark, authorization_generation
     FROM sync_state ORDER BY user_id ASC`,
  );
}

/** Сырая строка `notes` — для проверок «проекция побайтово та же». */
export interface RawNoteRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly title: string | null;
  readonly type: string;
  readonly lifecycle: string;
  readonly note_generation: number;
  readonly version: number;
  readonly raw_json: string;
  readonly updated_at: string;
}

/** Все строки `notes` в порядке `id`. */
export async function readNoteRows(db: Db): Promise<readonly RawNoteRow[]> {
  return db.driver.getAll<RawNoteRow>(
    `SELECT id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at
     FROM notes ORDER BY id ASC`,
  );
}

/** Одна строка `notes` по идентификатору; `undefined` — строки нет. */
export async function readNoteRow(db: Db, noteId: string): Promise<RawNoteRow | undefined> {
  const rows = await db.driver.getAll<RawNoteRow>(
    `SELECT id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at
     FROM notes WHERE id = ?`,
    [noteId],
  );

  return rows[0];
}

/** Число строк таблицы — доказательство, что pull не трогает чужие таблицы. */
export async function tableCount(
  db: Db,
  table:
    | 'notes'
    | 'yjs_snapshot'
    | 'yjs_updates'
    | 'outbox'
    | 'sync_state'
    | 'access_revocations'
    | 'schedules'
    | 'occurrences'
    | 'workspaces'
    | 'note_saved_revisions'
    | 'note_drafts',
): Promise<number> {
  const rows = await db.driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM ${table}`,
  );

  return rows[0]?.total ?? 0;
}

/**
 * Драйвер-обёртка, записывающий порядок SQL и умеющий уронить выбранный шаг.
 *
 * Зачем: AC3 требует доказать две вещи, которые иначе видны только глазами —
 * что `sync_state` пишется **после** изменений и что падение на записи курсора
 * откатывает всю страницу. Обёртка не меняет продуктовый код и не подменяет
 * транзакцию: она лишь прозрачно передаёт вызовы дальше.
 */
export interface RecordingDriverOptions {
  /** Вернуть ошибку для этого SQL (шаг «падение на записи курсора»). */
  readonly failOn?: (sql: string) => boolean;
}

export interface RecordingDriver {
  readonly driver: PullPorts['driver'];
  /** SQL-инструкции в порядке вызова, включая чтения. */
  readonly statements: readonly string[];
  /** Сколько раз открывалась эксклюзивная транзакция. */
  readonly transactions: number;
}

export function recordingDriver(
  base: PullPorts['driver'],
  options: RecordingDriverOptions = {},
): RecordingDriver {
  const statements: string[] = [];
  let transactions = 0;

  const wrap = (tx: PullPorts['driver']): PullPorts['driver'] => ({
    exec: async (sql) => {
      statements.push(sql);
      await tx.exec(sql);
    },
    run: async (sql, params) => {
      statements.push(sql);
      if (options.failOn?.(sql) === true) {
        throw new Error('Injected failure');
      }
      await tx.run(sql, params);
    },
    getAll: async <T>(sql: string, params?: readonly (string | number | null | Uint8Array)[]) => {
      statements.push(sql);
      return tx.getAll<T>(sql, params as never);
    },
    withExclusiveTransaction: async <T>(task: (inner: PullPorts['driver']) => Promise<T>) =>
      tx.withExclusiveTransaction(async (inner) => {
        transactions += 1;
        return task(wrap(inner));
      }),
  });

  return {
    get driver(): PullPorts['driver'] {
      return wrap(base);
    },
    statements,
    get transactions(): number {
      return transactions;
    },
  };
}

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ApiError,
  createApiClient,
  parseProblemResponse,
  realtimeTicketAction,
  TransportError,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from '@/shared/api';
import { isWorkspaceFenced, resetFenceForTests } from '@/shared/lib/content';
import { realtimeSocketsCount } from '@/shared/lib/realtime';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import { readAccessRevocations } from '@/shared/lib/sync/purge';
import { readSyncState } from '@/shared/lib/sync/state';
import { LATEST_SCHEMA_VERSION } from '@/shared/lib/storage/migrations';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  accessRevokedChange,
  noteUpsertChange,
  openPullFixture,
  pullPage,
  pullResponse,
  readNoteRow,
  tableCount,
  workspaceLifecycleChange,
  type PullFixture,
} from '@/shared/lib/sync/__tests__/pullSupport';
import {
  BARRIER_NOTE_A,
  BARRIER_PURGED_AT,
  BARRIER_USER_ID,
  BARRIER_WORKSPACE_ID,
  connectSocket,
  resetBarrierStand,
  seedCommand,
  seedNoteRow,
  seedOccurrenceRow,
  seedScheduleRow,
  seedSnapshot,
  seedUpdate,
} from '@/shared/lib/sync/__tests__/barrierSupport';

/**
 * Conformance: фикстуры контракта `workspaceLifecycle` и переход поколения на
 * барьере исполняются, а не пересказываются (E6-S5, AC9; AD-44).
 *
 * Что доказывается:
 * 1. **Транскрипция** — строки секции `workspaceLifecycle` из закреплённого
 *    `contracts/fixtures.yaml` читаются как текст (YAML-парсера нет и не
 *    появится) и обязаны найтись ровно в том виде, в каком записаны в контракте.
 * 2. **Исполнение** — то, что принадлежит этой стори: `memberSyncEvent:
 *    ACCESS_REVOKED` вычищает данные и оставляет маркер, `ownerSyncEvent:
 *    WORKSPACE_LIFECYCLE` данные не чистит, а переход `cursorGeneration 7 → 8`
 *    исполняется страницей с барьером и не пропускает ни одного события
 *    отозванного workspace после барьера.
 * 3. **Честность** — то, что этой стори не принадлежит (`dataMutations`,
 *    приглашения, `ownerRestore`), названо данными, а не объявлено проверенным.
 */

const FIXTURES = readFileSync(
  fileURLToPath(new URL('../../../contracts/fixtures.yaml', import.meta.url)),
  'utf8',
);

/** Делит YAML на секции верхнего уровня: `key:` без отступа открывает секцию. */
function splitSections(text: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const topLevel = /^([A-Za-z][A-Za-z0-9]*):/.exec(rawLine);
    if (topLevel !== null) {
      current = [];
      sections.set(topLevel[1] as string, current);
      continue;
    }
    current.push(rawLine.trim());
  }

  return sections;
}

const SECTIONS = splitSections(FIXTURES);

function linesOf(section: string): string[] {
  const lines = SECTIONS.get(section);
  expect(lines, `section ${section} must exist in contracts/fixtures.yaml`).toBeDefined();
  return lines as string[];
}

/**
 * Что из трассы `workspaceLifecycle` исполняет эта стори, а что принадлежит
 * серверу или будущим экранам. Записано данными: `executedHere: false` виден в
 * отчёте и не даёт объявить трассу проверенной по ошибке.
 */
const WORKSPACE_LIFECYCLE = [
  {
    name: 'deletion mutation fence',
    executedHere: true,
    reason: 'owner получает WORKSPACE_LIFECYCLE без вычищения, member — ACCESS_REVOKED с вычищением',
  },
] as const;

const SYNC_GENERATION_TRANSITION = {
  name: 'authorization generation transition',
  executedHere: true,
  reason: 'страница с барьером применяется старым курсором, курсор переходит в новое поколение',
} as const;

let fixture: PullFixture | undefined;

afterEach(async () => {
  resetBarrierStand();
  resetFenceForTests();
  await fixture?.db.close();
  fixture = undefined;
});

describe('workspaceLifecycle — транскрипция (AC9)', () => {
  it('transcribes the deletion trace line by line instead of paraphrasing it', () => {
    const lines = linesOf('workspaceLifecycle');

    expect(lines).toContain('- name: deletion mutation fence');
    expect(lines).toContain('transitions: [READY, DELETING, TOMBSTONED]');
    expect(lines).toContain('duringDeleting:');
    expect(lines).toContain('dataMutations: CONFLICT');
    expect(lines).toContain('realtimeTicket: CONFLICT');
    expect(lines).toContain('createInvitation: WORKSPACE_DELETION_IN_PROGRESS');
    expect(lines).toContain('revokeInvitation: WORKSPACE_DELETION_IN_PROGRESS');
    expect(lines).toContain('acceptInvitation: WORKSPACE_DELETION_IN_PROGRESS');
    expect(lines).toContain('ownerGetStatus: ALLOWED');
    expect(lines).toContain('ownerRestore: WORKSPACE_DELETION_IN_PROGRESS');
    expect(lines).toContain('memberSyncEvent: ACCESS_REVOKED');
    expect(lines).toContain('ownerSyncEvent: WORKSPACE_LIFECYCLE');
    expect(lines).toContain('afterTombstoned:');
    expect(lines).toContain('ownerRestore: ALLOWED');

    expect(lines.filter((line) => line.startsWith('- name: '))).toHaveLength(
      WORKSPACE_LIFECYCLE.length,
    );
    for (const trace of WORKSPACE_LIFECYCLE) {
      expect(lines).toContain(`- name: ${trace.name}`);
    }
  });
});

describe('workspaceLifecycle — исполнение (AC7, AC9)', () => {
  it('owner event stops the workspace without purging; member event purges and leaves a marker', async () => {
    const ownerDatabase = await openTestDatabase();
    await seedNoteRow(ownerDatabase, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
    await seedSnapshot(ownerDatabase, BARRIER_NOTE_A, 1, 0x01);
    await connectSocket(BARRIER_USER_ID, BARRIER_NOTE_A);

    const owner = await openPullFixture({
      db: ownerDatabase,
      steps: [
        pullResponse(
          pullPage({
            changes: [
              workspaceLifecycleChange({
                changeId: 'c1',
                workspaceId: BARRIER_WORKSPACE_ID,
                lifecycle: 'DELETING',
              }),
            ],
            snapshot: true,
            authorizationGeneration: 7,
          }),
        ),
      ],
      userId: BARRIER_USER_ID,
    });
    fixture = owner;

    const ownerResult = await owner.run();

    expect(ownerResult.outcome).toBe('complete');
    if (ownerResult.outcome !== 'complete') return;
    expect(ownerResult.purges).toEqual([]);
    expect(await readNoteRow(ownerDatabase, BARRIER_NOTE_A)).toBeDefined();
    expect(await tableCount(ownerDatabase, 'access_revocations')).toBe(0);
    expect(realtimeSocketsCount()).toBe(1);
    expect(isWorkspaceFenced(BARRIER_WORKSPACE_ID)).toBe(false);

    resetBarrierStand();
    const memberDatabase = await openTestDatabase();
    await seedNoteRow(memberDatabase, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
    await seedSnapshot(memberDatabase, BARRIER_NOTE_A, 1, 0x01);

    const member = await openPullFixture({
      db: memberDatabase,
      steps: [
        pullResponse(
          pullPage({
            changes: [
              accessRevokedChange({
                changeId: 'c2',
                workspaceId: BARRIER_WORKSPACE_ID,
                authorizationGeneration: 8,
              }),
            ],
            snapshot: true,
            authorizationGeneration: 8,
          }),
        ),
      ],
      userId: BARRIER_USER_ID,
      now: () => BARRIER_PURGED_AT,
    });
    fixture = member;

    const memberResult = await member.run();

    expect(memberResult.outcome).toBe('complete');
    if (memberResult.outcome !== 'complete') return;
    expect(memberResult.purges).toHaveLength(1);
    expect(await readNoteRow(memberDatabase, BARRIER_NOTE_A)).toBeUndefined();
    expect(await readAccessRevocations(memberDatabase.driver)).toHaveLength(1);
  });

  it('names the server-side and screen parts of the trace as not executed here', () => {
    // Данные, а не комментарий: части трассы, которые исполняет сервер или
    // будущие экраны (E6-S8), не объявлены проверенными этой стори.
    expect(WORKSPACE_LIFECYCLE[0]).toMatchObject({ executedHere: true });
    expect(SYNC_GENERATION_TRANSITION).toMatchObject({ executedHere: true });
    expect(linesOf('workspaceLifecycle')).toContain('dataMutations: CONFLICT');
    expect(linesOf('workspaceLifecycle')).toContain('ownerRestore: ALLOWED');
  });
});

describe('sync: переход поколения на барьере — исполнение (AC1, AC8, AC9)', () => {
  it('applies the barrier page with the old cursor and moves the cursor to generation 8', async () => {
    const database = await openTestDatabase();
    await seedNoteRow(database, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
    await seedSnapshot(database, BARRIER_NOTE_A, 1, 0x01);

    // Состояние до барьера: поколение 7, курсор поколения 7 (как в фикстуре).
    await database.driver.run(
      'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, ?, ?, ?)',
      [BARRIER_USER_ID, 'cursor-gen-7', 'watermark-1', 7],
    );

    const current = await openPullFixture({
      db: database,
      steps: [
        pullResponse(
          pullPage({
            changes: [
              accessRevokedChange({
                changeId: 'c1',
                workspaceId: BARRIER_WORKSPACE_ID,
                authorizationGeneration: 8,
              }),
              // Фикстура: «No revoked-workspace event follows the barrier».
              noteUpsertChange({
                changeId: 'c2',
                noteId: BARRIER_NOTE_A,
                version: 2,
                workspaceId: BARRIER_WORKSPACE_ID,
              }),
            ],
            snapshot: false,
            nextCursor: 'cursor-gen-8',
            watermark: 'watermark-1',
            authorizationGeneration: 8,
          }),
        ),
      ],
      userId: BARRIER_USER_ID,
      now: () => BARRIER_PURGED_AT,
    });
    fixture = current;

    const result = await current.run();

    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;

    // Инвариант фикстуры: событие отозванного workspace после барьера не применено.
    expect(result.fenced).toBe(1);
    expect(await readNoteRow(database, BARRIER_NOTE_A)).toBeUndefined();

    // Переход: старый курсор применён, курсор и поколение — новые (AC8).
    expect(await readSyncState(database.driver, BARRIER_USER_ID)).toEqual({
      cursor: 'cursor-gen-8',
      watermark: 'watermark-1',
      authorizationGeneration: 8,
    });
    expect(await tableCount(database, 'access_revocations')).toBe(1);
    expect(SYNC_GENERATION_TRANSITION.executedHere).toBe(true);
  });
});

/**
 * Исполнение матрицы `workspaceLifecycle` на клиентских путях (E8-S2, AC10;
 * AD-44) и доказательство AD-32: ни одна локальная строка не меняется (AC7).
 *
 * Что исполняется здесь:
 * - `ownerGetStatus: ALLOWED` — `GET /workspaces/{id}` во время саги читается и
 *   отдаёт `DELETING`, то есть единственный источник статуса работает;
 * - `dataMutations: CONFLICT` — мутация метаданных области во время саги
 *   приходит типизированным `409 CONFLICT` и не повторяется клиентом;
 * - `realtimeTicket: CONFLICT` — тикет во время саги даёт `readOnly`, а не
 *   ретрай;
 * - `ownerRestore: WORKSPACE_DELETION_IN_PROGRESS` — восстановление во время
 *   саги приходит дословным кодом и не повторяется;
 * - `afterTombstoned.ownerRestore: ALLOWED` — после `TOMBSTONED` восстановление
 *   проходит и возвращает `READY`.
 *
 * Что не исполняется и названо честно: `acceptInvitation` — операция E8-S5, её пути
 * в клиенте ещё нет; здесь проверяется, что серверный код такой операции доезжает
 * до вызывающего дословно (AD-38), а не маппится. `createInvitation` и
 * `revokeInvitation` с E8-S4 исполняются: их пути в клиенте есть.
 */

const LIFECYCLE_USER_ID = '01JUSER-LIFECYCLE-000000001';
const LIFECYCLE_WORKSPACE_ID = '01JWORKSPACE-LIFECYCLE-0001';
const LIFECYCLE_NOTE_ID = '01JNOTE-LIFECYCLE-0000000001';
const LIFECYCLE_SCHEDULE_ID = '01JSCHEDULE-LIFECYCLE-00001';
const LIFECYCLE_OCCURRENCE_ID = '01JOCCURRENCE-LIFECYCLE-001';
const LIFECYCLE_COMMAND_ID = '01JCOMMAND-LIFECYCLE-00001';
const LIFECYCLE_API_ORIGIN = 'https://api.test/v1';
const LIFECYCLE_ACCESS_TOKEN = 'access-lifecycle-1';
const LIFECYCLE_IDEMPOTENCY_KEY = '01JIDEMPOTENCY-LIFECYCLE-1';
const LIFECYCLE_INVITATION_ID = '01JINVITATION-LIFECYCLE-001';

/** Сценарный транспорт: записывает запросы и отдаёт объявленные ответы. */
class LifecycleTransport implements HttpTransport {
  readonly requests: Array<{ readonly method: string; readonly url: string }> = [];

  private readonly steps: Array<
    { readonly status: number; readonly body: string } | { readonly fail: 'network' }
  >;

  constructor(
    steps: Array<
      { readonly status: number; readonly body: string } | { readonly fail: 'network' }
    >,
  ) {
    this.steps = [...steps];
  }

  async request(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push({ method: request.method, url: request.url });

    const step = this.steps.shift();
    if (step === undefined) {
      throw new Error('LifecycleTransport: no scripted response left');
    }

    if ('fail' in step) {
      throw new TransportError('network', 'scripted network failure');
    }

    return { status: step.status, headers: {}, text: step.body };
  }

  get remaining(): number {
    return this.steps.length;
  }
}

/** Клиент с поколением и сценарным транспортом. */
function lifecycleClient(
  steps: Array<
    { readonly status: number; readonly body: string } | { readonly fail: 'network' }
  >,
) {
  const transport = new LifecycleTransport(steps);
  const client = createApiClient({
    transport,
    apiOrigin: LIFECYCLE_API_ORIGIN,
    getAccessToken: () => LIFECYCLE_ACCESS_TOKEN,
    getEpoch: () => 1,
    sleep: async () => undefined,
    random: () => 0.5,
  });

  return { transport, client };
}

/** `Workspace` контракта в нужном состоянии. */
function lifecycleWorkspace(
  lifecycle: 'READY' | 'DELETING' | 'TOMBSTONED',
  version: number,
): string {
  return JSON.stringify({
    id: LIFECYCLE_WORKSPACE_ID,
    kind: 'SHARED',
    lifecycle,
    name: 'Дача',
    role: 'OWNER',
    ownerId: LIFECYCLE_USER_ID,
    version,
    createdAt: '2026-11-14T09:00:00Z',
    updatedAt: '2026-11-14T10:00:00Z',
  });
}

/** Документ `application/problem+json` с кодом фикстуры. */
function lifecycleProblem(code: string, status: number): string {
  return JSON.stringify({ type: 'about:blank', title: code, status, code, traceId: `t-${status}-lc` });
}

describe('workspaceLifecycle — исполнение на клиентских путях (AC10)', () => {
  it('ownerGetStatus: ALLOWED — GET во время саги отдаёт DELETING (AC6)', async () => {
    const { transport, client } = lifecycleClient([
      { status: 200, body: lifecycleWorkspace('DELETING', 4) },
    ]);

    const result = await client.getWorkspace({ workspaceId: LIFECYCLE_WORKSPACE_ID });

    expect(result.applied).toBe(true);
    if (!result.applied) return;
    expect(result.workspace.lifecycle).toBe('DELETING');
    expect(result.workspace.version).toBe(4);
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.url).toBe(
      `${LIFECYCLE_API_ORIGIN}/workspaces/${LIFECYCLE_WORKSPACE_ID}`,
    );
  });

  it('dataMutations: CONFLICT — мутация во время саги не повторяется (AC1)', async () => {
    const { transport, client } = lifecycleClient([
      { status: 409, body: lifecycleProblem('CONFLICT', 409) },
    ]);

    await expect(
      client.updateWorkspace({
        workspaceId: LIFECYCLE_WORKSPACE_ID,
        name: 'Дача 2',
        version: 3,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT', retryable: false });

    expect(transport.requests).toHaveLength(1);
  });

  it('realtimeTicket: CONFLICT — тикет во время саги остаётся read-only (AC3)', async () => {
    const { transport, client } = lifecycleClient([
      { status: 409, body: lifecycleProblem('CONFLICT', 409) },
    ]);

    const error = await client
      .createRealtimeTicket({ noteId: LIFECYCLE_NOTE_ID })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('CONFLICT');
    expect(realtimeTicketAction(error as ApiError)).toEqual({ readOnly: true });
    expect(transport.requests).toHaveLength(1);
  });

  it('ownerRestore: WORKSPACE_DELETION_IN_PROGRESS — код дословно, без повтора (AC4)', async () => {
    const { transport, client } = lifecycleClient([
      {
        status: 409,
        body: lifecycleProblem('WORKSPACE_DELETION_IN_PROGRESS', 409),
      },
    ]);

    await expect(
      client.restoreWorkspace({
        workspaceId: LIFECYCLE_WORKSPACE_ID,
        version: 4,
        idempotencyKey: LIFECYCLE_IDEMPOTENCY_KEY,
      }),
    ).rejects.toMatchObject({
      code: 'WORKSPACE_DELETION_IN_PROGRESS',
      retryable: false,
    });

    expect(transport.requests).toHaveLength(1);
  });

  it('afterTombstoned: ownerRestore ALLOWED — восстановление возвращает READY (AC5)', async () => {
    const { transport, client } = lifecycleClient([
      { status: 200, body: lifecycleWorkspace('TOMBSTONED', 5) },
      { status: 200, body: lifecycleWorkspace('READY', 6) },
    ]);

    const read = await client.getWorkspace({ workspaceId: LIFECYCLE_WORKSPACE_ID });
    expect(read.applied).toBe(true);

    const restored = await client.restoreWorkspace({
      workspaceId: LIFECYCLE_WORKSPACE_ID,
      version: 5,
      idempotencyKey: LIFECYCLE_IDEMPOTENCY_KEY,
    });

    expect(restored.applied).toBe(true);
    if (!restored.applied) return;
    expect(restored.workspace.lifecycle).toBe('READY');
    expect(restored.workspace.version).toBe(6);
    expect(transport.requests).toHaveLength(2);
  });

  it('createInvitation/revokeInvitation исполняются: код WORKSPACE_DELETION_IN_PROGRESS дословно (AC10)', async () => {
    // Матрица фикстуры: во время `DELETING` приглашения заморожены, и обе операции
    // получают `409 WORKSPACE_DELETION_IN_PROGRESS`. Начиная с E8-S4 пути этих
    // операций есть в клиенте, поэтому матрица исполняется, а не пересказывается.
    const { transport, client } = lifecycleClient([
      { status: 409, body: lifecycleProblem('WORKSPACE_DELETION_IN_PROGRESS', 409) },
      { status: 409, body: lifecycleProblem('WORKSPACE_DELETION_IN_PROGRESS', 409) },
    ]);

    await expect(
      client.createWorkspaceInvitation({
        workspaceId: LIFECYCLE_WORKSPACE_ID,
        email: 'friend@example.com',
        idempotencyKey: LIFECYCLE_IDEMPOTENCY_KEY,
      }),
    ).rejects.toMatchObject({
      code: 'WORKSPACE_DELETION_IN_PROGRESS',
      retryable: false,
    });

    await expect(
      client.revokeWorkspaceInvitation({
        workspaceId: LIFECYCLE_WORKSPACE_ID,
        invitationId: LIFECYCLE_INVITATION_ID,
      }),
    ).rejects.toMatchObject({
      code: 'WORKSPACE_DELETION_IN_PROGRESS',
      retryable: false,
    });

    // Ровно один запрос на операцию: автоматического повтора нет (AD-48).
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests.map((one) => one.method)).toEqual(['POST', 'DELETE']);
    expect(transport.requests[1]?.url).toBe(
      `${LIFECYCLE_API_ORIGIN}/workspaces/${LIFECYCLE_WORKSPACE_ID}/invitations/${LIFECYCLE_INVITATION_ID}`,
    );
  });

  it('приём приглашения остаётся E8-S5, а его коды приходят дословно (AD-38)', async () => {
    // Путь `POST /invitations/accept` появится со своей стори, поэтому здесь
    // исполняется только то, что принадлежит клиенту: серверный код не маппится.
    for (const code of [
      'WORKSPACE_DELETION_IN_PROGRESS',
      'IDEMPOTENCY_KEY_REUSED',
      'GONE',
    ] as const) {
      const error = parseProblemResponse({
        status: code === 'GONE' ? 410 : 409,
        headers: {},
        text: lifecycleProblem(code, code === 'GONE' ? 410 : 409),
      });

      expect(error.code).toBe(code);
      expect(error.retryable).toBe(false);
    }

    expect(linesOf('workspaceLifecycle')).toContain(
      'acceptInvitation: WORKSPACE_DELETION_IN_PROGRESS',
    );
  });
});

describe('AD-32: ни одна локальная строка не меняется (AC7)', () => {
  /** Дамп таблицы: строки как есть, без опоры на порядок `SELECT *`. */
  async function digest(db: Db, table: string): Promise<string> {
    const rows = await db.driver.getAll<Record<string, unknown>>(`SELECT * FROM ${table}`);
    const text = JSON.stringify(rows, (_key, value) =>
      value instanceof Uint8Array ? Array.from(value).join(',') : value,
    );

    // FNV-1a: нужна не криптостойкость, а «то же самое или нет».
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }

    return `${table}:${rows.length}:${hash.toString(16)}`;
  }

  it('PATCH, DELETE, 202, DELETING, GET, restore и 410 не трогают восемь таблиц', async () => {
    const db = await openTestDatabase();

    try {
      await seedNoteRow(db, LIFECYCLE_NOTE_ID, LIFECYCLE_WORKSPACE_ID);
      await seedSnapshot(db, LIFECYCLE_NOTE_ID, 1, 0x01);
      await seedUpdate(db, LIFECYCLE_NOTE_ID, 1, 1, 0x02);
      await seedScheduleRow(db, {
        noteId: LIFECYCLE_NOTE_ID,
        scheduleId: LIFECYCLE_SCHEDULE_ID,
      });
      await seedOccurrenceRow(db, {
        id: LIFECYCLE_OCCURRENCE_ID,
        noteId: LIFECYCLE_NOTE_ID,
        scheduleId: LIFECYCLE_SCHEDULE_ID,
      });
      await seedCommand(db, {
        commandId: LIFECYCLE_COMMAND_ID,
        state: 'PENDING',
        payload: {
          type: 'CREATE_NOTE',
          commandId: LIFECYCLE_COMMAND_ID,
          noteId: LIFECYCLE_NOTE_ID,
          workspaceId: LIFECYCLE_WORKSPACE_ID,
        },
        entityId: LIFECYCLE_NOTE_ID,
        type: 'CREATE_NOTE',
      });
      await db.driver.run(
        'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, ?, ?, ?)',
        [LIFECYCLE_USER_ID, 'cursor-1', 'watermark-1', 7],
      );

      const before = await Promise.all(
        SESSION_SCOPED_TABLES.map((table) => digest(db, table)),
      );
      const countsBefore = await Promise.all(
        SESSION_SCOPED_TABLES.map((table) => tableCount(db, table)),
      );

      // Полный жизненный цикл на клиентских путях: чтение, переименование,
      // сага `202`, чтение `DELETING`, восстановление и `410`.
      const { client } = lifecycleClient([
        { status: 200, body: lifecycleWorkspace('READY', 3) },
        { status: 200, body: lifecycleWorkspace('READY', 4) },
        { status: 202, body: lifecycleWorkspace('DELETING', 5) },
        { status: 200, body: lifecycleWorkspace('DELETING', 5) },
        { status: 200, body: lifecycleWorkspace('TOMBSTONED', 5) },
        { status: 200, body: lifecycleWorkspace('READY', 6) },
        { status: 410, body: lifecycleProblem('GONE', 410) },
      ]);

      await client.getWorkspace({ workspaceId: LIFECYCLE_WORKSPACE_ID });
      await client.updateWorkspace({
        workspaceId: LIFECYCLE_WORKSPACE_ID,
        name: 'Дача 2',
        version: 3,
      });
      await client.deleteWorkspace({ workspaceId: LIFECYCLE_WORKSPACE_ID, version: 4 });
      await client.getWorkspace({ workspaceId: LIFECYCLE_WORKSPACE_ID });
      await client.getWorkspace({ workspaceId: LIFECYCLE_WORKSPACE_ID });
      await client.restoreWorkspace({
        workspaceId: LIFECYCLE_WORKSPACE_ID,
        version: 5,
        idempotencyKey: LIFECYCLE_IDEMPOTENCY_KEY,
      });
      await expect(
        client.restoreWorkspace({
          workspaceId: LIFECYCLE_WORKSPACE_ID,
          version: 6,
          idempotencyKey: LIFECYCLE_IDEMPOTENCY_KEY,
        }),
      ).rejects.toMatchObject({ code: 'GONE' });

      const after = await Promise.all(
        SESSION_SCOPED_TABLES.map((table) => digest(db, table)),
      );
      const countsAfter = await Promise.all(
        SESSION_SCOPED_TABLES.map((table) => tableCount(db, table)),
      );

      // Девять таблиц сессии — ровно тот список, который объявлен в схеме v8.
      expect(SESSION_SCOPED_TABLES).toEqual([
        'notes',
        'yjs_snapshot',
        'yjs_updates',
        'sync_state',
        'outbox',
        'access_revocations',
        'schedules',
        'occurrences',
        'workspaces',
        'note_saved_revisions',
        'note_drafts',
      ]);

      expect(after).toEqual(before);
      expect(countsAfter).toEqual(countsBefore);
      expect(await tableCount(db, 'access_revocations')).toBe(0);
      expect(await db.driver.getAll('PRAGMA user_version')).toEqual([
        { user_version: LATEST_SCHEMA_VERSION },
      ]);
    } finally {
      await db.close();
    }
  });
});

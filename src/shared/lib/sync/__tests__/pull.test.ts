import { afterEach, describe, expect, it } from 'vitest';

import { ApiError, SYNC_PULL_PAGE_LIMIT, type SyncPullPage } from '@/shared/api';
import { resetFenceForTests } from '@/shared/lib/content';
import { resetRealtimeForTests } from '@/shared/lib/realtime';

import { PullError, createPullRunner } from '../pull';
import {
  CHANGED_AT,
  SCHEDULE_ID,
  TEST_OTHER_USER_ID,
  TEST_PULL_ORIGIN,
  TEST_USER_ID,
  TEST_WORKSPACE_ID,
  accessRevokedChange,
  noteUpsertChange,
  occurrenceUpsertChange,
  openPullFixture,
  problemStep,
  pullPage,
  pullResponse,
  readNoteRow,
  readNoteRows,
  readSyncStateRows,
  recordingDriver,
  scheduleUpsertChange,
  tableCount,
  tombstoneChange,
  workspaceLifecycleChange,
  type PullFixture,
} from './pullSupport';

/**
 * Прогон pull: страницы, курсор, watermark и одна транзакция (E6-S4, AC1–AC3,
 * AC5–AC8).
 *
 * Что доказывается:
 * 1. **Запрос.** Без курсора — `cursor` в URL нет вовсе; `limit` — константа
 *    `SYNC_PULL_PAGE_LIMIT = 200`; saved-курсор уходит как одно значение.
 * 2. **Цикл.** Страницы запрашиваются до `hasMore:false`, следующая — с
 *    `nextCursor` предыдущей, а последний курсор остаётся сохранённым.
 * 3. **Атомарность.** Изменения пишутся раньше курсора в одной транзакции;
 *    инъекция ошибки на записи курсора не оставляет ни строк, ни курсора.
 * 4. **Идемпотентность.** Повторная страница и дубли `changeId` не дают второго
 *    эффекта: проекция и `sync_state` побайтово те же.
 * 5. **Остановки.** Неизвестный вид не применяет страницу и не двигает курсор;
 *    мёртвое поколение сессии не применяется; `ACCESS_REVOKED` больше не
 *    остановка — барьер исполняется и возвращается счётчиками (E6-S5, AC1).
 * 6. **400.** При отправленном курсоре — сброс `cursor`/`watermark` одной
 *    транзакцией и типизированный `InitialSyncRequired`; без курсора — отказ
 *    запроса, а не бесконечный цикл.
 */

let fixture: PullFixture | undefined;

afterEach(async () => {
  // Барьер оставляет fence и в памяти процесса: без сброса следующий тест
  // увидел бы отозванный workspace там, где его никто не отзывал.
  resetFenceForTests();
  resetRealtimeForTests();
  await fixture?.db.close();
  fixture = undefined;
});

const NOTE_ID = '01JNOTE00000000000000000001';

/** Один `NOTE_UPSERT` на страницу: минимальная страница, двигающая курсор. */
function notePage(overrides: {
  readonly changeId?: string;
  readonly noteId?: string;
  readonly version?: number;
  readonly nextCursor?: string;
  readonly hasMore?: boolean;
  readonly snapshot?: boolean;
  readonly watermark?: string;
  readonly authorizationGeneration?: number;
} = {}): SyncPullPage {
  return pullPage({
    changes: [
      noteUpsertChange({
        changeId: overrides.changeId ?? 'change-1',
        noteId: overrides.noteId ?? NOTE_ID,
        version: overrides.version ?? 1,
      }),
    ],
    nextCursor: overrides.nextCursor,
    hasMore: overrides.hasMore,
    snapshot: overrides.snapshot,
    watermark: overrides.watermark,
    authorizationGeneration: overrides.authorizationGeneration,
  });
}

describe('запрос и цикл (E6-S4, AC1, AC3)', () => {
  it('omits cursor entirely on initial sync and asks for the contract page size', async () => {
    fixture = await openPullFixture({ steps: [pullResponse(notePage({ snapshot: true }))] });

    const result = await fixture.run();

    expect(result.outcome).toBe('complete');
    expect(fixture.transport.requests).toHaveLength(1);

    const url = fixture.transport.requests[0]?.url ?? '';
    expect(url).toBe(`${TEST_PULL_ORIGIN}/sync/pull?limit=${SYNC_PULL_PAGE_LIMIT}`);
    expect(url).not.toContain('cursor=');
    expect(fixture.transport.requests[0]?.headers['Authorization']).toBe('Bearer access-pull-1');

    expect(await fixture.state()).toEqual({
      cursor: 'cursor-1',
      watermark: 'watermark-1',
      authorizationGeneration: 1,
    });
    expect((await readNoteRow(fixture.db, NOTE_ID))?.version).toBe(1);
  });

  it('follows hasMore with the returned cursor and keeps the last cursor saved', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          notePage({ snapshot: true, hasMore: true, nextCursor: 'cursor-1' }),
        ),
        pullResponse(
          notePage({
            changeId: 'change-2',
            noteId: '01JNOTE2',
            nextCursor: 'cursor-2',
            snapshot: true,
          }),
        ),
      ],
    });

    const result = await fixture.run();

    expect(result.outcome).toBe('complete');
    expect(fixture.transport.requests).toHaveLength(2);
    expect(fixture.transport.requests[1]?.url).toBe(
      `${TEST_PULL_ORIGIN}/sync/pull?limit=${SYNC_PULL_PAGE_LIMIT}&cursor=cursor-1`,
    );

    if (result.outcome !== 'complete') return;
    expect(result.pages).toBe(2);
    expect(result.changes).toBe(2);
    expect(result.applied).toBe(2);
    expect(result.snapshotCompleted).toBe(true);

    // `hasMore: false` не удаляет курсор: следующий pull идёт с него (AC3).
    expect(await fixture.state()).toEqual({
      cursor: 'cursor-2',
      watermark: 'watermark-1',
      authorizationGeneration: 1,
    });
    expect(await readNoteRows(fixture.db)).toHaveLength(2);
  });

  it('encodes a cursor as one value and never sends it anywhere but the query', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(notePage({ snapshot: true, hasMore: true, nextCursor: 'a&b+c=d' })),
        pullResponse(notePage({ changeId: 'change-2', nextCursor: 'cursor-2' })),
      ],
      db: undefined,
    });

    await fixture.run();

    const second = fixture.transport.requests[1]?.url ?? '';
    expect(second).toContain(`cursor=${encodeURIComponent('a&b+c=d')}`);
    expect(second).not.toContain('access-pull-1');
  });

  it('reports a page that violates the contract as a typed INVALID_SYNC_PAGE', async () => {
    fixture = await openPullFixture({
      steps: [
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            changes: [],
            nextCursor: 'cursor-1',
            hasMore: false,
            snapshot: true,
            authorizationGeneration: 1,
          }),
        },
      ],
    });

    const rejection = await fixture.run().catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(PullError);
    expect(rejection).toMatchObject({ code: 'INVALID_SYNC_PAGE' });
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(await readSyncStateRows(fixture.db)).toHaveLength(0);
  });

  it('applies a page without changes and still moves the cursor', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({ changes: [], snapshot: true, hasMore: true, nextCursor: 'cursor-1' }),
        ),
        pullResponse(pullPage({ changes: [], snapshot: true, nextCursor: 'cursor-2' })),
      ],
    });

    const result = await fixture.run();

    if (result.outcome !== 'complete') return;
    expect(result.changes).toBe(0);
    expect(result.pages).toBe(2);
    expect((await fixture.state()).cursor).toBe('cursor-2');
  });

  it('stops with a typed error when the feed never says hasMore:false', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(notePage({ snapshot: true, hasMore: true })),
        pullResponse(notePage({ snapshot: true, hasMore: true })),
        pullResponse(notePage({ snapshot: true, hasMore: true })),
      ],
    });

    const rejection = await fixture.run({ maxPages: 3 }).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(PullError);
    expect(rejection).toMatchObject({ code: 'PULL_PAGE_LIMIT' });
    expect(fixture.transport.requests).toHaveLength(3);
  });

  it('refuses to pull without a principal of the current session', async () => {
    fixture = await openPullFixture({ userId: null, steps: [] });

    await expect(fixture.run()).rejects.toMatchObject({
      code: 'SYNC_STATE_USER_MISSING',
    });
    expect(fixture.transport.requests).toHaveLength(0);
  });
});

describe('одна транзакция (E6-S4, AC3)', () => {
  it('writes changes before the cursor inside one transaction', async () => {
    fixture = await openPullFixture({ steps: [pullResponse(notePage({ snapshot: true }))] });
    const recording = recordingDriver(fixture.db.driver);

    await fixture.run({ driver: recording.driver });

    const notesWrite = recording.statements.findIndex((sql) => sql.includes('INSERT INTO notes'));
    const stateWrite = recording.statements.findIndex((sql) =>
      sql.includes('INSERT INTO sync_state'),
    );

    expect(notesWrite).toBeGreaterThanOrEqual(0);
    expect(stateWrite).toBeGreaterThan(notesWrite);
    // Транзакция ровно одна: страница целиком (AC3, AD-25).
    expect(recording.transactions).toBe(1);
  });

  it('rolls the whole page back when the cursor write fails', async () => {
    fixture = await openPullFixture({ steps: [pullResponse(notePage({ snapshot: true }))] });
    const recording = recordingDriver(fixture.db.driver, {
      failOn: (sql) => sql.includes('sync_state'),
    });

    await expect(fixture.run({ driver: recording.driver })).rejects.toThrow('Injected failure');

    // Ни строк проекции, ни курсора: частично применённой страницы нет.
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(await readSyncStateRows(fixture.db)).toHaveLength(0);
  });

  it('rolls the whole page back when a change write fails', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [
              noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
              noteUpsertChange({ changeId: 'change-2', noteId: '01JNOTE2', version: 1 }),
            ],
            snapshot: true,
          }),
        ),
      ],
    });

    let writes = 0;
    const recording = recordingDriver(fixture.db.driver, {
      failOn: (sql) => {
        if (!sql.includes('INSERT INTO notes')) return false;
        writes += 1;
        return writes === 2;
      },
    });

    await expect(fixture.run({ driver: recording.driver })).rejects.toThrow('Injected failure');

    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(await readSyncStateRows(fixture.db)).toHaveLength(0);
  });
});

describe('идемпотентность (E6-S4, AC5)', () => {
  it('applies a repeated page without a second effect: projection and state stay identical', async () => {
    fixture = await openPullFixture({
      steps: [pullResponse(notePage({ snapshot: true })), pullResponse(notePage())],
    });

    await fixture.run();
    const notes = await readNoteRows(fixture.db);
    const state = await readSyncStateRows(fixture.db);

    const second = await fixture.run();

    expect(second.outcome).toBe('complete');
    expect(await readNoteRows(fixture.db)).toEqual(notes);
    expect(await readSyncStateRows(fixture.db)).toEqual(state);
  });

  it('ignores duplicate changeId inside one page', async () => {
    const page = pullPage({
      changes: [
        noteUpsertChange({ changeId: 'same', noteId: NOTE_ID, version: 1 }),
        noteUpsertChange({ changeId: 'same', noteId: NOTE_ID, version: 9 }),
      ],
      snapshot: true,
    });

    fixture = await openPullFixture({ steps: [pullResponse(page)] });

    const result = await fixture.run();

    if (result.outcome !== 'complete') return;
    expect(result.duplicates).toBe(1);
    expect(result.applied).toBe(1);
    expect((await readNoteRow(fixture.db, NOTE_ID))?.version).toBe(1);
  });

  it('applies a tombstone after an upsert of the same note in one run', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [
              noteUpsertChange({ changeId: 'c1', noteId: NOTE_ID, version: 1 }),
              tombstoneChange({ changeId: 'c2', noteId: NOTE_ID }),
            ],
            snapshot: true,
          }),
        ),
      ],
    });

    const result = await fixture.run();

    if (result.outcome !== 'complete') return;
    expect(result.applied).toBe(2);
    expect((await readNoteRow(fixture.db, NOTE_ID))?.lifecycle).toBe('TOMBSTONED');
  });
});

describe('generation (E6-S4, AC7)', () => {
  it('applies a page with a higher generation and keeps cursor and generation together', async () => {
    const second = await openPullFixture({
      steps: [
        pullResponse(notePage({ snapshot: true, authorizationGeneration: 1 })),
        pullResponse(
          notePage({
            changeId: 'change-2',
            version: 2,
            nextCursor: 'cursor-2',
            authorizationGeneration: 2,
          }),
        ),
      ],
    });
    fixture = second;

    await fixture.run();
    const result = await fixture.run();

    expect(result.outcome).toBe('complete');
    expect(await fixture.state()).toEqual({
      cursor: 'cursor-2',
      watermark: 'watermark-1',
      authorizationGeneration: 2,
    });
    // Следующий запрос — уже новым курсором, а не старым с новой generation.
    expect(fixture.transport.requests[1]?.url).toContain('cursor=cursor-1');
  });

  it('refuses a page with a lower generation without touching cursor or data', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(notePage({ snapshot: true, authorizationGeneration: 3 })),
        pullResponse(
          notePage({
            changeId: 'change-2',
            version: 2,
            nextCursor: 'cursor-2',
            authorizationGeneration: 2,
          }),
        ),
      ],
    });

    await fixture.run();
    const before = await readNoteRows(fixture.db);

    const result = await fixture.run();

    expect(result.outcome).toBe('stale-generation');
    if (result.outcome !== 'stale-generation') return;
    expect(result.localGeneration).toBe(3);
    expect(result.pageGeneration).toBe(2);

    expect(await readNoteRows(fixture.db)).toEqual(before);
    expect(await fixture.state()).toEqual({
      cursor: 'cursor-1',
      watermark: 'watermark-1',
      authorizationGeneration: 3,
    });
  });
});

describe('400 и InitialSyncRequired (E6-S4, AC8)', () => {
  it('resets cursor and watermark in one transaction and keeps the generation', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(notePage({ snapshot: true, authorizationGeneration: 4 })),
        problemStep(400, 'INITIAL_SYNC_REQUIRED'),
        pullResponse(
          notePage({
            changeId: 'change-2',
            version: 2,
            snapshot: true,
            authorizationGeneration: 4,
          }),
        ),
      ],
    });

    await fixture.run();

    const rejected = await fixture.run();

    expect(rejected.outcome).toBe('initial-sync-required');
    expect(await fixture.state()).toEqual({
      cursor: null,
      watermark: null,
      authorizationGeneration: 4,
    });

    // Следующий проход — initial snapshot без курсора (AC8).
    const next = await fixture.run();

    expect(next.outcome).toBe('complete');
    expect(fixture.transport.requests[2]?.url).not.toContain('cursor=');
  });

  it('does not retry the same request with the rejected cursor', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(notePage({ snapshot: true })),
        problemStep(400, 'INITIAL_SYNC_REQUIRED'),
      ],
    });

    await fixture.run();
    await fixture.run();

    // Ровно два запроса: повтор — новый проход, а не тот же запрос (AC8).
    expect(fixture.transport.requests).toHaveLength(2);
    expect(fixture.transport.requests[1]?.url).toContain('cursor=cursor-1');
  });

  it('treats a 400 on a cursorless request as a terminal failure, not a loop', async () => {
    fixture = await openPullFixture({ steps: [problemStep(400, 'INVALID_REQUEST')] });

    await expect(fixture.run()).rejects.toBeInstanceOf(ApiError);
    expect(await readSyncStateRows(fixture.db)).toHaveLength(0);
    expect(fixture.transport.requests).toHaveLength(1);
  });
});

describe('типизированные остановки (E6-S4, AC6)', () => {
  it('executes ACCESS_REVOKED: the page applies, the workspace is purged, the cursor moves (E6-S5)', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [
              noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
              accessRevokedChange({ changeId: 'change-2' }),
            ],
            snapshot: true,
            authorizationGeneration: 2,
          }),
        ),
      ],
      now: () => 1_760_000_000_000,
    });

    const result = await fixture.run();

    // Барьер больше не остановка страницы: он исполняется целиком (E6-S5, AC1).
    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;

    expect(result.purges).toHaveLength(1);
    expect(result.purges[0]).toMatchObject({
      workspaceId: TEST_WORKSPACE_ID,
      authorizationGeneration: 2,
    });

    // Изменения отозванного workspace не применены, данных нет, курсор записан.
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(await readSyncStateRows(fixture.db)).toMatchObject([
      { cursor: 'cursor-1', authorization_generation: 2 },
    ]);
  });

  it('stops on an unknown kind without applying the page or moving the cursor', async () => {
    const unknown = {
      ...noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
      kind: 'FUTURE_KIND',
    };

    fixture = await openPullFixture({
      steps: [pullResponse(pullPage({ changes: [unknown as never], snapshot: true }))],
    });

    const result = await fixture.run();

    expect(result.outcome).toBe('unsupported');
    if (result.outcome !== 'unsupported') return;
    expect(result.changeKind).toBe('FUTURE_KIND');

    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(await readSyncStateRows(fixture.db)).toHaveLength(0);
  });

  it('skips a workspace stopped by a lifecycle change and keeps its data', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [
              workspaceLifecycleChange({ changeId: 'c1', lifecycle: 'DELETING' }),
              noteUpsertChange({ changeId: 'c2', noteId: NOTE_ID, version: 1 }),
            ],
            snapshot: true,
          }),
        ),
      ],
    });

    const result = await fixture.run();

    if (result.outcome !== 'complete') return;
    expect(result.classified).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.stoppedWorkspaces).toEqual([TEST_WORKSPACE_ID]);
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
  });

  it('discards a page whose session epoch changed mid-run', async () => {
    const page = notePage({ snapshot: true });
    let epoch = 1;

    fixture = await openPullFixture({
      steps: [],
      getEpoch: () => epoch,
    });

    const result = await fixture.run({
      client: {
        pullSyncChanges: async () => {
          epoch = 2;
          return page;
        },
      },
      getEpoch: () => epoch,
    });

    expect(result.outcome).toBe('discarded');
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(await readSyncStateRows(fixture.db)).toHaveLength(0);
  });

  it('discards a page when the session principal changed mid-run', async () => {
    let principal: string | null = TEST_USER_ID;

    fixture = await openPullFixture({ steps: [], userId: TEST_USER_ID });

    const result = await fixture.run({
      getUserId: () => principal,
      client: {
        pullSyncChanges: async () => {
          principal = TEST_OTHER_USER_ID;
          return notePage({ snapshot: true });
        },
      },
    });

    // Смена личности — тоже мёртвое поколение: курсор прежнего пользователя не
    // должен уехать вперёд данных нового (AD-36, AD-37).
    expect(result.outcome).toBe('discarded');
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(await readSyncStateRows(fixture.db)).toHaveLength(0);
  });
});

describe('наблюдаемость (E6-S4, AC9)', () => {
  it('logs counts, kinds and flags without content, cursor or watermark', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [noteUpsertChange({ changeId: 'c1', noteId: NOTE_ID, version: 1 })],
            snapshot: true,
          }),
        ),
      ],
    });

    await fixture.run();

    expect(fixture.events).toHaveLength(1);
    const event = fixture.events[0];

    expect(event).toMatchObject({
      page: 1,
      changes: 1,
      applied: 1,
      hasMore: false,
      snapshot: true,
      authorizationGeneration: 1,
      countsByKind: { NOTE_UPSERT: 1 },
    });

    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain('raw_json');
    expect(serialized).not.toContain('cursor-1');
    expect(serialized).not.toContain('watermark-1');
    expect(Object.keys(event ?? {})).not.toContain('raw');
  });

  it('counts consumed schedules and occurrences by kind (E7-S2)', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [
              noteUpsertChange({ changeId: 'c1', noteId: NOTE_ID, version: 1 }),
              scheduleUpsertChange({ changeId: 'c2', noteId: NOTE_ID }),
              occurrenceUpsertChange({ changeId: 'c3', localDate: '2026-11-14' }),
              occurrenceUpsertChange({ changeId: 'c4', localDate: '2026-11-15' }),
            ],
            snapshot: true,
          }),
        ),
      ],
    });

    const result = await fixture.run();
    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;

    expect(result).toMatchObject({ applied: 4, classified: 0, ignored: 0 });
    expect(result.countsByKind).toEqual({
      NOTE_UPSERT: 1,
      SCHEDULE_UPSERT: 1,
      OCCURRENCE_UPSERT: 2,
    });

    expect(fixture.events[0]).toMatchObject({
      applied: 4,
      countsByKind: {
        NOTE_UPSERT: 1,
        SCHEDULE_UPSERT: 1,
        OCCURRENCE_UPSERT: 2,
      },
      purgedSchedules: 0,
      purgedOccurrences: 0,
    });

    // AD-39: ни карты overlay, ни собранного серверного id, ни контента.
    const serialized = JSON.stringify(fixture.events[0]);
    expect(serialized).not.toContain('checklistState');
    expect(serialized).not.toContain('occ:v1:');
  });

  it('reports how many schedule and occurrence rows a barrier purged (E7-S2, AC7)', async () => {
    fixture = await openPullFixture({
      steps: [
        pullResponse(
          pullPage({
            changes: [
              accessRevokedChange({
                changeId: 'c1',
                workspaceId: TEST_WORKSPACE_ID,
                authorizationGeneration: 2,
                invalidates: ['SCHEDULE'],
              }),
            ],
            snapshot: true,
            authorizationGeneration: 2,
          }),
        ),
      ],
    });

    // Строки расписания и дат: барьер чистит их по id заметок workspace.
    await fixture.db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, NULL, 'TEXT', 'READY', 1, 1, '{}', ?)`,
      [NOTE_ID, TEST_WORKSPACE_ID, CHANGED_AT],
    );
    await fixture.db.driver.run(
      `INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
       VALUES (?, ?, 1, '2026-11-14', 'Europe/Warsaw', NULL)`,
      [SCHEDULE_ID, NOTE_ID],
    );
    await fixture.db.driver.run(
      `INSERT INTO occurrences (id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version)
       VALUES (?, ?, ?, 'TEXT', 'RECURRING', '2026-11-14', 'ACTIVE', NULL, 1)`,
      [`${SCHEDULE_ID}-d1`, NOTE_ID, SCHEDULE_ID],
    );

    const result = await fixture.run();
    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;

    expect(result.purges[0]?.counts).toMatchObject({ schedules: 1, occurrences: 1 });
    expect(fixture.events[0]).toMatchObject({
      purgedSchedules: 1,
      purgedOccurrences: 1,
      purgedNotes: 0,
    });
  });
});

describe('single-flight и остановленные workspace (E6-S4, AD-30, AC6)', () => {
  it('returns the same promise while a pull is in flight', async () => {
    const page = notePage({ snapshot: true, hasMore: false });
    let calls = 0;

    fixture = await openPullFixture({ steps: [] });

    const client = {
      pullSyncChanges: (): Promise<SyncPullPage> => {
        calls += 1;
        return Promise.resolve(page);
      },
    };

    const runner = createPullRunner({ ...fixture.ports, client });

    const first = runner.pull();
    const second = runner.pull();

    expect(second).toBe(first);

    const result = await first;

    expect(result.outcome).toBe('complete');
    expect(calls).toBe(1);
  });

  it('keeps the stopped workspace across runs of one runner', async () => {
    const stopPage = pullPage({
      changes: [workspaceLifecycleChange({ changeId: 'c1', lifecycle: 'TOMBSTONED' })],
      snapshot: true,
      nextCursor: 'cursor-1',
    });
    const notePageAfterStop = notePage({ changeId: 'c2', version: 2 });

    fixture = await openPullFixture({
      steps: [pullResponse(stopPage), pullResponse(notePageAfterStop)],
    });

    const runner = createPullRunner({ ...fixture.ports });

    const first = await runner.pull();
    const second = await runner.pull();

    if (first.outcome !== 'complete' || second.outcome !== 'complete') return;

    expect(first.stoppedWorkspaces).toEqual([TEST_WORKSPACE_ID]);
    expect(second.stoppedWorkspaces).toEqual([TEST_WORKSPACE_ID]);
    expect(second.skipped).toBe(1);
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
  });
});

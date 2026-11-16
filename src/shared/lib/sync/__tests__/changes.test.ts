import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SyncChange } from '@/shared/api';
import { resetFenceForTests } from '@/shared/lib/content';
import {
  insertMany,
  listOccurrencesInRange,
  readOccurrence,
  readScheduleByNote,
  type Db,
  type SqlDriver,
} from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  applyPageInTransaction,
  classifyChange,
  classifyPage,
} from '../changes';
import { PURGE_STEPS } from '../purge';
import { readSyncState } from '../state';
import {
  CHANGED_AT,
  DELETED_AT,
  PURGE_AFTER,
  SCHEDULE_ID,
  TEST_USER_ID,
  TEST_WORKSPACE_ID,
  accessRevokedChange,
  membershipUpsertChange,
  noteUpsertChange,
  occurrenceUpsertChange,
  readNoteRow,
  readNoteRows,
  recordingDriver,
  scheduleUpsertChange,
  tableCount,
  tombstoneChange,
  workspaceLifecycleChange,
  workspaceUpsertChange,
} from './pullSupport';

/**
 * Классификация и применение изменений страницы (E6-S4, AC4–AC6; E7-S2, AC1–AC7).
 *
 * Что доказывается:
 * 1. **Виды.** `NOTE_UPSERT`, `TOMBSTONE`, `SCHEDULE_UPSERT`, `OCCURRENCE_UPSERT` и
 *    tombstone'ы расписания и occurrence применяются; workspace/membership
 *    считаются и строк не создают; `ACCESS_REVOKED` — барьер, который
 *    исполняется целиком (E6-S5); неизвестный вид — типизированный
 *    `Unsupported`. `default`-ветки, которая молча пропускает изменение, нет — и
 *    это проверяется чтением исходников, а не обещанием.
 * 2. **Проекция.** `raw_json` пишется целиком (неизвестные поля сохранены),
 *    `title` не трогается, version-guard не даёт переписать строку старой версией.
 * 3. **Tombstone.** Жизненный цикл, `deletedAt`/`purgeAfter` внутри `raw_json`,
 *    `updated_at` из изменения; повторное применение не меняет строку; для
 *    неизвестной локально заметки строки не появляется.
 * 4. **Одна транзакция.** Курсор, watermark и поколение пишутся той же
 *    транзакцией, что и изменения, и после них.
 * 5. **Расписание и occurrence (E7-S2).** Guard по `generation`/`version`,
 *    `localDate`/`startDate` байт-в-байт, `Unsupported` на неизвестный enum и
 *    расхождение `entityId`, инвариант «`schedules` = `raw_json.schedule`» после
 *    каждой страницы, fence и остановленный workspace для новых видов.
 */

let db: Db;

beforeEach(async () => {
  db = await openTestDatabase();
});

afterEach(async () => {
  // Барьер оставляет fence и в памяти процесса: без сброса следующий тест
  // увидел бы отозванный workspace там, где его никто не отзывал.
  resetFenceForTests();
  await db.close();
});

const NOTE_ID = '01JNOTE00000000000000000001';

/** Применяет страницу с разумными по умолчанию полями состояния (AC3). */
async function applyPage(
  changes: readonly SyncChange[],
  overrides: {
    readonly nextCursor?: string;
    readonly watermark?: string;
    readonly authorizationGeneration?: number;
    readonly stoppedWorkspaces?: ReadonlySet<string>;
    readonly driver?: SqlDriver;
  } = {},
): Promise<Awaited<ReturnType<typeof applyPageInTransaction>>> {
  return applyPageInTransaction(overrides.driver ?? db.driver, {
    userId: TEST_USER_ID,
    plan: classifyPage(changes),
    nextCursor: overrides.nextCursor ?? 'cursor-1',
    watermark: overrides.watermark ?? 'watermark-1',
    authorizationGeneration: overrides.authorizationGeneration ?? 1,
    stoppedWorkspaces: overrides.stoppedWorkspaces,
  });
}

/** Готовая строка проекции с заголовком, который pull не имеет права менять (AD-26). */
async function seedTitledNote(noteId: string, version = 1): Promise<void> {
  await insertMany(db.driver, [
    {
      id: noteId,
      workspaceId: TEST_WORKSPACE_ID,
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: 1,
      version,
      updatedAt: CHANGED_AT,
      title: 'Заголовок из контентного слоя',
      contentSchemaVersion: 1,
    },
  ]);
}

describe('classifyPage (E6-S4, AC5, AC6)', () => {
  it('deduplicates changeId within the page and keeps the first occurrence order', () => {
    const first = noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 });
    const repeat = noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 9 });
    const second = noteUpsertChange({ changeId: 'change-2', noteId: '01JNOTE2', version: 2 });

    const plan = classifyPage([first, repeat, second]);

    expect(plan.duplicates).toBe(1);
    expect(plan.entries).toHaveLength(2);
    expect(plan.entries.map((entry) => entry.changeId)).toEqual(['change-1', 'change-2']);
    expect(plan.countsByKind).toEqual({ NOTE_UPSERT: 2 });
  });

  it('classifies every contract kind and never maps one onto another', () => {
    expect(
      classifyChange(noteUpsertChange({ changeId: 'c', noteId: NOTE_ID, version: 1 })),
    ).toMatchObject({ kind: 'note-upsert', workspaceId: TEST_WORKSPACE_ID, schedule: null });

    expect(classifyChange(tombstoneChange({ changeId: 'c', noteId: NOTE_ID }))).toMatchObject({
      kind: 'tombstone',
      noteId: NOTE_ID,
      deletedAt: DELETED_AT,
      purgeAfter: PURGE_AFTER,
    });

    // С E7-S2 у расписания и occurrence есть свои таблицы: это не «счёт без
    // строки», а собственные классы с собственным guard'ом (AC1–AC3).
    expect(
      classifyChange(
        tombstoneChange({ changeId: 'c', noteId: SCHEDULE_ID, entityType: 'SCHEDULE' }),
      ),
    ).toMatchObject({
      kind: 'schedule-tombstone',
      scheduleId: SCHEDULE_ID,
      workspaceId: TEST_WORKSPACE_ID,
    });

    expect(
      classifyChange(
        tombstoneChange({ changeId: 'c', noteId: 'occ:v1:x:1:2026-11-14', entityType: 'OCCURRENCE' }),
      ),
    ).toMatchObject({ kind: 'occurrence-tombstone', occurrenceId: 'occ:v1:x:1:2026-11-14' });

    expect(classifyChange(workspaceUpsertChange({ changeId: 'c' }))).toMatchObject({
      kind: 'classified',
    });
    expect(classifyChange(membershipUpsertChange({ changeId: 'c' }))).toMatchObject({
      kind: 'classified',
    });
    expect(classifyChange(scheduleUpsertChange({ changeId: 'c' }))).toMatchObject({
      kind: 'schedule-upsert',
      schedule: { id: SCHEDULE_ID, noteId: NOTE_ID, generation: 1 },
    });
    expect(
      classifyChange(occurrenceUpsertChange({ changeId: 'c', noteId: NOTE_ID })),
    ).toMatchObject({ kind: 'occurrence-upsert', occurrence: { noteId: NOTE_ID, version: 1 } });
    expect(
      classifyChange(workspaceLifecycleChange({ changeId: 'c', lifecycle: 'READY' })),
    ).toMatchObject({ kind: 'classified' });
    expect(
      classifyChange(workspaceLifecycleChange({ changeId: 'c', lifecycle: 'DELETING' })),
    ).toMatchObject({ kind: 'workspace-stopped', workspaceId: TEST_WORKSPACE_ID });
    expect(
      classifyChange(workspaceLifecycleChange({ changeId: 'c', lifecycle: 'TOMBSTONED' })),
    ).toMatchObject({ kind: 'workspace-stopped' });
    expect(classifyChange(accessRevokedChange({ changeId: 'c' }))).toMatchObject({
      kind: 'barrier',
      workspaceId: TEST_WORKSPACE_ID,
      authorizationGeneration: 2,
      invalidates: ['WORKSPACE'],
    });
  });

  it('returns Unsupported for an unknown kind instead of skipping it', () => {
    const unknown = {
      ...noteUpsertChange({ changeId: 'change-future', noteId: NOTE_ID, version: 1 }),
      kind: 'FUTURE_KIND',
    } as unknown as SyncChange;

    const plan = classifyPage([unknown]);

    expect(plan.unsupported).toMatchObject({
      kind: 'unsupported',
      changeId: 'change-future',
      changeKind: 'FUTURE_KIND',
    });
    expect(plan.entries).toHaveLength(1);
  });

  it('has no default branch that silently skips a change', () => {
    const directory = fileURLToPath(new URL('..', import.meta.url));

    const sources = readdirSync(directory)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => ({ name, text: readFileSync(`${directory}/${name}`, 'utf8') }));

    expect(sources.length).toBeGreaterThan(0);
    for (const source of sources) {
      expect(source.text.includes('default:'), `${source.name} must not have a default:`).toBe(
        false,
      );
    }
  });
});

describe('applyPageInTransaction: одна транзакция (E6-S4, AC3)', () => {
  it('writes changes first and cursor/watermark/generation in the same transaction', async () => {
    const result = await applyPage([
      noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
    ]);

    expect(result).toMatchObject({ applied: 1, ignored: 0, classified: 0, skipped: 0 });
    expect(await readSyncState(db.driver, TEST_USER_ID)).toEqual({
      cursor: 'cursor-1',
      watermark: 'watermark-1',
      authorizationGeneration: 1,
    });
    expect((await readNoteRow(db, NOTE_ID))?.version).toBe(1);
  });

  it('writes the new generation in the same transaction when it grows (AC7)', async () => {
    await applyPage([noteUpsertChange({ changeId: 'c1', noteId: NOTE_ID, version: 1 })]);

    await applyPage([noteUpsertChange({ changeId: 'c2', noteId: NOTE_ID, version: 2 })], {
      nextCursor: 'cursor-2',
      watermark: 'watermark-2',
      authorizationGeneration: 2,
    });

    expect(await readSyncState(db.driver, TEST_USER_ID)).toEqual({
      cursor: 'cursor-2',
      watermark: 'watermark-2',
      authorizationGeneration: 2,
    });
  });

  it('does not touch yjs tables: pull writes projection and sync_state only', async () => {
    await applyPage([
      noteUpsertChange({ changeId: 'c1', noteId: NOTE_ID, version: 1 }),
      tombstoneChange({ changeId: 'c2', noteId: NOTE_ID }),
      scheduleUpsertChange({ changeId: 'c3', noteId: NOTE_ID }),
    ]);

    expect(await tableCount(db, 'yjs_snapshot')).toBe(0);
    expect(await tableCount(db, 'yjs_updates')).toBe(0);
    expect(await tableCount(db, 'outbox')).toBe(0);
  });
});

describe('NOTE_UPSERT (E6-S4, AC4)', () => {
  it('stores the whole Note in raw_json, keeps unknown fields and never writes title', async () => {
    await seedTitledNote(NOTE_ID);

    await applyPage([
      noteUpsertChange({
        changeId: 'change-1',
        noteId: NOTE_ID,
        version: 2,
        updatedAt: '2026-11-14T12:00:00.000Z',
        extra: { futureField: { nested: true } },
      }),
    ]);

    const row = await readNoteRow(db, NOTE_ID);

    expect(row?.title).toBe('Заголовок из контентного слоя');
    expect(row?.version).toBe(2);
    expect(row?.updated_at).toBe('2026-11-14T12:00:00.000Z');

    const raw = JSON.parse(row?.raw_json ?? '{}') as Record<string, unknown>;
    expect(raw['futureField']).toEqual({ nested: true });
    expect(raw['contentSchemaVersion']).toBe(1);
    expect(raw['createdBy']).toBe(TEST_USER_ID);
  });

  it('ignores an upsert whose version is not newer than the local one', async () => {
    await seedTitledNote(NOTE_ID, 3);

    const result = await applyPage([
      noteUpsertChange({ changeId: 'older', noteId: NOTE_ID, version: 3 }),
      noteUpsertChange({ changeId: 'much-older', noteId: NOTE_ID, version: 1 }),
    ]);

    // Второе изменение с той же строкой тоже не пишется: версия не выше 3.
    expect(result).toMatchObject({ applied: 0, ignored: 2 });
    expect((await readNoteRow(db, NOTE_ID))?.version).toBe(3);
  });

  it('inserts a row that did not exist yet', async () => {
    const result = await applyPage([
      noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
    ]);

    expect(result.applied).toBe(1);
    expect((await readNoteRow(db, NOTE_ID))?.lifecycle).toBe('READY');
  });

  it('применяет строку общего workspace тем же путём: фильтра по workspace нет (E8-S6, AC5)', async () => {
    const SHARED_WORKSPACE_ID = '01JSHARED00000000000000001';
    const SHARED_NOTE_ID = '01JNOTE000000000000SH01';

    const result = await applyPage([
      noteUpsertChange({ changeId: 'change-personal', noteId: NOTE_ID, version: 1 }),
      noteUpsertChange({
        changeId: 'change-shared',
        noteId: SHARED_NOTE_ID,
        version: 1,
        workspaceId: SHARED_WORKSPACE_ID,
      }),
    ]);

    // Обе строки применены: выбор активного workspace — фильтр чтения, а не
    // фильтр записи, и второй путь данных для общих областей не появляется.
    expect(result.applied).toBe(2);

    const rows = await db.driver.getAll<{ id: string; workspace_id: string; lifecycle: string }>(
      'SELECT id, workspace_id, lifecycle FROM notes ORDER BY id',
    );

    expect(rows).toEqual([
      { id: NOTE_ID, workspace_id: TEST_WORKSPACE_ID, lifecycle: 'READY' },
      { id: SHARED_NOTE_ID, workspace_id: SHARED_WORKSPACE_ID, lifecycle: 'READY' },
    ]);
  });
});

describe('TOMBSTONE (E6-S4, AC4, AC5)', () => {
  it('moves the note to the trash, merges deletedAt/purgeAfter and updates updated_at', async () => {
    await seedTitledNote(NOTE_ID);

    await applyPage([tombstoneChange({ changeId: 'change-1', noteId: NOTE_ID })]);

    const row = await readNoteRow(db, NOTE_ID);

    expect(row?.lifecycle).toBe('TOMBSTONED');
    expect(row?.title).toBe('Заголовок из контентного слоя');
    expect(row?.updated_at).toBe(DELETED_AT);

    const raw = JSON.parse(row?.raw_json ?? '{}') as Record<string, unknown>;
    expect(raw['deletedAt']).toBe(DELETED_AT);
    expect(raw['purgeAfter']).toBe(PURGE_AFTER);
    // Поля заметки не потеряны: `raw_json` — по-прежнему весь `Note`.
    expect(raw['contentSchemaVersion']).toBe(1);
  });

  it('is idempotent: a second application leaves the row byte-identical', async () => {
    await seedTitledNote(NOTE_ID);
    await applyPage([tombstoneChange({ changeId: 'change-1', noteId: NOTE_ID })]);
    const first = await readNoteRow(db, NOTE_ID);

    const result = await applyPage([tombstoneChange({ changeId: 'change-1', noteId: NOTE_ID })]);

    expect(result).toMatchObject({ applied: 0, ignored: 1 });
    expect(await readNoteRow(db, NOTE_ID)).toEqual(first);
  });

  it('does not create a row for a note unknown locally, but the page still applies', async () => {
    const result = await applyPage([
      tombstoneChange({ changeId: 'change-1', noteId: '01JUNKNOWNNOTE00000000000' }),
      noteUpsertChange({ changeId: 'change-2', noteId: NOTE_ID, version: 1 }),
    ]);

    expect(result).toMatchObject({ applied: 1, ignored: 1 });
    expect(await readNoteRows(db)).toHaveLength(1);
    expect(await readNoteRow(db, '01JUNKNOWNNOTE00000000000')).toBeUndefined();

    // Курсор сдвинулся: страница применена, даже если tombstone не нашёл строку.
    expect((await readSyncState(db.driver, TEST_USER_ID)).cursor).toBe('cursor-1');
  });

  it('applies schedule/occurrence tombstones without creating rows for unknown entities', async () => {
    const result = await applyPage([
      tombstoneChange({ changeId: 'c1', noteId: SCHEDULE_ID, entityType: 'SCHEDULE' }),
      tombstoneChange({ changeId: 'c2', noteId: '01JOCC', entityType: 'OCCURRENCE' }),
    ]);

    // Удаление без upsert существование не подтверждает: строк не появилось, но
    // страница применена и курсор сдвинулся (AC3).
    expect(result).toMatchObject({ applied: 0, ignored: 2 });
    expect(await readNoteRows(db)).toHaveLength(0);
    expect(await tableCount(db, 'schedules')).toBe(0);
    expect(await tableCount(db, 'occurrences')).toBe(0);
    expect((await readSyncState(db.driver, TEST_USER_ID)).cursor).toBe('cursor-1');
  });

  it('refuses an entityType outside the contract instead of treating it as "no table"', async () => {
    const future = {
      ...tombstoneChange({ changeId: 'c1', noteId: '01JFUTURE' }),
      data: {
        workspaceId: TEST_WORKSPACE_ID,
        entityType: 'FUTURE_ENTITY',
        deletedAt: DELETED_AT,
        purgeAfter: PURGE_AFTER,
      },
    } as unknown as SyncChange;

    await expect(applyPage([future])).rejects.toMatchObject({
      code: 'UNSUPPORTED_CHANGE_KIND',
    });

    expect(await readSyncState(db.driver, TEST_USER_ID)).toMatchObject({ cursor: null });
  });

  it('keeps an unparsable raw_json as is instead of inventing content', async () => {
    await db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, NULL, 'TEXT', 'READY', 1, 4, 'not json', ?)`,
      [NOTE_ID, TEST_WORKSPACE_ID, CHANGED_AT],
    );

    await applyPage([tombstoneChange({ changeId: 'change-1', noteId: NOTE_ID })]);

    const row = await readNoteRow(db, NOTE_ID);
    expect(row?.lifecycle).toBe('TOMBSTONED');
    expect(row?.raw_json).toBe('not json');
  });
});

describe('остановка страницы (E6-S4, AC6)', () => {
  it('executes ACCESS_REVOKED as a full barrier instead of stopping the page (E6-S5)', async () => {
    const page = [
      noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }),
      accessRevokedChange({ changeId: 'change-2' }),
    ];

    const result = await applyPage(page, { authorizationGeneration: 2 });

    // Ни одного изменения отозванного workspace: fence стоит до применения (AC1).
    expect(result).toMatchObject({ applied: 0, fenced: 1 });
    expect(result.purges).toHaveLength(1);
    expect(result.purges[0]).toMatchObject({
      workspaceId: TEST_WORKSPACE_ID,
      authorizationGeneration: 2,
      trace: [...PURGE_STEPS],
    });

    expect(await readNoteRows(db)).toHaveLength(0);
    expect(await readSyncState(db.driver, TEST_USER_ID)).toMatchObject({
      cursor: 'cursor-1',
      authorizationGeneration: 2,
    });
    expect(await tableCount(db, 'access_revocations')).toBe(1);
  });

  it('stops the whole page on an unknown kind without applying earlier changes', async () => {
    const unknown = {
      ...noteUpsertChange({ changeId: 'change-2', noteId: NOTE_ID, version: 1 }),
      kind: 'FUTURE_KIND',
    } as unknown as SyncChange;

    await expect(
      applyPage([noteUpsertChange({ changeId: 'change-1', noteId: NOTE_ID, version: 1 }), unknown]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHANGE_KIND' });

    expect(await readNoteRows(db)).toHaveLength(0);
    expect(await readSyncState(db.driver, TEST_USER_ID)).toMatchObject({ cursor: null });
  });

  it('skips changes of a stopped workspace without purging its data', async () => {
    await seedTitledNote(NOTE_ID);

    const result = await applyPage([
      workspaceLifecycleChange({ changeId: 'c1', lifecycle: 'DELETING' }),
      noteUpsertChange({ changeId: 'c2', noteId: NOTE_ID, version: 5, updatedAt: DELETED_AT }),
    ]);

    expect(result).toMatchObject({ classified: 1, skipped: 1, applied: 0 });
    expect(result.stoppedWorkspaces).toEqual([TEST_WORKSPACE_ID]);

    // Данные не чистятся: это `WORKSPACE_LIFECYCLE`, а не `ACCESS_REVOKED`.
    expect((await readNoteRow(db, NOTE_ID))?.version).toBe(1);
    expect((await readNoteRow(db, NOTE_ID))?.updated_at).toBe(CHANGED_AT);
  });

  it('applies nothing from a workspace stopped by an earlier page', async () => {
    const stopped = new Set([TEST_WORKSPACE_ID]);

    const result = await applyPage(
      [noteUpsertChange({ changeId: 'c1', noteId: NOTE_ID, version: 1 })],
      { stoppedWorkspaces: stopped },
    );

    expect(result).toMatchObject({ applied: 0, skipped: 1 });
    expect(await readNoteRows(db)).toHaveLength(0);
  });

  it('skips a tombstone of a stopped workspace too', async () => {
    await seedTitledNote(NOTE_ID);

    const result = await applyPage(
      [tombstoneChange({ changeId: 'c1', noteId: NOTE_ID })],
      { stoppedWorkspaces: new Set([TEST_WORKSPACE_ID]) },
    );

    expect(result).toMatchObject({ applied: 0, skipped: 1 });
    expect((await readNoteRow(db, NOTE_ID))?.lifecycle).toBe('READY');
  });
});

/** Расписание контракта: 6 полей `Schedule`, `recurrence` — как пришло (AC1). */
function scheduleFixture(
  overrides: Partial<{
    id: string;
    noteId: string;
    generation: number;
    startDate: string;
    timezone: string;
    recurrence: Record<string, unknown> | null;
  }> = {},
): Record<string, unknown> {
  return {
    id: SCHEDULE_ID,
    noteId: NOTE_ID,
    generation: 1,
    startDate: '2026-11-14',
    timezone: 'Europe/Warsaw',
    recurrence: null,
    ...overrides,
  };
}

/** `schedule` из `raw_json` заметки; `null` — поля нет или оно `null` (AC4). */
async function readRawSchedule(noteId: string): Promise<unknown> {
  const row = await readNoteRow(db, noteId);

  if (row === undefined) {
    return undefined;
  }

  const raw = JSON.parse(row.raw_json) as Record<string, unknown>;

  return raw['schedule'] ?? null;
}

/**
 * Инвариант AC4: для каждой заметки строка `schedules` равна `raw_json.schedule`
 * либо обе стороны отсутствуют.
 *
 * Проверяется после **каждой** страницы серии, а не «на глаза»: именно это
 * делает расхождение двух писателей (`NOTE_UPSERT` и `SCHEDULE_UPSERT`)
 * обнаружимым тестом.
 */
async function expectScheduleInvariant(): Promise<void> {
  const notes = await db.driver.getAll<{ id: string; raw_json: string }>(
    'SELECT id, raw_json FROM notes ORDER BY id ASC',
  );

  for (const note of notes) {
    const stored = await readScheduleByNote(db.driver, note.id);
    const fromRaw = await readRawSchedule(note.id);

    expect(stored, `schedule of note ${note.id}`).toEqual(fromRaw ?? null);
  }
}

describe('SCHEDULE_UPSERT (E7-S2, AC1)', () => {
  it('creates the row with note_id from data.noteId and keeps start_date/recurrence verbatim', async () => {
    const recurrence = {
      frequency: 'WEEKLY',
      interval: 2,
      weekdays: ['MO', 'WE'],
      end: { count: 4 },
    } as const;

    const result = await applyPage([
      noteUpsertChange({ changeId: 'n1', noteId: NOTE_ID, version: 1 }),
      scheduleUpsertChange({
        changeId: 's1',
        noteId: NOTE_ID,
        startDate: '2026-03-29',
        timezone: 'Pacific/Kiritimati',
        recurrence,
      }),
    ]);

    expect(result).toMatchObject({ applied: 2, ignored: 0 });

    const schedule = await readScheduleByNote(db.driver, NOTE_ID);

    expect(schedule).toEqual({
      id: SCHEDULE_ID,
      noteId: NOTE_ID,
      generation: 1,
      startDate: '2026-03-29',
      timezone: 'Pacific/Kiritimati',
      recurrence,
    });

    // Дата — те же байты, что в изменении: никакого разбора и пересчёта (AD-40).
    const row = await db.driver.getAll<{ start_date: string }>(
      'SELECT start_date FROM schedules WHERE id = ?',
      [SCHEDULE_ID],
    );
    expect(row[0]?.start_date).toBe('2026-03-29');
  });

  it('ignores a delivery whose generation is not newer than the local one', async () => {
    await applyPage([
      scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID, generation: 3 }),
    ]);

    const before = await readScheduleByNote(db.driver, NOTE_ID);
    const result = await applyPage([
      scheduleUpsertChange({ changeId: 's2', noteId: NOTE_ID, generation: 3 }),
      scheduleUpsertChange({ changeId: 's3', noteId: NOTE_ID, generation: 1 }),
    ]);

    expect(result).toMatchObject({ applied: 0, ignored: 2 });
    expect(await readScheduleByNote(db.driver, NOTE_ID)).toEqual(before);
  });

  it('updates the same schedule when generation grows', async () => {
    await applyPage([
      scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID, generation: 1 }),
    ]);
    await applyPage([
      scheduleUpsertChange({
        changeId: 's2',
        noteId: NOTE_ID,
        generation: 2,
        startDate: '2026-12-01',
        recurrence: { frequency: 'DAILY', interval: 1 },
      }),
    ]);

    const schedule = await readScheduleByNote(db.driver, NOTE_ID);
    expect(schedule).toMatchObject({
      id: SCHEDULE_ID,
      generation: 2,
      startDate: '2026-12-01',
      recurrence: { frequency: 'DAILY', interval: 1 },
    });
    expect(await tableCount(db, 'schedules')).toBe(1);
  });

  it('refuses an entityId that names another note as a typed Unsupported', async () => {
    await expect(
      applyPage([
        scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID, entityId: '01JOTHERNOTE' }),
      ]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHANGE_KIND' });

    // Страница не применена ни одним изменением, курсор не двинулся (AC6).
    expect(await tableCount(db, 'schedules')).toBe(0);
    expect(await readSyncState(db.driver, TEST_USER_ID)).toMatchObject({ cursor: null });
  });

  it('refuses a schedule whose form is outside the contract', async () => {
    // Пустая зона/дата — не «поправим на месте»: страница не применяется, и
    // строка с выдуманными полями не пишется (AD-38).
    await expect(
      applyPage([scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID, timezone: '' })]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHANGE_KIND' });

    await expect(
      applyPage([scheduleUpsertChange({ changeId: 's2', noteId: NOTE_ID, startDate: '' })]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHANGE_KIND' });

    expect(await tableCount(db, 'schedules')).toBe(0);
  });

  it('refuses a Note whose embedded schedule names another note', async () => {
    await expect(
      applyPage([
        noteUpsertChange({
          changeId: 'n1',
          noteId: NOTE_ID,
          version: 1,
          extra: { schedule: scheduleFixture({ noteId: '01JOTHERNOTE' }) },
        }),
      ]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHANGE_KIND' });

    expect(await readNoteRows(db)).toHaveLength(0);
    expect(await readSyncState(db.driver, TEST_USER_ID)).toMatchObject({ cursor: null });
  });

  it('mirrors the confirmed schedule into raw_json so the note has one answer (AC4)', async () => {
    await applyPage([
      noteUpsertChange({
        changeId: 'n1',
        noteId: NOTE_ID,
        version: 1,
        extra: { schedule: scheduleFixture({ generation: 1 }) },
      }),
    ]);
    await applyPage([
      scheduleUpsertChange({ changeId: 's2', noteId: NOTE_ID, generation: 2 }),
    ]);

    expect(await readRawSchedule(NOTE_ID)).toMatchObject({ generation: 2 });
    await expectScheduleInvariant();
  });

  it('keeps the newer local schedule when the delivery loses the guard and mirrors it back', async () => {    await applyPage([
      noteUpsertChange({ changeId: 'n1', noteId: NOTE_ID, version: 1 }),
      scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID, generation: 5 }),
    ]);

    // Новая версия заметки принесла старое правило: guard не пускает его в
    // проекцию, и `raw_json` приводится к более новому подтверждению (AC4).
    await applyPage([
      noteUpsertChange({
        changeId: 'n2',
        noteId: NOTE_ID,
        version: 2,
        extra: { schedule: scheduleFixture({ generation: 2 }) },
      }),
    ]);

    expect(await readScheduleByNote(db.driver, NOTE_ID)).toMatchObject({ generation: 5 });
    expect(await readRawSchedule(NOTE_ID)).toMatchObject({ generation: 5 });
    await expectScheduleInvariant();
  });

  it('drops the dates of the replaced schedule when the schedule id changes', async () => {
    const newScheduleId = '01JSCHEDULE00000000000000C';

    await applyPage([
      scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID, generation: 1 }),
      occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14' }),
    ]);

    // Смена `id` — другое расписание: occurrence прежнего id не должны пережить
    // замену, иначе в проекции останутся даты без расписания (AC3).
    await applyPage([
      scheduleUpsertChange({
        changeId: 's2',
        noteId: NOTE_ID,
        scheduleId: newScheduleId,
        generation: 2,
      }),
    ]);

    expect(await readScheduleByNote(db.driver, NOTE_ID)).toMatchObject({ id: newScheduleId });
    expect(await tableCount(db, 'occurrences')).toBe(0);
    await expectScheduleInvariant();
  });
});

describe('OCCURRENCE_UPSERT (E7-S2, AC2)', () => {
  const OVERLAY = { '01JITEM1': true, '01JITEM2': false };

  it('writes the whole row with local_date verbatim and the overlay as an object', async () => {
    const localDate = '2026-10-25';
    const occurrenceId = `occ:v1:${SCHEDULE_ID}:1:${localDate}`;

    const result = await applyPage([
      occurrenceUpsertChange({
        changeId: 'o1',
        occurrenceId,
        localDate,
        noteType: 'CHECKLIST',
        scheduleKind: 'RECURRING',
        checklistState: OVERLAY,
      }),
    ]);

    expect(result).toMatchObject({ applied: 1 });

    const occurrence = await readOccurrence(db.driver, occurrenceId);

    expect(occurrence).toEqual({
      id: occurrenceId,
      noteId: NOTE_ID,
      scheduleId: SCHEDULE_ID,
      noteType: 'CHECKLIST',
      scheduleKind: 'RECURRING',
      localDate,
      status: 'ACTIVE',
      checklistState: OVERLAY,
      version: 1,
    });
  });

  it('keeps null overlay absent for a one-time schedule', async () => {
    const occurrenceId = `occ:v1:${SCHEDULE_ID}:1:2026-11-14`;

    await applyPage([
      occurrenceUpsertChange({
        changeId: 'o1',
        occurrenceId,
        scheduleKind: 'ONE_TIME',
      }),
    ]);

    const occurrence = await readOccurrence(db.driver, occurrenceId);
    expect(occurrence).not.toHaveProperty('checklistState');
  });

  it('ignores a delivery whose version is not newer, and applies a newer one', async () => {
    await applyPage([
      occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14', version: 4 }),
    ]);

    const result = await applyPage([
      occurrenceUpsertChange({ changeId: 'o2', localDate: '2026-11-14', version: 4 }),
      occurrenceUpsertChange({ changeId: 'o3', localDate: '2026-11-14', version: 2 }),
    ]);

    expect(result).toMatchObject({ applied: 0, ignored: 2 });

    await applyPage([
      occurrenceUpsertChange({
        changeId: 'o4',
        localDate: '2026-11-14',
        version: 5,
        status: 'SKIPPED',
      }),
    ]);

    const rows = await listOccurrencesInRange(db.driver, NOTE_ID, '2026-11-14', '2026-11-14');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ version: 5, status: 'SKIPPED' });
  });

  it('refuses unknown enum values instead of mapping them (AD-38)', async () => {
    for (const change of [
      occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-01' }),
      occurrenceUpsertChange({ changeId: 'o2', localDate: '2026-11-02' }),
    ]) {
      const broken = { ...change } as unknown as { data: Record<string, unknown> };
      broken.data['status'] = 'FUTURE_STATUS';

      await expect(applyPage([broken as unknown as SyncChange])).rejects.toMatchObject({
        code: 'UNSUPPORTED_CHANGE_KIND',
      });
    }

    expect(await tableCount(db, 'occurrences')).toBe(0);
  });

  it('refuses an overlay where the contract forbids it (one-time or TEXT)', async () => {
    await expect(
      applyPage([
        occurrenceUpsertChange({
          changeId: 'o1',
          localDate: '2026-11-03',
          scheduleKind: 'ONE_TIME',
          checklistState: { '01JITEM1': true },
        }),
      ]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHANGE_KIND' });

    await expect(
      applyPage([
        occurrenceUpsertChange({
          changeId: 'o2',
          localDate: '2026-11-04',
          noteType: 'TEXT',
          checklistState: { '01JITEM1': true },
        }),
      ]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHANGE_KIND' });

    expect(await tableCount(db, 'occurrences')).toBe(0);
  });

  it('refuses an entityId that is not the occurrence id', async () => {
    await expect(
      applyPage([
        occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-05', entityId: '01JOTHER' }),
      ]),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_CHANGE_KIND' });

    expect(await tableCount(db, 'occurrences')).toBe(0);
  });
});

describe('TOMBSTONE расписания и occurrence (E7-S2, AC3)', () => {
  const OTHER_SCHEDULE_ID = '01JSCHEDULE00000000000000B';
  const KEPT_OCCURRENCE = `occ:v1:${OTHER_SCHEDULE_ID}:1:2026-11-14`;

  async function seedTwoSchedules(): Promise<void> {
    await applyPage([
      noteUpsertChange({ changeId: 'n1', noteId: NOTE_ID, version: 1 }),
      scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID, scheduleId: SCHEDULE_ID }),
      occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14' }),
      occurrenceUpsertChange({ changeId: 'o2', localDate: '2026-11-15' }),
      occurrenceUpsertChange({
        changeId: 'o3',
        occurrenceId: KEPT_OCCURRENCE,
        scheduleId: OTHER_SCHEDULE_ID,
      }),
    ]);
  }

  it('removes the schedule and all of its occurrences, leaving other schedules untouched', async () => {
    await seedTwoSchedules();

    const result = await applyPage([
      tombstoneChange({ changeId: 't1', noteId: SCHEDULE_ID, entityType: 'SCHEDULE' }),
    ]);

    expect(result).toMatchObject({ applied: 1 });
    expect(await readScheduleByNote(db.driver, NOTE_ID)).toBeNull();

    const remaining = await db.driver.getAll<{ id: string }>('SELECT id FROM occurrences');
    expect(remaining.map((row) => row.id)).toEqual([KEPT_OCCURRENCE]);

    // Расписание ушло из проекции — значит и из `raw_json` заметки (AC4).
    expect(await readRawSchedule(NOTE_ID)).toBeNull();
    await expectScheduleInvariant();
  });

  it('removes exactly one occurrence for entityType = OCCURRENCE', async () => {
    await seedTwoSchedules();

    await applyPage([
      tombstoneChange({
        changeId: 't1',
        noteId: `occ:v1:${SCHEDULE_ID}:1:2026-11-14`,
        entityType: 'OCCURRENCE',
      }),
    ]);

    const remaining = await db.driver.getAll<{ id: string }>('SELECT id FROM occurrences');
    expect(remaining.map((row) => row.id)).toEqual([
      `occ:v1:${SCHEDULE_ID}:1:2026-11-15`,
      KEPT_OCCURRENCE,
    ]);
  });

  it('is idempotent: a repeated tombstone changes no row', async () => {
    await seedTwoSchedules();

    const page = [
      tombstoneChange({ changeId: 't1', noteId: SCHEDULE_ID, entityType: 'SCHEDULE' }),
    ];

    const first = await applyPage(page);
    const before = await readNoteRow(db, NOTE_ID);
    const second = await applyPage(page);

    expect(first).toMatchObject({ applied: 1 });
    expect(second).toMatchObject({ applied: 0, ignored: 1 });
    expect(await readNoteRow(db, NOTE_ID)).toEqual(before);
    expect(await tableCount(db, 'schedules')).toBe(0);
  });

  it('does not change NOTE tombstone behaviour and does not delete the schedule', async () => {
    await seedTwoSchedules();

    await applyPage([tombstoneChange({ changeId: 't1', noteId: NOTE_ID })]);

    expect((await readNoteRow(db, NOTE_ID))?.lifecycle).toBe('TOMBSTONED');
    expect(await readScheduleByNote(db.driver, NOTE_ID)).not.toBeNull();
    await expectScheduleInvariant();
  });
});

describe('NOTE_UPSERT и schedules (E7-S2, AC4)', () => {
  it('creates the schedule from Note.schedule and deletes it when the note says null', async () => {
    await applyPage([
      noteUpsertChange({
        changeId: 'n1',
        noteId: NOTE_ID,
        version: 1,
        extra: { schedule: scheduleFixture() },
      }),
      occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14' }),
    ]);

    expect(await readScheduleByNote(db.driver, NOTE_ID)).toMatchObject({ generation: 1 });
    await expectScheduleInvariant();

    await applyPage([
      noteUpsertChange({
        changeId: 'n2',
        noteId: NOTE_ID,
        version: 2,
        extra: { schedule: null },
      }),
    ]);

    // Расписание и его даты уходят вместе: дата без расписания не бывает (AC4).
    expect(await readScheduleByNote(db.driver, NOTE_ID)).toBeNull();
    expect(await tableCount(db, 'occurrences')).toBe(0);
    expect(await readRawSchedule(NOTE_ID)).toBeNull();
    await expectScheduleInvariant();
  });

  it('treats an absent schedule field as "no schedule" (the same meaning as null)', async () => {
    await applyPage([
      noteUpsertChange({
        changeId: 'n1',
        noteId: NOTE_ID,
        version: 1,
        extra: { schedule: scheduleFixture() },
      }),
    ]);
    await applyPage([noteUpsertChange({ changeId: 'n2', noteId: NOTE_ID, version: 2 })]);

    expect(await readScheduleByNote(db.driver, NOTE_ID)).toBeNull();
    await expectScheduleInvariant();
  });

  it('never lets a stale NOTE_UPSERT delete a newer schedule', async () => {
    await applyPage([
      noteUpsertChange({ changeId: 'n1', noteId: NOTE_ID, version: 3 }),
      scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID, generation: 2 }),
    ]);

    const result = await applyPage([
      noteUpsertChange({ changeId: 'n2', noteId: NOTE_ID, version: 2 }),
    ]);

    expect(result).toMatchObject({ applied: 0, ignored: 1 });
    expect(await readScheduleByNote(db.driver, NOTE_ID)).toMatchObject({ generation: 2 });
    await expectScheduleInvariant();
  });

  it('holds the invariant on a series of pages with both writers', async () => {
    const pages: readonly (readonly SyncChange[])[] = [
      [
        noteUpsertChange({
          changeId: 'n1',
          noteId: NOTE_ID,
          version: 1,
          extra: { schedule: scheduleFixture({ generation: 1 }) },
        }),
      ],
      [scheduleUpsertChange({ changeId: 's2', noteId: NOTE_ID, generation: 2 })],
      [
        noteUpsertChange({
          changeId: 'n2',
          noteId: NOTE_ID,
          version: 2,
          extra: { schedule: scheduleFixture({ generation: 2 }) },
        }),
        occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14' }),
      ],
      [tombstoneChange({ changeId: 't1', noteId: SCHEDULE_ID, entityType: 'SCHEDULE' })],
      [
        noteUpsertChange({
          changeId: 'n3',
          noteId: NOTE_ID,
          version: 3,
          extra: { schedule: scheduleFixture({ generation: 3, startDate: '2026-12-01' }) },
        }),
      ],
    ];

    for (const page of pages) {
      await applyPage(page);
      await expectScheduleInvariant();
    }
  });
});

describe('одна транзакция с новыми видами (E7-S2, AC5)', () => {
  it('rolls back notes, schedules, occurrences and the cursor when a change fails', async () => {
    const probe = recordingDriver(db.driver, {
      failOn: (sql) => sql.includes('INSERT INTO occurrences'),
    });

    await expect(
      applyPage(
        [
          noteUpsertChange({ changeId: 'n1', noteId: NOTE_ID, version: 1 }),
          scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID }),
          occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14' }),
        ],
        { driver: probe.driver },
      ),
    ).rejects.toThrow('Injected failure');

    // Изменения до отказа были записаны и откатились вместе с курсором: частично
    // применённой страницы не существует (AC5).
    expect(probe.statements.some((sql) => sql.includes('INSERT INTO notes'))).toBe(true);
    expect(probe.statements.some((sql) => sql.includes('INSERT INTO schedules'))).toBe(true);
    expect(probe.transactions).toBe(1);

    expect(await readNoteRows(db)).toHaveLength(0);
    expect(await tableCount(db, 'schedules')).toBe(0);
    expect(await tableCount(db, 'occurrences')).toBe(0);
    expect(await readSyncState(db.driver, TEST_USER_ID)).toMatchObject({
      cursor: null,
      watermark: null,
    });
  });

  it('rolls back the new kinds when the cursor cannot be written (AC5)', async () => {
    const probe = recordingDriver(db.driver, {
      failOn: (sql) => sql.includes('INSERT INTO sync_state'),
    });

    await expect(
      applyPage(
        [
          scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID }),
          occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14' }),
        ],
        { driver: probe.driver },
      ),
    ).rejects.toThrow('Injected failure');

    // Курсор — последняя строка транзакции: его падение откатывает и изменения.
    expect(probe.statements.some((sql) => sql.includes('INSERT INTO occurrences'))).toBe(true);
    expect(await tableCount(db, 'schedules')).toBe(0);
    expect(await tableCount(db, 'occurrences')).toBe(0);
    expect(await readSyncState(db.driver, TEST_USER_ID)).toMatchObject({ cursor: null });
  });

  it('applies changes in page order and writes the cursor last, in one transaction', async () => {
    const probe = recordingDriver(db.driver);

    const result = await applyPage(
      [
        scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID }),
        occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14' }),
      ],
      { driver: probe.driver },
    );

    expect(result).toMatchObject({ applied: 2 });

    const scheduleIndex = probe.statements.findIndex((sql) =>
      sql.includes('INSERT INTO schedules'),
    );
    const occurrenceIndex = probe.statements.findIndex((sql) =>
      sql.includes('INSERT INTO occurrences'),
    );
    const cursorIndex = probe.statements.findIndex((sql) =>
      sql.includes('INSERT INTO sync_state'),
    );

    expect(scheduleIndex).toBeGreaterThanOrEqual(0);
    expect(occurrenceIndex).toBeGreaterThan(scheduleIndex);
    expect(cursorIndex).toBeGreaterThan(occurrenceIndex);
    expect(probe.transactions).toBe(1);
  });

  it('gives a repeated delivery of the same page zero changes', async () => {
    const page = [
      noteUpsertChange({ changeId: 'n1', noteId: NOTE_ID, version: 1 }),
      scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID }),
      occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14' }),
    ];

    await applyPage(page);
    const scheduleBefore = await readScheduleByNote(db.driver, NOTE_ID);
    const noteBefore = await readNoteRow(db, NOTE_ID);

    const second = await applyPage(page, { nextCursor: 'cursor-2' });

    // Guard по версии, а не таблица `change_id`: строка заметки не пишется,
    // расписание и occurrence — тоже (AC5).
    expect(second).toMatchObject({ applied: 0, ignored: 3 });
    expect(await readScheduleByNote(db.driver, NOTE_ID)).toEqual(scheduleBefore);
    expect(await readNoteRow(db, NOTE_ID)).toEqual(noteBefore);
    expect(await tableCount(db, 'occurrences')).toBe(1);
  });
});

describe('fence и остановленный workspace для новых видов (E7-S2, AC1/AC2)', () => {
  it('does not apply a schedule of a workspace whose access was revoked in the same page', async () => {
    // Заметка уже в проекции: барьер собирает её id до транзакции и вычищает
    // вместе с контентом, поэтому расписание после барьера относится к
    // отозванному доступу, хотя `notes` к этому моменту уже нет (AC8).
    await seedTitledNote(NOTE_ID);

    const result = await applyPage(
      [
        noteUpsertChange({ changeId: 'n1', noteId: NOTE_ID, version: 2 }),
        accessRevokedChange({ changeId: 'b1' }),
        scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID }),
        occurrenceUpsertChange({ changeId: 'o1', localDate: '2026-11-14' }),
      ],
      { authorizationGeneration: 2 },
    );

    // Workspace расписания выводится из `notes` по `noteId`, а после вычищения —
    // из набора заметок, которые барьер удалил этой страницей.
    expect(result).toMatchObject({ applied: 0, fenced: 3 });
    expect(await tableCount(db, 'schedules')).toBe(0);
    expect(await tableCount(db, 'occurrences')).toBe(0);
    expect(await readNoteRows(db)).toHaveLength(0);
  });

  it('skips a schedule of a stopped workspace without touching its data', async () => {
    await applyPage([noteUpsertChange({ changeId: 'n1', noteId: NOTE_ID, version: 1 })]);

    const result = await applyPage([
      workspaceLifecycleChange({ changeId: 'w1', lifecycle: 'DELETING' }),
      scheduleUpsertChange({ changeId: 's1', noteId: NOTE_ID }),
    ]);

    expect(result).toMatchObject({ classified: 1, skipped: 1, applied: 0 });
    expect(await tableCount(db, 'schedules')).toBe(0);
  });
});

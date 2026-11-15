import { afterEach, describe, expect, it } from 'vitest';

import type { ScheduleValue } from '@/shared/api';
import { fenceNotes, resetFenceForTests } from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';
import {
  appliedResult,
  conflictResult,
  metadataConflict,
  openPersistentDatabase,
  openPushFixture,
  pushResponse,
  rejectedResult,
  tableCount,
  type PersistentDatabase,
  type PushFixture,
} from '@/shared/lib/sync/__tests__/pushSupport';
import { openTestDatabase } from '@/test/database';

import {
  deleteSchedule,
  putSchedule,
  readScheduleIntent,
  SCHEDULE_ERROR_CODES,
  ScheduleError,
} from '..';
import {
  enqueueCommand,
  markApplied,
  markInFlight,
  markParked,
  markResolved,
  OUTBOX_STATE,
  readCommand,
  recoverInFlight,
  type OutboxCommand,
} from '../outbox';
import {
  scheduleValue,
  TEST_SCHEDULE_ID,
  TEST_SCHEDULE_ID_2,
} from '../outbox/__tests__/support';

/**
 * Команды расписания (E7-S3, AC1–AC7; AD-21, AD-24, AD-29, AD-30, AD-31, AD-38).
 *
 * Что доказывается на настоящей SQLite и `FakeTransport` (без сети, NFR2):
 * - `PUT_SCHEDULE`/`DELETE_SCHEDULE` собираются движком из проекции: `noteBaseVersion`
 *   снимается с `notes.version`, `baseSchedule` — подтверждённое расписание или `null`;
 * - байты сериализуются один раз и не меняются ни при рестарте, ни при ретрае;
 * - коалесценция заменяет только неотправленное намерение о расписании и не
 *   трогает `DELETE_NOTE` той же заметки;
 * - `APPLIED`/`duplicate`/`COMMAND_ID_REUSED`/`CONFLICT` дают ровно те
 *   durable-последствия, которые названы в AC, а проекция не пишется;
 * - отказы типизированы: `SCHEDULE_NOTE_NOT_READY`, `SCHEDULE_INVALID_VALUE`,
 *   `ACCESS_REVOKED`.
 *
 * В утверждениях нет текста, `recurrence` и payload как контента: только
 * идентификаторы, состояния, версии и число строк (AD-39).
 */

const NOTE_ID = '01JNOTE-SCHEDULE';
const OTHER_NOTE_ID = '01JNOTE-SCHEDULE-OTHER';
const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const NOTE_TYPE = 'TEXT';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
  resetFenceForTests();
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Строка проекции заметки: только то, что читает движок (версия и lifecycle). */
async function insertNote(
  database: Db,
  options: { readonly id?: string; readonly version?: number; readonly lifecycle?: string } = {},
): Promise<void> {
  await database.driver.run(
    `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      options.id ?? NOTE_ID,
      WORKSPACE_ID,
      null,
      NOTE_TYPE,
      options.lifecycle ?? 'READY',
      1,
      options.version ?? 1,
      JSON.stringify({ id: options.id ?? NOTE_ID, type: NOTE_TYPE }),
      '2026-11-15T00:00:00.000Z',
    ],
  );
}

/** Подтверждённое расписание: его пишет только pull (AD-24), в тесте — прямым SQL. */
async function insertSchedule(
  database: Db,
  options: {
    readonly id?: string;
    readonly noteId?: string;
    readonly generation?: number;
    readonly startDate?: string;
    readonly timezone?: string;
    readonly recurrence?: string | null;
  } = {},
): Promise<void> {
  await database.driver.run(
    `INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      options.id ?? TEST_SCHEDULE_ID,
      options.noteId ?? NOTE_ID,
      options.generation ?? 1,
      options.startDate ?? '2026-11-20',
      options.timezone ?? 'Europe/Warsaw',
      options.recurrence ?? null,
    ],
  );
}

/** Вход `putSchedule`: заметка плюс значение расписания. */
function putInput(
  overrides: Partial<ScheduleValue> = {},
  noteId: string = NOTE_ID,
): { readonly noteId: string; readonly schedule: ScheduleValue } {
  return { noteId, schedule: scheduleValue(overrides) };
}

/** Типизированный отказ движка расписания. */
async function rejectionOf(run: () => Promise<unknown>): Promise<ScheduleError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(ScheduleError);

    return error as ScheduleError;
  }

  throw new Error('Expected the schedule call to reject');
}

/** Число строк `schedules`: таблица проекции пишется только подтверждением. */
async function scheduleRows(database: Db): Promise<number> {
  const rows = await database.driver.getAll<{ total: number }>(
    'SELECT COUNT(*) AS total FROM schedules',
  );

  return rows[0]?.total ?? 0;
}

describe('putSchedule: байты и версия из проекции (AC1)', () => {
  it('stores a canonical PutScheduleCommand with baseSchedule null on create', async () => {
    const database = await openDatabase();
    await insertNote(database, { version: 4 });

    const result = await putSchedule(database.driver, putInput());

    expect(result.replaced).toBe(0);
    expect(result.command.type).toBe('PUT_SCHEDULE');
    expect(result.command.entityId).toBe(NOTE_ID);
    expect(result.command.state).toBe(OUTBOX_STATE.pending);
    expect(result.command.attempts).toBe(0);
    expect(JSON.parse(result.command.payloadJson)).toEqual({
      commandId: result.command.commandId,
      type: 'PUT_SCHEDULE',
      noteId: NOTE_ID,
      noteBaseVersion: 4,
      baseSchedule: null,
      schedule: scheduleValue(),
    });

    // Проекция не тронута: команда — намерение, а `schedules` пишет только pull (AD-24).
    expect(await scheduleRows(database)).toBe(0);
  });

  it('uses the confirmed schedule as baseSchedule and keeps its id on replacement', async () => {
    const database = await openDatabase();
    await insertNote(database, { version: 7 });
    await insertSchedule(database);

    const result = await putSchedule(
      database.driver,
      putInput({ startDate: '2026-12-01', timezone: 'UTC' }),
    );
    const payload = JSON.parse(result.command.payloadJson) as {
      readonly noteBaseVersion: number;
      readonly baseSchedule: ScheduleValue | null;
      readonly schedule: ScheduleValue;
    };

    expect(payload.noteBaseVersion).toBe(7);
    expect(payload.baseSchedule).toEqual({
      id: TEST_SCHEDULE_ID,
      startDate: '2026-11-20',
      timezone: 'Europe/Warsaw',
      recurrence: null,
    });
    expect(payload.schedule.id).toBe(TEST_SCHEDULE_ID);
    expect(payload.schedule.startDate).toBe('2026-12-01');
  });

  it('refuses a replacement whose schedule id differs from the confirmed one', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertSchedule(database);

    const failure = await rejectionOf(() =>
      putSchedule(database.driver, putInput({ id: TEST_SCHEDULE_ID_2 })),
    );

    expect(failure.code).toBe(SCHEDULE_ERROR_CODES.invalidValue);
    expect(await tableCount(database, 'outbox')).toBe(0);
  });

  it('refuses a note that is not in the projection yet (AC1)', async () => {
    const database = await openDatabase();

    const failure = await rejectionOf(() => putSchedule(database.driver, putInput()));

    expect(failure.code).toBe(SCHEDULE_ERROR_CODES.noteNotReady);
    expect(await tableCount(database, 'outbox')).toBe(0);
  });

  it.each(['TOMBSTONED', 'PURGING', 'PURGED'])(
    'refuses a note whose lifecycle is %s (AC7)',
    async (lifecycle) => {
      const database = await openDatabase();
      await insertNote(database, { lifecycle });

      const failure = await rejectionOf(() => putSchedule(database.driver, putInput()));

      expect(failure.code).toBe(SCHEDULE_ERROR_CODES.noteNotReady);
      expect(await tableCount(database, 'outbox')).toBe(0);
    },
  );

  it('refuses a fenced note with the existing ACCESS_REVOKED (AC7)', async () => {
    const database = await openDatabase();
    await insertNote(database);
    fenceNotes([NOTE_ID], WORKSPACE_ID);

    await expect(putSchedule(database.driver, putInput())).rejects.toMatchObject({
      code: 'ACCESS_REVOKED',
    });
    expect(await tableCount(database, 'outbox')).toBe(0);
  });

  it.each([
    ['id', { id: 'not-a-ulid' }],
    ['id', { id: TEST_SCHEDULE_ID.toLowerCase() }],
    ['startDate', { startDate: '14.11.2026' }],
    ['startDate', { startDate: '2026-11-14T00:00:00Z' }],
    ['timezone', { timezone: '' }],
    ['timezone', { timezone: 'x'.repeat(65) }],
    ['recurrence', { recurrence: { frequency: 'YEARLY', interval: 1 } as never }],
    ['recurrence', { recurrence: { frequency: 'DAILY', interval: 0 } as never }],
    ['recurrence', { recurrence: { frequency: 'DAILY', interval: 366 } as never }],
    ['recurrence', { recurrence: { frequency: 'WEEKLY', interval: 1 } as never }],
    ['recurrence', { recurrence: { frequency: 'WEEKLY', interval: 1, weekdays: [] } as never }],
    ['recurrence', { recurrence: { frequency: 'DAILY', interval: 1, weekdays: ['MO'] } as never }],
    ['recurrence', { recurrence: { frequency: 'DAILY', interval: 1, end: { count: 0 } } as never }],
    ['recurrence', { recurrence: { frequency: 'DAILY', interval: 1, end: { count: 10_001 } } as never }],
    ['recurrence', { recurrence: { frequency: 'DAILY', interval: 1, end: { count: 3, untilDate: '2026-12-01' } } as never }],
    ['recurrence', { recurrence: { frequency: 'DAILY', interval: 1, end: { untilDate: '01.12.2026' } } as never }],
  ] as const)('refuses invalid %s without writing a command (AC1)', async (_field, overrides) => {
    const database = await openDatabase();
    await insertNote(database);

    const failure = await rejectionOf(() =>
      putSchedule(database.driver, putInput(overrides as Partial<ScheduleValue>)),
    );

    expect(failure.code).toBe(SCHEDULE_ERROR_CODES.invalidValue);
    expect(await tableCount(database, 'outbox')).toBe(0);
  });

  it('keeps the valid recurrence form unchanged (AD-14)', async () => {
    const database = await openDatabase();
    await insertNote(database);
    const recurrence: NonNullable<ScheduleValue['recurrence']> = {
      frequency: 'WEEKLY',
      interval: 2,
      weekdays: ['MO', 'FR'],
      end: { untilDate: '2027-01-31' },
    };

    const result = await putSchedule(database.driver, putInput({ recurrence }));

    expect(JSON.parse(result.command.payloadJson).schedule.recurrence).toEqual(recurrence);
  });
});

describe('putSchedule: замена только неотправленного (AC4)', () => {
  it('replaces an unsent PUT with a new ULID and leaves one schedule command', async () => {
    const database = await openDatabase();
    await insertNote(database, { version: 2 });

    const first = await putSchedule(database.driver, putInput());
    const second = await putSchedule(database.driver, putInput({ startDate: '2026-12-05' }));

    expect(second.replaced).toBe(1);
    expect(second.command.commandId).not.toBe(first.command.commandId);
    expect(await readCommand(database.driver, first.command.commandId)).toBeNull();
    expect(await tableCount(database, 'outbox')).toBe(1);
  });

  it('does not replace a DELETE_NOTE of the same note', async () => {
    const database = await openDatabase();
    await insertNote(database, { version: 3 });

    const remove = await enqueueCommand(database.driver, {
      type: 'DELETE_NOTE',
      noteId: NOTE_ID,
      baseVersion: 3,
    });

    await putSchedule(database.driver, putInput());
    const second = await putSchedule(database.driver, putInput({ startDate: '2026-12-06' }));

    expect(second.replaced).toBe(1);
    expect(await readCommand(database.driver, remove.commandId)).toMatchObject({
      type: 'DELETE_NOTE',
      state: OUTBOX_STATE.pending,
    });
    expect(await tableCount(database, 'outbox')).toBe(2);
  });

  it('adds a separate command when the schedule intent already has history', async () => {
    const database = await openDatabase();
    await insertNote(database, { version: 5 });

    const first = await putSchedule(database.driver, putInput());
    await markInFlight(database.driver, [first.command.commandId]);
    await markApplied(database.driver, first.command.commandId);

    const second = await putSchedule(database.driver, putInput({ startDate: '2026-12-07' }));

    expect(second.replaced).toBe(0);
    expect(await readCommand(database.driver, first.command.commandId)).toMatchObject({
      state: OUTBOX_STATE.applied,
      payloadJson: first.command.payloadJson,
    });
    expect(await tableCount(database, 'outbox')).toBe(2);
  });
});

describe('deleteSchedule: удаление без выдуманного поля (AC2)', () => {
  it('stores a DeleteScheduleCommand with noteId and noteBaseVersion', async () => {
    const database = await openDatabase();
    await insertNote(database, { version: 6 });
    await insertSchedule(database);

    const command = await deleteSchedule(database.driver, { noteId: NOTE_ID });

    expect(command).not.toBeNull();
    expect(command?.type).toBe('DELETE_SCHEDULE');
    expect(command?.entityId).toBe(NOTE_ID);
    expect(JSON.parse(command?.payloadJson ?? 'null')).toEqual({
      commandId: command?.commandId,
      type: 'DELETE_SCHEDULE',
      noteId: NOTE_ID,
      noteBaseVersion: 6,
    });
    // Поля «id расписания» нет: контракт его не объявляет.
    expect(command?.payloadJson).not.toContain(TEST_SCHEDULE_ID);
  });

  it('does not create a second DELETE after one is already sent', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertSchedule(database);

    const first = await deleteSchedule(database.driver, { noteId: NOTE_ID });

    if (first === null) {
      throw new Error('expected a DELETE_SCHEDULE command');
    }

    await markInFlight(database.driver, [first.commandId]);
    await markApplied(database.driver, first.commandId);

    const second = await deleteSchedule(database.driver, { noteId: NOTE_ID });

    expect(second?.commandId).toBe(first.commandId);
    expect(await tableCount(database, 'outbox')).toBe(1);
  });

  it('cancels an unsent PUT and sends no phantom DELETE (AC4)', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const put = await putSchedule(database.driver, putInput());

    const result = await deleteSchedule(database.driver, { noteId: NOTE_ID });

    expect(result).toBeNull();
    expect(await readCommand(database.driver, put.command.commandId)).toBeNull();
    expect(await tableCount(database, 'outbox')).toBe(0);
  });

  it('does nothing when there is no confirmed schedule and no unsent PUT', async () => {
    const database = await openDatabase();
    await insertNote(database);

    expect(await deleteSchedule(database.driver, { noteId: NOTE_ID })).toBeNull();
    expect(await tableCount(database, 'outbox')).toBe(0);
  });

  it('refuses a note that is not READY and a fenced note', async () => {
    const database = await openDatabase();
    await insertNote(database, { lifecycle: 'TOMBSTONED' });

    const failure = await rejectionOf(() => deleteSchedule(database.driver, { noteId: NOTE_ID }));
    expect(failure.code).toBe(SCHEDULE_ERROR_CODES.noteNotReady);

    await insertNote(database, { id: OTHER_NOTE_ID });
    fenceNotes([OTHER_NOTE_ID], WORKSPACE_ID);

    await expect(deleteSchedule(database.driver, { noteId: OTHER_NOTE_ID })).rejects.toMatchObject({
      code: 'ACCESS_REVOKED',
    });
  });
});

describe('readScheduleIntent: намерение отдельно от подтверждённого (AC1, AC6)', () => {
  it('returns null before any schedule command and the last intent afterwards', async () => {
    const database = await openDatabase();
    await insertNote(database);

    expect(await readScheduleIntent(database.driver, NOTE_ID)).toBeNull();

    const put = await putSchedule(database.driver, putInput());

    const intent = await readScheduleIntent(database.driver, NOTE_ID);
    expect(intent).toMatchObject({
      commandId: put.command.commandId,
      type: 'PUT_SCHEDULE',
      state: OUTBOX_STATE.pending,
      schedule: scheduleValue(),
    });

    // `APPLIED` остаётся видимым намерением: проекция обновится следующим pull.
    await markInFlight(database.driver, [put.command.commandId]);
    await markApplied(database.driver, put.command.commandId);

    expect(await readScheduleIntent(database.driver, NOTE_ID)).toMatchObject({
      commandId: put.command.commandId,
      state: OUTBOX_STATE.applied,
    });
  });

  it('reports a delete intent with schedule null', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertSchedule(database);

    const remove = await deleteSchedule(database.driver, { noteId: NOTE_ID });

    expect(await readScheduleIntent(database.driver, NOTE_ID)).toEqual({
      commandId: remove?.commandId,
      type: 'DELETE_SCHEDULE',
      state: OUTBOX_STATE.pending,
      schedule: null,
    });
  });

  it('ignores other intents of the same note', async () => {
    const database = await openDatabase();
    await insertNote(database);

    await enqueueCommand(database.driver, {
      type: 'DELETE_NOTE',
      noteId: NOTE_ID,
      baseVersion: 1,
    });

    expect(await readScheduleIntent(database.driver, NOTE_ID)).toBeNull();
  });

  it('does not show a resolved conflict as the current intent', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const put = await putSchedule(database.driver, putInput());
    await markInFlight(database.driver, [put.command.commandId]);
    await markParked(
      database.driver,
      put.command.commandId,
      JSON.stringify({ entityId: NOTE_ID, currentVersion: 4, fields: [{ path: 'schedule', base: null, local: null, remote: null }] }),
    );
    await markResolved(database.driver, put.command.commandId);

    // `RESOLVED` — закрытая история: текущего намерения у расписания нет.
    expect(await readScheduleIntent(database.driver, NOTE_ID)).toBeNull();
  });
});

describe('рестарт: IN_FLIGHT → PENDING теми же байтами (AC3)', () => {
  it('keeps the schedule payload byte-for-byte and preserves attempts', async () => {
    let persistent: PersistentDatabase | undefined;

    try {
      persistent = await openPersistentDatabase();
      await insertNote(persistent.db, { version: 2 });

      const put = await putSchedule(persistent.db.driver, putInput());
      await markInFlight(persistent.db.driver, [put.command.commandId]);

      const reopened = await persistent.reopen();
      const recovered = await recoverInFlight(reopened.driver);

      expect(recovered).toBe(1);

      const row = await readCommand(reopened.driver, put.command.commandId);
      expect(row?.state).toBe(OUTBOX_STATE.pending);
      expect(row?.payloadJson).toBe(put.command.payloadJson);
      expect(row?.attempts).toBe(1);
    } finally {
      await persistent?.close();
    }
  });
});

describe('push: APPLIED, duplicate и COMMAND_ID_REUSED (AC3, AC6)', () => {
  let fixture: PushFixture | undefined;

  afterEach(async () => {
    await fixture?.db.close();
    fixture = undefined;
  });

  /** Готовит заметку и ставит расписание штатным движком. */
  async function pushFixtureWithSchedule(): Promise<{
    readonly fixtureValue: PushFixture;
    readonly command: OutboxCommand;
  }> {
    const opened = await openPushFixture();
    fixture = opened;
    await insertNote(opened.db, { version: 2 });

    const put = await putSchedule(opened.db.driver, putInput());

    return { fixtureValue: opened, command: put.command };
  }

  it('APPLIED changes only the outbox and never the projection (AC6)', async () => {
    const { fixtureValue, command } = await pushFixtureWithSchedule();

    fixtureValue.transport.push(pushResponse([appliedResult(command.commandId, NOTE_ID, 3)]));

    const result = await fixtureValue.run();
    expect(result.outcome).toBe('sent');

    expect(await readCommand(fixtureValue.db.driver, command.commandId)).toMatchObject({
      state: OUTBOX_STATE.applied,
      payloadJson: command.payloadJson,
    });
    // Строку `schedules` создаёт только pull (`SCHEDULE_UPSERT`/`NOTE_UPSERT`).
    expect(await scheduleRows(fixtureValue.db)).toBe(0);
    // Даты серии `APPLIED` тоже не пишет: их создаёт только сервер (AD-14, AD-24).
    const occurrences = await fixtureValue.db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM occurrences',
    );
    expect(occurrences[0]?.total ?? 0).toBe(0);
    expect(await tableCount(fixtureValue.db, 'outbox')).toBe(1);
  });

  it('treats duplicate: true as the same terminal outcome without a second request', async () => {
    const { fixtureValue, command } = await pushFixtureWithSchedule();

    fixtureValue.transport.push(
      pushResponse([appliedResult(command.commandId, NOTE_ID, 3, true)]),
    );

    const result = await fixtureValue.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]).toMatchObject({ status: 'APPLIED', duplicate: true, version: 3 });
    expect(fixtureValue.transport.requests).toHaveLength(1);
    expect(await fixtureValue.run()).toEqual({ outcome: 'empty' });
  });

  it('treats COMMAND_ID_REUSED as a terminal rejection without a retry', async () => {
    const { fixtureValue, command } = await pushFixtureWithSchedule();

    fixtureValue.transport.push(
      pushResponse([rejectedResult(command.commandId, 'COMMAND_ID_REUSED', false, 409)]),
    );

    const result = await fixtureValue.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]).toMatchObject({ status: 'REJECTED', code: 'COMMAND_ID_REUSED' });
    expect(fixtureValue.transport.requests).toHaveLength(1);
    expect(fixtureValue.sleeps).toEqual([]);
    expect((await readCommand(fixtureValue.db.driver, command.commandId))?.state).toBe(
      OUTBOX_STATE.rejected,
    );
  });

  it('parks the note branch on CONFLICT and keeps the conflict verbatim (AC5)', async () => {
    const { fixtureValue, command } = await pushFixtureWithSchedule();

    // Другое намерение той же ветки: оно не заменяет расписание, но и не уходит,
    // пока ветка паркована (одна команда на ветку за батч).
    const later = await enqueueCommand(fixtureValue.db.driver, {
      type: 'DELETE_NOTE',
      noteId: NOTE_ID,
      baseVersion: 2,
    });

    const conflict = metadataConflict(NOTE_ID, 9);
    fixtureValue.transport.push(pushResponse([conflictResult(command.commandId, conflict)]));

    const result = await fixtureValue.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    // В батч ушла одна команда ветки — расписание.
    expect(result.results).toHaveLength(1);

    const parked = await readCommand(fixtureValue.db.driver, command.commandId);
    expect(parked?.state).toBe(OUTBOX_STATE.parked);
    expect(JSON.parse(parked?.conflictJson ?? 'null')).toEqual(conflict);

    // Ветка заметки больше не отдаёт команд: следующий проход пуст, вторая
    // команда ветки ждёт резолюции.
    expect(await fixtureValue.run()).toEqual({ outcome: 'empty' });
    expect((await readCommand(fixtureValue.db.driver, later.commandId))?.state).toBe(
      OUTBOX_STATE.pending,
    );
  });
});

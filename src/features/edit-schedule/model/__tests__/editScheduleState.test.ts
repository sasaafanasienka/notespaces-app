import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ScheduleValue } from '@/shared/api';
import { COPY } from '@/shared/config';
import type { Db } from '@/shared/lib/storage';
import { SCHEDULE_ERROR_CODES, ScheduleError } from '@/shared/lib/sync';
import { openTestDatabase } from '@/test/database';

import {
  createAppEditScheduleController,
  createEditScheduleController,
  describeEditScheduleFailure,
  EDIT_SCHEDULE_TEST_IDS,
  EMPTY_EDIT_SCHEDULE_STATE,
  isEditScheduleBusy,
  reduceEditSchedule,
} from '../editScheduleState';

/**
 * Действие «сохранить/убрать расписание» (E7-S5, AC3; AD-21, AD-24, AD-29, AD-38).
 *
 * Что доказывается: второе нажатие во время действия не начинает второе
 * (одна команда на жест); исход и отказ видит экран; на настоящей SQLite
 * `save`/`remove` ставят ровно одну строку расписания в outbox, а повторное
 * сохранение заменяет неотправленную, а не добавляет вторую (AC4 E7-S3).
 *
 * В утверждениях нет значений полей: только состояния, идентификаторы и число
 * строк (AD-39).
 */

const NOTE_ID = '01JNOTE0000000000000000A';
const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const SCHEDULE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

const VALUE: ScheduleValue = {
  id: SCHEDULE_ID,
  startDate: '2026-10-07',
  timezone: 'Europe/Warsaw',
  recurrence: null,
};

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function insertReadyNote(database: Db, lifecycle = 'READY'): Promise<void> {
  await database.driver.run(
    `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [NOTE_ID, WORKSPACE_ID, null, 'TEXT', lifecycle, 1, 1, JSON.stringify({ id: NOTE_ID }), '2026-11-15T00:00:00.000Z'],
  );
}

async function scheduleCommandCount(database: Db): Promise<number> {
  const rows = await database.driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM outbox WHERE type IN ('PUT_SCHEDULE', 'DELETE_SCHEDULE')`,
    [],
  );

  return rows[0]?.total ?? 0;
}

/** Подтверждённое расписание: в приложении его пишет только pull (AD-24). */
async function insertConfirmedSchedule(database: Db): Promise<void> {
  await database.driver.run(
    `INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [SCHEDULE_ID, NOTE_ID, 1, '2026-10-07', 'Europe/Warsaw', null],
  );
}

/** `payload_json` единственной команды расписания, разобранный для утверждений. */
async function readScheduleCommandPayload(database: Db): Promise<Record<string, unknown>> {
  const rows = await database.driver.getAll<{ payload_json: string }>(
    `SELECT payload_json FROM outbox WHERE type = 'PUT_SCHEDULE' ORDER BY rowid LIMIT 1`,
    [],
  );

  return JSON.parse(rows[0]?.payload_json ?? '{}') as Record<string, unknown>;
}

describe('reduceEditSchedule: состояния действия (AC3)', () => {
  it('начинает сохранение и удаление только из спокойного состояния', () => {
    expect(reduceEditSchedule(EMPTY_EDIT_SCHEDULE_STATE, { type: 'save' })).toEqual({
      status: 'saving',
      commandId: null,
      error: null,
    });

    const saving = reduceEditSchedule(EMPTY_EDIT_SCHEDULE_STATE, { type: 'save' });

    expect(reduceEditSchedule(saving, { type: 'save' })).toBe(saving);
    expect(reduceEditSchedule(saving, { type: 'remove' })).toBe(saving);
    expect(isEditScheduleBusy(saving)).toBe(true);
  });

  it('запоминает исход и отказ, сбрасывается явно', () => {
    expect(reduceEditSchedule(EMPTY_EDIT_SCHEDULE_STATE, { type: 'saved', commandId: 'c1' })).toEqual({
      status: 'saved',
      commandId: 'c1',
      error: null,
    });
    expect(reduceEditSchedule(EMPTY_EDIT_SCHEDULE_STATE, { type: 'removed', commandId: null })).toEqual({
      status: 'removed',
      commandId: null,
      error: null,
    });
    expect(reduceEditSchedule(EMPTY_EDIT_SCHEDULE_STATE, { type: 'failed', message: 'm' })).toEqual({
      status: 'error',
      commandId: null,
      error: 'm',
    });
    expect(
      reduceEditSchedule({ status: 'saved', commandId: 'c1', error: null }, { type: 'reset' }),
    ).toBe(EMPTY_EDIT_SCHEDULE_STATE);
  });
});

describe('controller: один жест — одна команда', () => {
  it('второе нажатие во время сохранения не запускает второе', async () => {
    const save = vi.fn(async () => '01K8E9J6DGNQ4X2ZH4T7W3C5YP');
    const onChanged = vi.fn();
    const controller = createEditScheduleController({ save, remove: async () => null, onChanged });

    const [first, second] = await Promise.all([controller.save(VALUE), controller.save(VALUE)]);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(controller.getState()).toEqual({
      status: 'saved',
      commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
      error: null,
    });
  });

  it('отказ движка становится состоянием ошибки с текстом без значений полей', async () => {
    const controller = createEditScheduleController({
      save: async () => {
        throw new ScheduleError(SCHEDULE_ERROR_CODES.noteNotReady, 'note is not READY');
      },
      remove: async () => null,
    });

    expect(await controller.save(VALUE)).toBe(false);

    const state = controller.getState();

    expect(state.status).toBe('error');
    expect(state.error).toContain(COPY.schedule.noteNotReady);
    expect(state.error).not.toContain('2026-10-07');
    expect(state.error).not.toContain('Europe/Warsaw');
  });

  it('удаление идёт тем же путём и перечитывает экран', async () => {
    const remove = vi.fn(async () => '01K8E9J6DGNQ4X2ZH4T7W3C5YQ');
    const onChanged = vi.fn();
    const controller = createEditScheduleController({ save: async () => null, remove, onChanged });

    expect(await controller.remove()).toBe(true);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(controller.getState().status).toBe('removed');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('после dispose действие не начинается', async () => {
    const save = vi.fn(async () => 'c1');
    const controller = createEditScheduleController({ save, remove: async () => null });

    controller.dispose();

    expect(await controller.save(VALUE)).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('describeEditScheduleFailure: типизированный отказ (AD-38, AD-39)', () => {
  it('различает неготовую заметку и значение не по форме', () => {
    expect(
      describeEditScheduleFailure(new ScheduleError(SCHEDULE_ERROR_CODES.noteNotReady, 'x')),
    ).toContain(COPY.schedule.noteNotReady);
    expect(
      describeEditScheduleFailure(new ScheduleError(SCHEDULE_ERROR_CODES.invalidValue, 'x')),
    ).toContain(COPY.schedule.invalidValue);
  });

  it('неизвестное — честное «не удалось», без выдуманного кода', () => {
    expect(describeEditScheduleFailure(new Error('boom'))).toBe(
      COPY.schedule.saveFailed,
    );
    expect(describeEditScheduleFailure(null)).toBe(COPY.schedule.saveFailed);
  });
});

describe('createAppEditScheduleController: одна строка на жест (AC3)', () => {
  it('сохранение ставит одну команду, повторное — заменяет неотправленную', async () => {
    db = await openTestDatabase();

    await insertReadyNote(db);

    const controller = createAppEditScheduleController({
      noteId: NOTE_ID,
      openDatabase: async () => {
        if (db === undefined) throw new Error('db is closed');

        return db;
      },
    });

    expect(await controller.save(VALUE)).toBe(true);
    expect(await scheduleCommandCount(db)).toBe(1);

    // Создание: базы нет, `id` — тот новый ULID, который собрала сущность.
    const created = await readScheduleCommandPayload(db);

    expect(created['baseSchedule']).toBeNull();
    expect((created['schedule'] as Record<string, unknown>)['id']).toBe(SCHEDULE_ID);
    expect((created['schedule'] as Record<string, unknown>)['recurrence']).toBeNull();

    // Второе сохранение до отправки: AC4 E7-S3 велит заменить неотправленное.
    expect(await controller.save({ ...VALUE, startDate: '2026-10-08' })).toBe(true);
    expect(await scheduleCommandCount(db)).toBe(1);
  });

  it('замена идёт против подтверждённого расписания из проекции', async () => {
    db = await openTestDatabase();

    await insertReadyNote(db);
    await insertConfirmedSchedule(db);

    const controller = createAppEditScheduleController({
      noteId: NOTE_ID,
      openDatabase: async () => {
        if (db === undefined) throw new Error('db is closed');

        return db;
      },
    });

    expect(await controller.save({ ...VALUE, startDate: '2026-10-08' })).toBe(true);
    expect(await scheduleCommandCount(db)).toBe(1);

    const payload = await readScheduleCommandPayload(db);

    // `baseSchedule` — подтверждённое значение из `schedules`, а не с экрана:
    // версия и база принадлежат проекции (AD-21).
    expect((payload['baseSchedule'] as Record<string, unknown>)['id']).toBe(SCHEDULE_ID);
    expect((payload['baseSchedule'] as Record<string, unknown>)['startDate']).toBe('2026-10-07');
    expect(payload['noteBaseVersion']).toBe(1);
  });

  it('удаление подтверждённого расписания ставит ровно одну команду', async () => {
    db = await openTestDatabase();

    await insertReadyNote(db);
    await insertConfirmedSchedule(db);

    const controller = createAppEditScheduleController({
      noteId: NOTE_ID,
      openDatabase: async () => {
        if (db === undefined) throw new Error('db is closed');

        return db;
      },
    });

    expect(await controller.remove()).toBe(true);
    expect(await scheduleCommandCount(db)).toBe(1);

    const rows = await db.driver.getAll<{ type: string }>(
      `SELECT type FROM outbox WHERE type IN ('PUT_SCHEDULE', 'DELETE_SCHEDULE')`,
      [],
    );

    expect(rows).toEqual([{ type: 'DELETE_SCHEDULE' }]);
    // Второе удаление не создаёт вторую строку (E7-S3: идемпотентность).
    expect(await controller.remove()).toBe(true);
    expect(await scheduleCommandCount(db)).toBe(1);
  });

  it('удаление при отсутствии подтверждённого расписания не ставит команду', async () => {
    db = await openTestDatabase();

    await insertReadyNote(db);

    const controller = createAppEditScheduleController({
      noteId: NOTE_ID,
      openDatabase: async () => {
        if (db === undefined) throw new Error('db is closed');

        return db;
      },
    });

    expect(await controller.remove()).toBe(true);
    expect(await scheduleCommandCount(db)).toBe(0);
    expect(controller.getState().commandId).toBeNull();
  });

  it('у неготовой заметки сохранение не ставит команду и объясняет причину', async () => {
    db = await openTestDatabase();

    await insertReadyNote(db, 'TOMBSTONED');

    const controller = createAppEditScheduleController({
      noteId: NOTE_ID,
      openDatabase: async () => {
        if (db === undefined) throw new Error('db is closed');

        return db;
      },
    });

    expect(await controller.save(VALUE)).toBe(false);
    expect(await scheduleCommandCount(db)).toBe(0);
    expect(controller.getState().error).not.toBeNull();
  });
});

describe('testID действий', () => {
  it('объявлены один раз и совпадают с AC5', () => {
    expect(EDIT_SCHEDULE_TEST_IDS).toEqual({
      create: 'schedule-create',
      edit: 'schedule-edit',
      save: 'schedule-save',
      remove: 'schedule-delete',
    });
  });
});

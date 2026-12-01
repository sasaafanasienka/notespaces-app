/**
 * Читатель целей автодогрузки календаря на настоящем SQLite (CAP-5; AD-14, AD-38,
 * AD-40, AD-51).
 *
 * Доказывается то, чего не видно по чистой модели: какие именно строки
 * расписаний пересекают окно, как сравниваются границы и что терминальный цикл
 * заметок в список не попадает. Ни одна дата серии здесь не вычисляется —
 * проверяется выбор строк.
 *
 * В утверждениях нет содержимого заметок: только идентификаторы и даты-строки
 * (AD-39), а признак повтора проверяется тем, попала ли заметка в список.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '../../db/driver';
import { listCalendarScheduleTargets } from '../schedulesRepository';
import { openTestDatabase } from '@/test/database';

const WORKSPACE_ID = '01JWORKSPACE00000000000001';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

async function insertNote(
  database: Db,
  noteId: string,
  lifecycle = 'READY',
): Promise<void> {
  await database.driver.run(
    `INSERT INTO notes (
      id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      noteId,
      WORKSPACE_ID,
      noteId,
      'NOTE',
      lifecycle,
      1,
      1,
      JSON.stringify({ id: noteId }),
      '2026-12-01T00:00:00Z',
    ],
  );
}

interface ScheduleInsert {
  readonly noteId: string;
  readonly startDate: string;
  /** `null` — одноразовое расписание: контракт различает случаи именно `null`. */
  readonly recurrence?: string | null;
}

async function insertSchedule(database: Db, overrides: ScheduleInsert): Promise<void> {
  await database.driver.run(
    `INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      `01JSCHEDULE-${overrides.noteId}`,
      overrides.noteId,
      1,
      overrides.startDate,
      'Europe/Warsaw',
      overrides.recurrence === undefined
        ? JSON.stringify({ frequency: 'WEEKLY', interval: 1, weekdays: ['MO'] })
        : overrides.recurrence,
    ],
  );
}

describe('listCalendarScheduleTargets: пересечение с окном (CAP-5)', () => {
  it('повторяющееся расписание пересекает любое окно после начала серии', async () => {
    const database = await openDatabase();

    await insertNote(database, 'note-before');
    await insertNote(database, 'note-inside');
    await insertNote(database, 'note-after');
    // Начало серии до окна: серия продолжается, поэтому даты в окне возможны.
    await insertSchedule(database, { noteId: 'note-before', startDate: '2026-11-01' });
    await insertSchedule(database, { noteId: 'note-inside', startDate: '2026-12-03' });
    // Начало серии после окна: дат в окне быть не может.
    await insertSchedule(database, { noteId: 'note-after', startDate: '2027-01-10' });

    const targets = await listCalendarScheduleTargets(
      database.driver,
      '2026-12-01',
      '2026-12-07',
    );

    expect(targets.map((target) => target.noteId)).toEqual(['note-before', 'note-inside']);
  });

  it('одноразовое расписание попадает только внутрь окна, границы включительны', async () => {
    const database = await openDatabase();

    for (const noteId of ['note-from', 'note-middle', 'note-to', 'note-before', 'note-after']) {
      await insertNote(database, noteId);
    }

    await insertSchedule(database, { noteId: 'note-from', startDate: '2026-12-01', recurrence: null });
    await insertSchedule(database, { noteId: 'note-middle', startDate: '2026-12-04', recurrence: null });
    await insertSchedule(database, { noteId: 'note-to', startDate: '2026-12-07', recurrence: null });
    await insertSchedule(database, { noteId: 'note-before', startDate: '2026-11-30', recurrence: null });
    await insertSchedule(database, { noteId: 'note-after', startDate: '2026-12-08', recurrence: null });

    const targets = await listCalendarScheduleTargets(
      database.driver,
      '2026-12-01',
      '2026-12-07',
    );

    expect(targets.map((target) => target.noteId)).toEqual([
      'note-from',
      'note-middle',
      'note-to',
    ]);
  });

  it('не спрашивает TOMBSTONED, PURGING и PURGED, а незнакомый цикл спрашивает', async () => {
    const database = await openDatabase();

    for (const [noteId, lifecycle] of [
      ['note-ready', 'READY'],
      ['note-tomb', 'TOMBSTONED'],
      ['note-purging', 'PURGING'],
      ['note-purged', 'PURGED'],
      ['note-unknown', 'ARCHIVED'],
    ] as const) {
      await insertNote(database, noteId, lifecycle);
      await insertSchedule(database, { noteId, startDate: '2026-12-03' });
    }

    const targets = await listCalendarScheduleTargets(
      database.driver,
      '2026-12-01',
      '2026-12-07',
    );

    expect(targets.map((target) => target.noteId)).toEqual(['note-ready', 'note-unknown']);
  });

  it('порядок — по заметке, поэтому повторное открытие не переставляет запросы', async () => {
    const database = await openDatabase();

    for (const noteId of ['note-b', 'note-a']) {
      await insertNote(database, noteId);
      await insertSchedule(database, { noteId, startDate: '2026-12-02' });
    }

    const targets = await listCalendarScheduleTargets(
      database.driver,
      '2026-12-01',
      '2026-12-07',
    );

    expect(targets.map((target) => target.noteId)).toEqual(['note-a', 'note-b']);
  });

  it('заметка без расписания не попадает в список: у неё нет даты', async () => {
    const database = await openDatabase();

    await insertNote(database, 'note-no-schedule');

    expect(
      await listCalendarScheduleTargets(database.driver, '2026-12-01', '2026-12-07'),
    ).toEqual([]);
  });

  it('обратный диапазон — пусто, а не ошибка, и для повторяющегося тоже', async () => {
    const database = await openDatabase();

    await insertNote(database, 'note-one-time');
    await insertNote(database, 'note-recurring');
    await insertSchedule(database, {
      noteId: 'note-one-time',
      startDate: '2026-12-03',
      recurrence: null,
    });
    // Повторяющееся расписание с началом до `to` — ровно та строка, которую
    // условие пересечения вернуло бы в перевёрнутое окно.
    await insertSchedule(database, { noteId: 'note-recurring', startDate: '2026-11-01' });

    expect(
      await listCalendarScheduleTargets(database.driver, '2026-12-07', '2026-12-01'),
    ).toEqual([]);
  });

  it('схема не изменилась: второго индекса по расписаниям нет', async () => {
    const database = await openDatabase();

    const indexes = await database.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'schedules'",
    );

    const declared = indexes
      .map((row) => row.name)
      .filter((name) => !name.startsWith('sqlite_'));

    expect(declared).toEqual(['idx_schedules_note']);
  });
});

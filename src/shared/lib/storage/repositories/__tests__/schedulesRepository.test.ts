/**
 * Тесты репозитория расписаний на настоящем SQLite (E7-S1, AC3, AC5; E7-S2, AC1).
 *
 * Читающие тесты пишут строки SQL напрямую: проверяется ровно то, что принадлежит
 * чтению — форма `Schedule` контракта, `recurrence` (`Recurrence | null`) без
 * нормализации и `startDate`, который не переезжает. Тесты писателей (E7-S2)
 * зовут `upsertSchedule`/удаления через `withExclusiveTransaction`: guard по
 * `generation` и объём удаления — их обязанность, а не деталь SQL.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Schedule } from '@/shared/api';
import * as storageApi from '../../index';
import type { Db, SqlDriver } from '../../db/driver';
import { openTestDatabase } from '@/test/database';

import {
  deleteScheduleById,
  deleteScheduleByNote,
  deleteSchedulesByWorkspace,
  readScheduleById,
  readScheduleByNote,
  toSchedule,
  upsertSchedule,
  type ScheduleRow,
} from '../schedulesRepository';

const NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const OTHER_NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const SCHEDULE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5Z1';
const START_DATE = '2026-10-25';
const TIMEZONE = 'Pacific/Kiritimati';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

interface ScheduleInsert {
  readonly id?: string;
  readonly noteId?: string;
  readonly generation?: number;
  readonly startDate?: string;
  readonly timezone?: string;
  readonly recurrence?: string | null;
}

async function insertSchedule(
  database: Db,
  overrides: ScheduleInsert = {},
): Promise<void> {
  await insertScheduleRow(database.driver, overrides);
}

/** Вставка в переданный драйвер: тот же SQL, но и внутри транзакции тоже. */
async function insertScheduleRow(
  driver: SqlDriver,
  overrides: ScheduleInsert = {},
): Promise<void> {
  await driver.run(
    `INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      overrides.id ?? SCHEDULE_ID,
      overrides.noteId ?? NOTE_ID,
      overrides.generation ?? 1,
      overrides.startDate ?? START_DATE,
      overrides.timezone ?? TIMEZONE,
      overrides.recurrence ?? null,
    ],
  );
}

describe('readScheduleByNote: форма Schedule контракта (AC5)', () => {
  it('returns null when the note has no schedule', async () => {
    const database = await openDatabase();

    await expect(readScheduleByNote(database.driver, NOTE_ID)).resolves.toBeNull();
  });

  it('returns the schedule with the six contract fields and nothing else', async () => {
    const database = await openDatabase();

    await insertSchedule(database, {
      generation: 3,
      recurrence: JSON.stringify({
        frequency: 'WEEKLY',
        interval: 2,
        weekdays: ['MO'],
        end: { count: 4 },
      }),
    });

    const schedule = await readScheduleByNote(database.driver, NOTE_ID);

    expect(schedule).toEqual({
      id: SCHEDULE_ID,
      noteId: NOTE_ID,
      generation: 3,
      startDate: START_DATE,
      timezone: TIMEZONE,
      recurrence: {
        frequency: 'WEEKLY',
        interval: 2,
        weekdays: ['MO'],
        end: { count: 4 },
      },
    });
    // Второй копии формы нет: ключей ровно столько, сколько объявляет контракт.
    expect(Object.keys(schedule ?? {})).toEqual([
      'id',
      'noteId',
      'generation',
      'startDate',
      'timezone',
      'recurrence',
    ]);
  });

  it('keeps the recurrence object as stored, without normalizing the rule', async () => {
    const database = await openDatabase();

    // Поле, которого эта сборка не знает, обязано доехать до читателя: правило
    // повторения — данные сервера, а не наш enum (AD-14, AD-38).
    const stored = {
      frequency: 'MONTHLY',
      interval: 1,
      end: null,
      monthDayRule: 'KEEP_START_DAY',
      futureField: { nested: true },
    };
    await insertSchedule(database, { recurrence: JSON.stringify(stored) });

    const schedule = await readScheduleByNote(database.driver, NOTE_ID);

    expect(schedule?.recurrence).toEqual(stored);
  });

  it('returns recurrence null for a one-time schedule', async () => {
    const database = await openDatabase();

    await insertSchedule(database, { recurrence: null });

    const schedule = await readScheduleByNote(database.driver, NOTE_ID);

    expect(schedule?.recurrence).toBeNull();
  });

  it('reads the schedule of the requested note only', async () => {
    const database = await openDatabase();

    await insertSchedule(database, { id: 'schedule-a', noteId: NOTE_ID, generation: 1 });
    await insertSchedule(database, { id: 'schedule-b', noteId: OTHER_NOTE_ID, generation: 2 });

    const schedule = await readScheduleByNote(database.driver, OTHER_NOTE_ID);

    expect(schedule?.id).toBe('schedule-b');
    expect(schedule?.noteId).toBe(OTHER_NOTE_ID);
  });

  it('reads the same single row when the store has a newer generation for the note', async () => {
    const database = await openDatabase();

    // У заметки одно расписание: при замене правила сервер сохраняет `id` и
    // повышает `generation` (AD-21). Если хранилище всё же содержит две строки,
    // повторное чтение обязано вернуть ту же — новейшую, а не случайную.
    await insertSchedule(database, { id: 'schedule-old', generation: 1 });
    await insertSchedule(database, { id: 'schedule-new', generation: 2 });

    const first = await readScheduleByNote(database.driver, NOTE_ID);
    const second = await readScheduleByNote(database.driver, NOTE_ID);

    expect(first?.id).toBe('schedule-new');
    expect(second).toEqual(first);
  });

  it('reports a corrupted recurrence instead of pretending the schedule is one-time', async () => {
    const database = await openDatabase();

    await insertSchedule(database, { recurrence: 'not-a-json' });

    await expect(readScheduleByNote(database.driver, NOTE_ID)).rejects.toThrow(
      /Invalid recurrence JSON/,
    );
  });
});

describe('startDate не пересчитывается (AC3, AD-40)', () => {
  it('returns startDate and timezone byte-for-byte under another device time zone', async () => {
    const database = await openDatabase();
    await insertSchedule(database);

    const deviceTimeZone = process.env.TZ;

    try {
      process.env.TZ = 'Europe/Warsaw';
      const fromWarsaw = await readScheduleByNote(database.driver, NOTE_ID);
      process.env.TZ = 'Pacific/Kiritimati';
      const fromKiritimati = await readScheduleByNote(database.driver, NOTE_ID);

      // Побайтовое сравнение: смена таймзоны устройства не двигает ни дату
      // серии, ни её зону.
      for (const schedule of [fromWarsaw, fromKiritimati]) {
        expect(schedule?.startDate).toBe(START_DATE);
        expect(Buffer.from(schedule?.startDate ?? '', 'utf8').equals(
          Buffer.from(START_DATE, 'utf8'),
        )).toBe(true);
        expect(schedule?.timezone).toBe(TIMEZONE);
      }
      expect(fromKiritimati).toEqual(fromWarsaw);
    } finally {
      if (deviceTimeZone === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = deviceTimeZone;
      }
    }
  });

  it('maps a row without touching its date strings', () => {
    const row: ScheduleRow = {
      id: 'schedule-1',
      note_id: NOTE_ID,
      generation: 1,
      start_date: '2027-01-31',
      timezone: TIMEZONE,
      recurrence: null,
    };

    expect(toSchedule(row).startDate).toBe('2027-01-31');
  });
});

describe('публичный API среза (AC7, AD-50)', () => {
  it('exposes the schedule reader through the storage slice', () => {
    expect(typeof storageApi.readScheduleByNote).toBe('function');
  });

  it('exposes the schedule writers and deletions through the storage slice', () => {
    expect(typeof storageApi.upsertSchedule).toBe('function');
    expect(typeof storageApi.deleteScheduleByNote).toBe('function');
    expect(typeof storageApi.deleteScheduleById).toBe('function');
    expect(typeof storageApi.deleteSchedulesByWorkspace).toBe('function');
    expect(typeof storageApi.readScheduleById).toBe('function');
  });
});

/** Расписание контракта с разумными значениями по умолчанию (E7-S2, AC1). */
function scheduleFixture(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: SCHEDULE_ID,
    noteId: NOTE_ID,
    generation: 1,
    startDate: START_DATE,
    timezone: TIMEZONE,
    recurrence: null,
    ...overrides,
  };
}

/** Запускает писателя в эксклюзивной транзакции, как это делает страница pull. */
async function writeSchedule(
  database: Db,
  schedule: Schedule,
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  return database.driver.withExclusiveTransaction((tx) => upsertSchedule(tx, schedule));
}

describe('upsertSchedule: guard по generation (E7-S2, AC1; AD-21)', () => {
  it('creates the row and reports that it did not exist', async () => {
    const database = await openDatabase();

    const outcome = await writeSchedule(database, scheduleFixture());

    expect(outcome).toEqual({ written: true, existed: false });
    expect(await readScheduleByNote(database.driver, NOTE_ID)).toEqual(scheduleFixture());
  });

  it('ignores a delivery with the same or a lower generation', async () => {
    const database = await openDatabase();

    await writeSchedule(database, scheduleFixture({ generation: 4, startDate: '2026-12-01' }));
    const before = await readScheduleByNote(database.driver, NOTE_ID);

    const same = await writeSchedule(database, scheduleFixture({ generation: 4 }));
    const older = await writeSchedule(database, scheduleFixture({ generation: 2 }));

    expect(same).toEqual({ written: false, existed: true });
    expect(older).toEqual({ written: false, existed: true });
    expect(await readScheduleByNote(database.driver, NOTE_ID)).toEqual(before);
  });

  it('updates the row when generation grows and keeps start_date byte-for-byte', async () => {
    const database = await openDatabase();

    await writeSchedule(database, scheduleFixture({ generation: 1 }));
    const outcome = await writeSchedule(
      database,
      scheduleFixture({
        generation: 2,
        startDate: '2027-01-31',
        recurrence: { frequency: 'MONTHLY', interval: 1, end: null },
      }),
    );

    expect(outcome).toEqual({ written: true, existed: true });

    const schedule = await readScheduleByNote(database.driver, NOTE_ID);
    expect(schedule?.generation).toBe(2);
    expect(schedule?.startDate).toBe('2027-01-31');
    expect(schedule?.recurrence).toEqual({ frequency: 'MONTHLY', interval: 1, end: null });

    const rows = await database.driver.getAll<{ start_date: string }>(
      'SELECT start_date FROM schedules',
    );
    expect(rows).toEqual([{ start_date: '2027-01-31' }]);

    // Строка одна: повторная запись нового поколения не плодит дубль для заметки.
    expect(await database.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM schedules',
    )).toEqual([{ total: 1 }]);
  });

  it('replaces a row whose id changed, so the note keeps exactly one schedule', async () => {
    const database = await openDatabase();

    await writeSchedule(database, scheduleFixture({ id: 'schedule-old', generation: 1 }));
    await writeSchedule(database, scheduleFixture({ id: 'schedule-new', generation: 2 }));

    const rows = await database.driver.getAll<{ id: string }>('SELECT id FROM schedules');
    expect(rows).toEqual([{ id: 'schedule-new' }]);
    expect(await readScheduleById(database.driver, 'schedule-old')).toBeNull();
  });
});

describe('удаление расписаний (E7-S2, AC3, AC7)', () => {
  it('deletes the schedule of a note and reports how many rows went away', async () => {
    const database = await openDatabase();
    await insertSchedule(database, { id: SCHEDULE_ID, noteId: NOTE_ID });
    await insertSchedule(database, { id: 'schedule-other', noteId: OTHER_NOTE_ID });

    const removed = await database.driver.withExclusiveTransaction((tx) =>
      deleteScheduleByNote(tx, NOTE_ID),
    );

    expect(removed).toBe(1);
    expect(await readScheduleByNote(database.driver, NOTE_ID)).toBeNull();
    expect(await readScheduleByNote(database.driver, OTHER_NOTE_ID)).not.toBeNull();
  });

  it('deletes by schedule id and is idempotent', async () => {
    const database = await openDatabase();
    await insertSchedule(database, { id: SCHEDULE_ID, noteId: NOTE_ID });

    const first = await database.driver.withExclusiveTransaction((tx) =>
      deleteScheduleById(tx, SCHEDULE_ID),
    );
    const second = await database.driver.withExclusiveTransaction((tx) =>
      deleteScheduleById(tx, SCHEDULE_ID),
    );

    expect(first).toBe(1);
    expect(second).toBe(0);
  });

  it('deletes the schedules of a workspace by its note ids', async () => {
    const database = await openDatabase();
    await insertSchedule(database, { id: 'schedule-a', noteId: NOTE_ID });
    await insertSchedule(database, { id: 'schedule-b', noteId: OTHER_NOTE_ID });

    const removed = await database.driver.withExclusiveTransaction((tx) =>
      deleteSchedulesByWorkspace(tx, [NOTE_ID]),
    );

    expect(removed).toBe(1);
    expect(await readScheduleByNote(database.driver, NOTE_ID)).toBeNull();
    expect(await readScheduleByNote(database.driver, OTHER_NOTE_ID)).not.toBeNull();
  });

  it('deletes more note ids than one parameter chunk allows in a single call', async () => {
    const database = await openDatabase();
    const noteIds = Array.from({ length: 401 }, (_, index) => `01JNOTE-CHUNK-${index}`);

    // Засев — одной эксклюзивной транзакцией: проверяется объём удаления, а не
    // стоимость 401 автокоммита на настоящей SQLite. Под полным параллельным
    // прогоном эти вставки не укладывались в дефолтный лимит теста.
    await database.driver.withExclusiveTransaction(async (tx) => {
      for (const [index, noteId] of noteIds.entries()) {
        await insertScheduleRow(tx, { id: `schedule-chunk-${index}`, noteId });
      }
    });

    const removed = await database.driver.withExclusiveTransaction((tx) =>
      deleteSchedulesByWorkspace(tx, noteIds),
    );

    expect(removed).toBe(401);
    expect(
      await database.driver.getAll<{ total: number }>('SELECT COUNT(*) AS total FROM schedules'),
    ).toEqual([{ total: 0 }]);
  });
});

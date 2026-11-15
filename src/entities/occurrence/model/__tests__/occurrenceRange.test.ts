/**
 * Диапазон occurrence (E7-S6, AC1; AD-14, AD-24, AD-40).
 *
 * Доказывается на настоящей SQLite, без сети: границы включительны, порядок
 * `localDate`, `id`, строки чужой заметки не попадают, `from > to` — пустой
 * список, а не ошибка, а `localDate` возвращается теми же байтами, что лежит в
 * колонке (никакого разбора в `Date` в пути чтения нет).
 *
 * Свой SQL тест не пишет в продакшн-путь: строки засеваются прямым `INSERT` —
 * так же, как это делает подтверждение сервера.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  isRangeReady,
  readOccurrenceRange,
  readStoredRange,
  WHOLE_RANGE,
} from '../occurrenceRange';

const NOTE_ID = '01JNOTE-OCCURRENCE';
const OTHER_NOTE_ID = '01JNOTE-OCCURRENCE-OTHER';
const SCHEDULE_ID = '01JSCHEDULE00000000000000A';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Строка `occurrences` — как её пишет подтверждение сервера (AD-24). */
async function insertOccurrence(
  database: Db,
  localDate: string,
  options: { readonly noteId?: string; readonly idSuffix?: string } = {},
): Promise<void> {
  const noteId = options.noteId ?? NOTE_ID;
  const suffix = options.idSuffix ?? localDate;

  await database.driver.run(
    `INSERT INTO occurrences (
       id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      `occ:v1:${SCHEDULE_ID}:1:${suffix}`,
      noteId,
      SCHEDULE_ID,
      'CHECKLIST',
      'RECURRING',
      localDate,
      'ACTIVE',
      null,
      1,
    ],
  );
}

describe('readOccurrenceRange: границы и порядок (AC1)', () => {
  it('возвращает строки своего noteId за диапазон включительно в порядке localDate', async () => {
    const database = await openDatabase();

    await insertOccurrence(database, '2026-10-15');
    await insertOccurrence(database, '2026-10-01');
    await insertOccurrence(database, '2026-10-31');
    await insertOccurrence(database, '2026-11-01');

    const rows = await readOccurrenceRange(database.driver, NOTE_ID, {
      from: '2026-10-01',
      to: '2026-10-31',
    });

    expect(rows.map((row) => row.localDate)).toEqual([
      '2026-10-01',
      '2026-10-15',
      '2026-10-31',
    ]);
    // Дата — строка как есть, без разбора и форматирования (AD-40).
    expect(rows[0]?.localDate).toBe('2026-10-01');
  });

  it('не отдаёт строки другой заметки', async () => {
    const database = await openDatabase();

    await insertOccurrence(database, '2026-10-05', { noteId: OTHER_NOTE_ID });
    await insertOccurrence(database, '2026-10-06');

    const rows = await readOccurrenceRange(database.driver, NOTE_ID, {
      from: '2026-10-01',
      to: '2026-10-31',
    });

    expect(rows.map((row) => row.localDate)).toEqual(['2026-10-06']);
  });

  it('сравнивает строки: обратный диапазон даёт пусто, а не ошибку', async () => {
    const database = await openDatabase();

    await insertOccurrence(database, '2026-10-10');

    const rows = await readOccurrenceRange(database.driver, NOTE_ID, {
      from: '2026-11-01',
      to: '2026-10-01',
    });

    expect(rows).toEqual([]);
  });

  it('внутри одного дня разрешает строки по id', async () => {
    const database = await openDatabase();

    await insertOccurrence(database, '2026-10-07', { idSuffix: 'b-2026-10-07' });
    await insertOccurrence(database, '2026-10-07', { idSuffix: 'a-2026-10-07' });

    const rows = await readOccurrenceRange(database.driver, NOTE_ID, {
      from: '2026-10-07',
      to: '2026-10-07',
    });

    expect(rows.map((row) => row.id)).toEqual([
      `occ:v1:${SCHEDULE_ID}:1:a-2026-10-07`,
      `occ:v1:${SCHEDULE_ID}:1:b-2026-10-07`,
    ]);
  });
});

describe('readStoredRange: границы прочитанного, а не вычисленные (AC1, AC3)', () => {
  it('берёт первую и последнюю дату сохранённых строк', async () => {
    const database = await openDatabase();

    await insertOccurrence(database, '2026-10-17');
    await insertOccurrence(database, '2026-09-29');
    await insertOccurrence(database, '2026-12-03');

    expect(await readStoredRange(database.driver, NOTE_ID)).toEqual({
      from: '2026-09-29',
      to: '2026-12-03',
    });
  });

  it('без строк отвечает null, а не выдуманным месяцем', async () => {
    const database = await openDatabase();

    expect(await readStoredRange(database.driver, NOTE_ID)).toBeNull();
  });

  it('`WHOLE_RANGE` покрывает весь домен YYYY-MM-DD', async () => {
    const database = await openDatabase();

    await insertOccurrence(database, '0000-01-01');
    await insertOccurrence(database, '9999-12-31');

    const rows = await readOccurrenceRange(database.driver, NOTE_ID, WHOLE_RANGE);

    expect(rows).toHaveLength(2);
  });
});

describe('isRangeReady: только форма транспорта', () => {
  it('принимает YYYY-MM-DD и не судит ни о порядке, ни о календаре', () => {
    expect(isRangeReady({ from: '2026-10-31', to: '2026-10-01' })).toBe(true);
    expect(isRangeReady({ from: '', to: '2026-10-01' })).toBe(false);
    expect(isRangeReady({ from: '2026-10-01', to: '' })).toBe(false);
    expect(isRangeReady({ from: '31.10.2026', to: '2026-10-31' })).toBe(false);
    expect(isRangeReady({ from: '2026-1-01', to: '2026-10-31' })).toBe(false);
    // Календарную корректность решает сервер (`format: date`): клиент проверяет
    // только форму и не превращается во второй календарь (AD-14).
    expect(isRangeReady({ from: '2026-13-01', to: '2026-10-31' })).toBe(true);
  });
});

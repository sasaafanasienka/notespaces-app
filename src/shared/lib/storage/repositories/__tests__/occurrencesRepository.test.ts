/**
 * Тесты репозитория occurrence на настоящем SQLite (E7-S1, AC3, AC4, AC5; E7-S2).
 *
 * Здесь четыре независимых доказательства:
 * 1. `localDate` — данные, а не вычисление: диапазон читается строковым
 *    сравнением, границы включительны, порядок `local_date, id`, а смена
 *    таймзоны устройства не двигает ни одной даты (AD-40);
 * 2. `id` occurrence — серверная строка: она хранится дословно, а `note_id`,
 *    `schedule_id` и `local_date` берутся из своих колонок, не из `id` (AD-14);
 * 3. неизвестное значение enum дочитывается как есть, а не подменяется
 *    известным (AD-38);
 * 4. писатели E7-S2 держат guard по `version`, пишут карту overlay целиком и
 *    удаляют ровно названный объём.
 *
 * Читающие тесты пишут строки SQL напрямую; тесты писателей зовут
 * `upsertOccurrence`/удаления в эксклюзивной транзакции, как это делает
 * страница pull.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import * as storageApi from '../../index';
import type { Db, SqlDriver } from '../../db/driver';
import type { Occurrence } from '@/shared/api';
import { openTestDatabase } from '@/test/database';

import {
  deleteOccurrence,
  deleteOccurrencesBySchedule,
  deleteOccurrencesByWorkspace,
  listOccurrencesInRange,
  readOccurrence,
  toOccurrence,
  upsertOccurrence,
  type OccurrenceRow,
} from '../occurrencesRepository';

const NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const OTHER_NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const SCHEDULE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5Z1';
const LOCAL_DATE = '2026-10-25';
const OCCURRENCE_ID = `occ:v1:${SCHEDULE_ID}:1:${LOCAL_DATE}`;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

interface OccurrenceInsert {
  readonly id?: string;
  readonly noteId?: string;
  readonly scheduleId?: string;
  readonly noteType?: string;
  readonly scheduleKind?: string;
  readonly localDate?: string;
  readonly status?: string;
  readonly checklistState?: string | null;
  readonly version?: number;
}

async function insertOccurrence(
  database: Db,
  overrides: OccurrenceInsert = {},
): Promise<void> {
  await insertOccurrenceRow(database.driver, overrides);
}

/** Вставка в переданный драйвер: тот же SQL, но и внутри транзакции тоже. */
async function insertOccurrenceRow(
  driver: SqlDriver,
  overrides: OccurrenceInsert = {},
): Promise<void> {
  const localDate = overrides.localDate ?? LOCAL_DATE;

  await driver.run(
    `INSERT INTO occurrences (
      id, note_id, schedule_id, note_type, schedule_kind,
      local_date, status, checklist_state, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      overrides.id ?? `occ:v1:${SCHEDULE_ID}:1:${localDate}`,
      overrides.noteId ?? NOTE_ID,
      overrides.scheduleId ?? SCHEDULE_ID,
      overrides.noteType ?? 'TEXT',
      overrides.scheduleKind ?? 'ONE_TIME',
      localDate,
      overrides.status ?? 'ACTIVE',
      overrides.checklistState ?? null,
      overrides.version ?? 1,
    ],
  );
}

describe('listOccurrencesInRange: диапазон по local_date (AC5)', () => {
  it('returns the inclusive range of the note ordered by local_date and id', async () => {
    const database = await openDatabase();

    // Строки одного дня разрешаются `id`, поэтому порядок детерминирован.
    await insertOccurrence(database, {
      id: `occ:v1:${SCHEDULE_ID}:2:2026-10-19`,
      localDate: '2026-10-19',
    });
    await insertOccurrence(database, {
      id: `occ:v1:${SCHEDULE_ID}:1:2026-10-19`,
      localDate: '2026-10-19',
    });
    await insertOccurrence(database, { id: OCCURRENCE_ID, localDate: '2026-10-25' });
    // Вне диапазона — по обе стороны от него.
    await insertOccurrence(database, {
      id: `occ:v1:${SCHEDULE_ID}:1:2026-10-11`,
      localDate: '2026-10-11',
    });
    await insertOccurrence(database, {
      id: `occ:v1:${SCHEDULE_ID}:1:2026-11-02`,
      localDate: '2026-11-02',
    });
    // Другая заметка: в диапазон дат попадает, но в результат — нет.
    await insertOccurrence(database, {
      id: `occ:v1:${SCHEDULE_ID}:1:2026-10-19:other`,
      noteId: OTHER_NOTE_ID,
      localDate: '2026-10-19',
    });

    const rows = await listOccurrencesInRange(
      database.driver,
      NOTE_ID,
      '2026-10-19',
      '2026-10-25',
    );

    expect(rows.map(({ id }) => id)).toEqual([
      `occ:v1:${SCHEDULE_ID}:1:2026-10-19`,
      `occ:v1:${SCHEDULE_ID}:2:2026-10-19`,
      OCCURRENCE_ID,
    ]);
  });

  it('keeps both range boundaries inclusive', async () => {
    const database = await openDatabase();

    await insertOccurrence(database, { id: 'occ:v1:a:1:2026-10-19', localDate: '2026-10-19' });
    await insertOccurrence(database, { id: 'occ:v1:a:1:2026-10-25', localDate: '2026-10-25' });
    await insertOccurrence(database, { id: 'occ:v1:a:1:2026-10-18', localDate: '2026-10-18' });
    await insertOccurrence(database, { id: 'occ:v1:a:1:2026-10-26', localDate: '2026-10-26' });

    const rows = await listOccurrencesInRange(
      database.driver,
      NOTE_ID,
      '2026-10-19',
      '2026-10-25',
    );

    expect(rows.map(({ localDate }) => localDate)).toEqual(['2026-10-19', '2026-10-25']);
  });

  it('returns an empty list when from is after to instead of failing', async () => {
    const database = await openDatabase();
    await insertOccurrence(database);

    // Диапазон — данные: обратный порядок границ не ошибка, а пустая выборка
    // (календарь E7-S6 рисует «в этом диапазоне дат нет»).
    await expect(
      listOccurrencesInRange(database.driver, NOTE_ID, '2026-11-02', '2026-10-19'),
    ).resolves.toEqual([]);
  });

  it('returns an empty list for a note without occurrences', async () => {
    const database = await openDatabase();
    await insertOccurrence(database);

    const rows = await listOccurrencesInRange(
      database.driver,
      OTHER_NOTE_ID,
      '2026-01-01',
      '2027-01-01',
    );

    expect(rows).toEqual([]);
  });
});

describe('localDate не пересчитывается (AC3, AD-40)', () => {
  it('returns localDate byte-for-byte under another device time zone', async () => {
    const database = await openDatabase();
    await insertOccurrence(database);

    const deviceTimeZone = process.env.TZ;

    try {
      process.env.TZ = 'Europe/Warsaw';
      const fromWarsaw = await listOccurrencesInRange(
        database.driver,
        NOTE_ID,
        '2026-10-01',
        '2026-10-31',
      );
      process.env.TZ = 'Pacific/Kiritimati';
      const fromKiritimati = await listOccurrencesInRange(
        database.driver,
        NOTE_ID,
        '2026-10-01',
        '2026-10-31',
      );

      for (const rows of [fromWarsaw, fromKiritimati]) {
        expect(rows.map(({ localDate }) => localDate)).toEqual([LOCAL_DATE]);
        expect(
          Buffer.from(rows[0]?.localDate ?? '', 'utf8').equals(
            Buffer.from(LOCAL_DATE, 'utf8'),
          ),
        ).toBe(true);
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

  it('maps a row without touching its date string', () => {
    const row: OccurrenceRow = {
      id: OCCURRENCE_ID,
      note_id: NOTE_ID,
      schedule_id: SCHEDULE_ID,
      note_type: 'TEXT',
      schedule_kind: 'ONE_TIME',
      local_date: '2027-01-31',
      status: 'ACTIVE',
      checklist_state: null,
      version: 1,
    };

    expect(toOccurrence(row).localDate).toBe('2027-01-31');
  });
});

describe('occurrence.id хранится дословно (AC4, AD-14)', () => {
  it('stores and returns the server id verbatim', async () => {
    const database = await openDatabase();
    await insertOccurrence(database, { id: OCCURRENCE_ID });

    const occurrence = await readOccurrence(database.driver, OCCURRENCE_ID);

    expect(occurrence?.id).toBe(OCCURRENCE_ID);
    expect(
      Buffer.from(occurrence?.id ?? '', 'utf8').equals(Buffer.from(OCCURRENCE_ID, 'utf8')),
    ).toBe(true);
  });

  it('takes noteId, scheduleId and localDate from columns, not from the id', async () => {
    const database = await openDatabase();

    // `id` несёт чужую дату и чужую серию: если бы репозиторий разбирал его,
    // поля разошлись бы с колонками. Правило AD-14 — брать поля ответа.
    await insertOccurrence(database, {
      id: `occ:v1:${SCHEDULE_ID}:1:2026-10-19`,
      noteId: OTHER_NOTE_ID,
      scheduleId: 'schedule-from-column',
      localDate: '2026-11-01',
    });

    const occurrence = await readOccurrence(database.driver, `occ:v1:${SCHEDULE_ID}:1:2026-10-19`);

    expect(occurrence).toMatchObject({
      noteId: OTHER_NOTE_ID,
      scheduleId: 'schedule-from-column',
      localDate: '2026-11-01',
    });
  });

  it('returns null for an unknown occurrence id', async () => {
    const database = await openDatabase();
    await insertOccurrence(database);

    await expect(
      readOccurrence(database.driver, 'occ:v1:01K8E9J6DGNQ4X2ZH4T7W3C5ZZ:1:2026-10-19'),
    ).resolves.toBeNull();
  });
});

describe('неизвестное значение enum дочитывается как есть (AC5, AD-38)', () => {
  it('returns noteType, scheduleKind and status verbatim', async () => {
    const database = await openDatabase();

    await insertOccurrence(database, {
      noteType: 'AUDIO',
      scheduleKind: 'ZOMBIE',
      status: 'PAUSED',
    });

    const occurrence = await readOccurrence(database.driver, OCCURRENCE_ID);

    // Ни один незнакомый код не превращается в известный: типизированный
    // `Unsupported` решает слой выше, у которого есть словарь значений.
    expect(occurrence?.noteType).toBe('AUDIO');
    expect(occurrence?.scheduleKind).toBe('ZOMBIE');
    expect(occurrence?.status).toBe('PAUSED');
  });
});

describe('checklistState occurrence (AC5, AD-49)', () => {
  it('returns the stored overlay map as it is', async () => {
    const database = await openDatabase();

    await insertOccurrence(database, {
      noteType: 'CHECKLIST',
      scheduleKind: 'RECURRING',
      checklistState: JSON.stringify({ '01KITEM-A': true, '01KITEM-B': false }),
    });

    const occurrence = await readOccurrence(database.driver, OCCURRENCE_ID);

    expect(occurrence?.checklistState).toEqual({
      '01KITEM-A': true,
      '01KITEM-B': false,
    });
  });

  it('omits the field when it is absent instead of an empty map', async () => {
    const database = await openDatabase();
    await insertOccurrence(database, { noteType: 'TEXT', scheduleKind: 'ONE_TIME' });

    const occurrence = await readOccurrence(database.driver, OCCURRENCE_ID);

    // Пустая карта означала бы «ни один пункт не отмечен» — другое состояние,
    // а `null` контракт для `checklistState` не объявляет: поля просто нет.
    expect(occurrence).not.toHaveProperty('checklistState');
    // Форму держит компилятор: при `null` это присваивание не собралось бы.
    const contractChecklist: Occurrence['checklistState'] = occurrence?.checklistState;
    expect(contractChecklist).toBeUndefined();
  });

  it('reports a corrupted checklist value instead of reporting no checks', async () => {
    const database = await openDatabase();
    await insertOccurrence(database, { checklistState: '[]' });

    await expect(readOccurrence(database.driver, OCCURRENCE_ID)).rejects.toThrow(
      /Invalid checklist JSON/,
    );
  });
});

describe('публичный API среза (AC7, AD-50)', () => {
  it('exposes both readers through the storage slice', () => {
    expect(typeof storageApi.listOccurrencesInRange).toBe('function');
    expect(typeof storageApi.readOccurrence).toBe('function');
  });
});

/**
 * Статические стражи AC3 и AC4.
 *
 * Проверяются исходники, а не поведение: `Select-String`-проверка из стори — то
 * же самое, но её легко забыть выполнить, а тест бежит в каждом прогоне.
 */

const SOURCE_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const REPOSITORIES_DIR = fileURLToPath(new URL('..', import.meta.url));

/** Файлы `src`, которые не являются тестами: страж смотрит только на них. */
function collectProductionSources(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      // Тесты — единственное разрешённое место для литералов occurrence id.
      if (entry.name === '__tests__' || path === join(SOURCE_ROOT, 'test')) {
        continue;
      }
      files.push(...collectProductionSources(path));
      continue;
    }

    if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      files.push(path);
    }
  }

  return files;
}

describe('страж: occurrence id не строится в src (AC4)', () => {
  it('keeps the occ:v1: literal out of production sources', () => {
    const sources = collectProductionSources(SOURCE_ROOT);

    // Страж не имеет права проходить вхолостую: если корень `src` не нашёлся,
    // список окажется пустым и проверка не докажет ничего.
    expect(sources.length).toBeGreaterThan(100);
    expect(sources).toContain(join(SOURCE_ROOT, 'shared', 'lib', 'storage', 'index.ts'));

    const offenders = sources.filter((file) => readFileSync(file, 'utf8').includes('occ:v1:'));

    // Ни одного места, где id собирается: формулу знает только сервер.
    expect(offenders).toEqual([]);
  });
});

describe('страж: даты не разбираются и не форматируются в репозиториях (AC3)', () => {
  it('keeps date parsing and locale formatting out of the repository sources', () => {
    const forbidden = /Date\.parse|new Date\(|toISOString|toLocaleDateString/;
    const sources = readdirSync(REPOSITORIES_DIR, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => entry.name);

    // Тот же анти-вакуумный замер: файлы репозиториев обязаны быть в списке.
    expect(sources).toEqual(
      expect.arrayContaining(['schedulesRepository.ts', 'occurrencesRepository.ts']),
    );

    const offenders = sources.filter((name) =>
      forbidden.test(readFileSync(join(REPOSITORIES_DIR, name), 'utf8')),
    );

    expect(offenders).toEqual([]);
  });
});

/** Occurrence контракта с разумными значениями по умолчанию (E7-S2, AC2). */
function occurrenceFixture(overrides: Partial<Occurrence> = {}): Occurrence {
  return {
    id: OCCURRENCE_ID,
    noteId: NOTE_ID,
    scheduleId: SCHEDULE_ID,
    noteType: 'TEXT',
    scheduleKind: 'ONE_TIME',
    localDate: LOCAL_DATE,
    status: 'ACTIVE',
    version: 1,
    ...overrides,
  };
}

/** Запускает писателя в эксклюзивной транзакции, как это делает страница pull. */
async function writeOccurrence(
  database: Db,
  occurrence: Occurrence,
): Promise<{ readonly written: boolean; readonly existed: boolean }> {
  return database.driver.withExclusiveTransaction((tx) => upsertOccurrence(tx, occurrence));
}

describe('upsertOccurrence: guard по version (E7-S2, AC2; AD-49)', () => {
  it('writes the whole row, including the overlay map, and reports creation', async () => {
    const database = await openDatabase();
    const overlay = { '01JITEM1': true, '01JITEM2': false };

    const outcome = await writeOccurrence(
      database,
      occurrenceFixture({
        noteType: 'CHECKLIST',
        scheduleKind: 'RECURRING',
        checklistState: overlay,
      }),
    );

    expect(outcome).toEqual({ written: true, existed: false });
    expect(await readOccurrence(database.driver, OCCURRENCE_ID)).toEqual(
      occurrenceFixture({
        noteType: 'CHECKLIST',
        scheduleKind: 'RECURRING',
        checklistState: overlay,
      }),
    );
  });

  it('ignores a delivery with the same or a lower version', async () => {
    const database = await openDatabase();
    await writeOccurrence(database, occurrenceFixture({ version: 5, status: 'SKIPPED' }));

    const same = await writeOccurrence(database, occurrenceFixture({ version: 5 }));
    const older = await writeOccurrence(database, occurrenceFixture({ version: 2 }));

    expect(same).toEqual({ written: false, existed: true });
    expect(older).toEqual({ written: false, existed: true });
    expect((await readOccurrence(database.driver, OCCURRENCE_ID))?.status).toBe('SKIPPED');
  });

  it('updates the row when version grows and keeps local_date byte-for-byte', async () => {
    const database = await openDatabase();
    await writeOccurrence(database, occurrenceFixture({ version: 1 }));

    const outcome = await writeOccurrence(
      database,
      occurrenceFixture({ version: 2, localDate: '2027-01-31', status: 'SKIPPED' }),
    );

    expect(outcome).toEqual({ written: true, existed: true });
    expect((await readOccurrence(database.driver, OCCURRENCE_ID))?.localDate).toBe('2027-01-31');

    const rows = await database.driver.getAll<{ local_date: string; status: string }>(
      'SELECT local_date, status FROM occurrences',
    );
    expect(rows).toEqual([{ local_date: '2027-01-31', status: 'SKIPPED' }]);
  });

  it('stores an absent overlay as NULL instead of inventing "nothing checked"', async () => {
    const database = await openDatabase();
    await writeOccurrence(database, occurrenceFixture());

    const rows = await database.driver.getAll<{ checklist_state: string | null }>(
      'SELECT checklist_state FROM occurrences',
    );
    expect(rows).toEqual([{ checklist_state: null }]);
    expect(await readOccurrence(database.driver, OCCURRENCE_ID)).not.toHaveProperty(
      'checklistState',
    );
  });
});

describe('удаление occurrence (E7-S2, AC3, AC7)', () => {
  it('deletes one row by id and is idempotent', async () => {
    const database = await openDatabase();
    await insertOccurrence(database, { id: OCCURRENCE_ID });

    const first = await database.driver.withExclusiveTransaction((tx) =>
      deleteOccurrence(tx, OCCURRENCE_ID),
    );
    const second = await database.driver.withExclusiveTransaction((tx) =>
      deleteOccurrence(tx, OCCURRENCE_ID),
    );

    expect(first).toBe(1);
    expect(second).toBe(0);
  });

  it('deletes every occurrence of a schedule and leaves the others', async () => {
    const database = await openDatabase();
    await insertOccurrence(database, { id: 'occ:a', localDate: '2026-10-19' });
    await insertOccurrence(database, { id: 'occ:b', localDate: '2026-10-20' });
    await insertOccurrence(database, {
      id: 'occ:other',
      scheduleId: '01K8E9J6DGNQ4X2ZH4T7W3C5Z2',
    });

    const removed = await database.driver.withExclusiveTransaction((tx) =>
      deleteOccurrencesBySchedule(tx, SCHEDULE_ID),
    );

    expect(removed).toBe(2);
    const rows = await database.driver.getAll<{ id: string }>('SELECT id FROM occurrences');
    expect(rows).toEqual([{ id: 'occ:other' }]);
  });

  it('deletes the occurrences of a workspace by its note ids', async () => {
    const database = await openDatabase();
    await insertOccurrence(database, { id: 'occ:a' });
    await insertOccurrence(database, { id: 'occ:other', noteId: OTHER_NOTE_ID });

    const removed = await database.driver.withExclusiveTransaction((tx) =>
      deleteOccurrencesByWorkspace(tx, [NOTE_ID]),
    );

    expect(removed).toBe(1);
    expect(await readOccurrence(database.driver, 'occ:a')).toBeNull();
    expect(await readOccurrence(database.driver, 'occ:other')).not.toBeNull();
  });

  it('deletes more note ids than one parameter chunk allows in a single call', async () => {
    const database = await openDatabase();
    // Пачка на устройстве легко больше лимита параметров SQLite (400 в
    // `sync/purge.ts`), поэтому удаление делится на части, а счётчик — сумма.
    const noteIds = Array.from({ length: 401 }, (_, index) => `01JNOTE-CHUNK-${index}`);

    // Засев — одной эксклюзивной транзакцией: проверяется объём удаления, а не
    // стоимость 401 автокоммита на настоящей SQLite. Под полным параллельным
    // прогоном эти вставки не укладывались в дефолтный лимит теста.
    await database.driver.withExclusiveTransaction(async (tx) => {
      for (const [index, noteId] of noteIds.entries()) {
        await insertOccurrenceRow(tx, { id: `occ:chunk-${index}`, noteId });
      }
    });

    const removed = await database.driver.withExclusiveTransaction((tx) =>
      deleteOccurrencesByWorkspace(tx, noteIds),
    );

    expect(removed).toBe(401);
    expect(
      await database.driver.getAll<{ total: number }>('SELECT COUNT(*) AS total FROM occurrences'),
    ).toEqual([{ total: 0 }]);
  });
});

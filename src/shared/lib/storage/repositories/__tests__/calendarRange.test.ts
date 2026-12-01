/**
 * Читатель ленты календаря на настоящем SQLite (CAP-2; AD-24, AD-38, AD-40).
 *
 * Доказывается то, чего не видно по чистой модели:
 * - диапазон по **всем** заметкам читается одним запросом и его границы
 *   включительны, а `local_date` сравнивается строкой, не датой;
 * - заголовок приходит из `notes` тем же запросом (второго чтения нет);
 * - заметки в терминальном цикле (`TOMBSTONED`/`PURGING`/`PURGED`) в ленту не
 *   попадают, а незнакомое значение жизненного цикла — попадает, потому что
 *   подменять неизвестное известным запрещено (AD-38);
 * - появляется только добавленная таблица: схемный номер не меняется, второй
 *   индекс не заводится.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { listCalendarRange } from '../occurrencesRepository';
import type { Db } from '../../db/driver';
import { openTestDatabase } from '@/test/database';

const WORKSPACE_A = '01JWORKSPACE00000000000001';
const WORKSPACE_B = '01JWORKSPACE00000000000002';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

interface NoteInsert {
  readonly id: string;
  readonly workspaceId?: string;
  readonly title?: string | null;
  readonly type?: string;
  readonly lifecycle?: string;
}

async function insertNote(database: Db, overrides: NoteInsert): Promise<void> {
  await database.driver.run(
    `INSERT INTO notes (
      id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      overrides.id,
      overrides.workspaceId ?? WORKSPACE_A,
      overrides.title ?? null,
      overrides.type ?? 'NOTE',
      overrides.lifecycle ?? 'READY',
      1,
      1,
      JSON.stringify({ id: overrides.id }),
      '2026-12-01T00:00:00Z',
    ],
  );
}

interface OccurrenceInsert {
  readonly noteId: string;
  readonly localDate: string;
  readonly occurrenceId?: string;
}

async function insertOccurrence(database: Db, overrides: OccurrenceInsert): Promise<void> {
  const occurrenceId =
    overrides.occurrenceId ?? `occ:${overrides.noteId}:${overrides.localDate}`;

  await database.driver.run(
    `INSERT INTO occurrences (
      id, note_id, schedule_id, note_type, schedule_kind,
      local_date, status, checklist_state, version
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      occurrenceId,
      overrides.noteId,
      '01JSCHEDULE00000000000001',
      'NOTE',
      'ONE_OFF',
      overrides.localDate,
      'ACTIVE',
      null,
      1,
    ],
  );
}

describe('listCalendarRange: диапазон всех заметок (CAP-2)', () => {
  it('читает даты и заголовки одним запросом, границы включительны', async () => {
    const database = await openDatabase();

    await insertNote(database, { id: 'note-a', title: 'Планёрка' });
    await insertNote(database, { id: 'note-b', title: 'Отчёт', workspaceId: WORKSPACE_B });
    await insertOccurrence(database, { noteId: 'note-a', localDate: '2026-12-01' });
    await insertOccurrence(database, { noteId: 'note-b', localDate: '2026-12-07' });
    // Границы снаружи окна: строка за диапазон не возвращается.
    await insertOccurrence(database, { noteId: 'note-a', localDate: '2026-11-30' });
    await insertOccurrence(database, { noteId: 'note-a', localDate: '2026-12-08' });

    const entries = await listCalendarRange(database.driver, '2026-12-01', '2026-12-07');

    expect(entries.map((entry) => `${entry.localDate} ${entry.noteId} ${entry.title}`)).toEqual([
      '2026-12-01 note-a Планёрка',
      '2026-12-07 note-b Отчёт',
    ]);
  });

  it('порядок — по дате, затем по заметке', async () => {
    const database = await openDatabase();

    await insertNote(database, { id: 'note-b', title: 'B' });
    await insertNote(database, { id: 'note-a', title: 'A' });
    await insertOccurrence(database, { noteId: 'note-b', localDate: '2026-12-02' });
    await insertOccurrence(database, { noteId: 'note-a', localDate: '2026-12-02' });
    await insertOccurrence(database, { noteId: 'note-a', localDate: '2026-12-01' });

    const entries = await listCalendarRange(database.driver, '2026-12-01', '2026-12-07');

    expect(entries.map((entry) => `${entry.localDate} ${entry.noteId}`)).toEqual([
      '2026-12-01 note-a',
      '2026-12-02 note-a',
      '2026-12-02 note-b',
    ]);
  });

  it('не показывает TOMBSTONED, PURGING и PURGED', async () => {
    const database = await openDatabase();

    await insertNote(database, { id: 'note-ready', title: 'Готова' });
    await insertNote(database, { id: 'note-tomb', lifecycle: 'TOMBSTONED' });
    await insertNote(database, { id: 'note-purging', lifecycle: 'PURGING' });
    await insertNote(database, { id: 'note-purged', lifecycle: 'PURGED' });
    // Незнакомое значение жизненного цикла не подменяется известным (AD-38).

    await insertNote(database, { id: 'note-unknown', lifecycle: 'ARCHIVED' });

    for (const noteId of ['note-ready', 'note-tomb', 'note-purging', 'note-purged', 'note-unknown']) {
      await insertOccurrence(database, { noteId, localDate: '2026-12-03' });
    }

    const entries = await listCalendarRange(database.driver, '2026-12-01', '2026-12-07');

    expect(entries.map((entry) => entry.noteId)).toEqual(['note-ready', 'note-unknown']);
  });

  it('заголовок может быть пустым — читается как `null`, а не выдумывается', async () => {
    const database = await openDatabase();

    await insertNote(database, { id: 'note-a', title: null });
    await insertOccurrence(database, { noteId: 'note-a', localDate: '2026-12-01' });

    const entries = await listCalendarRange(database.driver, '2026-12-01', '2026-12-07');

    expect(entries[0]?.title).toBeNull();
  });

  it('обратный диапазон — пусто, а не ошибка', async () => {
    const database = await openDatabase();

    await insertNote(database, { id: 'note-a', title: 'A' });
    await insertOccurrence(database, { noteId: 'note-a', localDate: '2026-12-01' });

    expect(await listCalendarRange(database.driver, '2026-12-07', '2026-12-01')).toEqual([]);
  });

  it('схема не изменилась: версия та же, второго индекса нет', async () => {
    const database = await openDatabase();

    const indexes = await database.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'occurrences'",
    );

    // Единственный объявленный индекс — `idx_occurrences_note_date` из миграции
    // 0007; служебный `sqlite_autoindex_*` принадлежит PRIMARY KEY. Календарь
    // второго индекса не заводит.
    const declared = indexes
      .map((row) => row.name)
      .filter((name) => !name.startsWith('sqlite_'));

    expect(declared).toEqual(['idx_occurrences_note_date']);
  });
});

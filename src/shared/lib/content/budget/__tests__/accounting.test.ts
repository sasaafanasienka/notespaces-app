/**
 * Учёт объёма контента (E2-S6, AC1, AC3; AD-55).
 *
 * Проверяется настоящий SQLite (`openTestDatabase`: тот же драйвер, миграции и
 * WAL, что в приложении), а не заглушка: интересует именно `length(state)` по
 * BLOB'ам и запрос по `yjs_updates`, а не форма вызова.
 *
 * С E3-S4 таблица `yjs_updates` есть в схеме (миграция v3). Учёт объёма и
 * правило «не вытеснять заметку с неотправленными правками» включаются сами:
 * условный `tableExists` в `accounting.ts` был написан заранее ровно для этого.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  YJS_UPDATES_TABLE,
  contentBytes,
  hasUnackedOrQuarantined,
  readContentUsage,
  snapshotRows,
  tableExists,
} from '../accounting';
import { writeSnapshot } from '../../snapshot/snapshotRepository';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Синтетическая строка снапшота заданного размера — без Yjs и без сети. */
async function writeState(
  database: Db,
  noteId: string,
  generation: number,
  bytes: number,
): Promise<void> {
  await writeSnapshot(database.driver, {
    noteId,
    generation,
    state: new Uint8Array(bytes),
    etag: null,
    lastUsedAt: 1,
  });
}

/**
 * Вставляет tail-строку так, как это сделает репозиторий E3-S4.
 *
 * Таблица приходит из миграции v3, поэтому тест её не создаёт: иначе он
 * проверял бы не схему приложения, а собственную копию.
 */
async function insertUpdate(
  database: Db,
  row: {
    readonly noteId: string;
    readonly seq: number;
    readonly bytes: number;
    readonly acked?: number;
    readonly quarantined?: number;
  },
): Promise<void> {
  await database.driver.run(
    'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
    [
      row.noteId,
      3,
      row.seq,
      new Uint8Array(row.bytes),
      row.acked ?? 0,
      row.quarantined ?? 0,
    ],
  );
}

describe('contentBytes: один запрос в байтах (AC1)', () => {
  it('returns 0 for an empty database', async () => {
    const database = await openDatabase();

    expect(await contentBytes(database.driver)).toBe(0);
    expect(await snapshotRows(database.driver)).toBe(0);
  });

  it('sums length(state) of three synthetic BLOBs: 1024 + 2048 + 4096 = 7168', async () => {
    const database = await openDatabase();

    await writeState(database, 'note-1', 3, 1024);
    await writeState(database, 'note-2', 3, 2048);
    await writeState(database, 'note-3', 3, 4096);

    expect(await contentBytes(database.driver)).toBe(7168);
    expect(await readContentUsage(database.driver)).toEqual({
      bytes: 7168,
      snapshotRows: 3,
    });
  });

  it('counts bytes, not base64 length (AC1)', async () => {
    const database = await openDatabase();

    await writeState(database, 'note-1', 3, 1024);

    // 1024 байта в base64 — 1368 символов; учёт по строке завысил бы бюджет на
    // треть, и заметка вытеснялась бы раньше, чем кончилось место.
    expect(await contentBytes(database.driver)).toBe(1024);
  });
});

describe('yjs_updates: таблица миграции v3 (AC3)', () => {
  it('ships in the migrated schema and counts no tail bytes while empty', async () => {
    const database = await openDatabase();

    await writeState(database, 'note-1', 3, 512);

    expect(await tableExists(database.driver, YJS_UPDATES_TABLE)).toBe(true);
    expect(await contentBytes(database.driver)).toBe(512);
    // Строк нет — защищать нечего; сам запрос при этом выполняется.
    expect(await hasUnackedOrQuarantined(database.driver, 'note-1')).toBe(false);
  });

  it('creates yjs_updates by migration, not by the test schema', async () => {
    const database = await openDatabase();
    const tables = await database.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('notes', 'sync_state', 'yjs_snapshot', 'yjs_updates') ORDER BY name",
    );

    expect(tables.map((table) => table.name)).toEqual([
      'notes',
      'sync_state',
      'yjs_snapshot',
      'yjs_updates',
    ]);
  });
});

describe('yjs_updates: условие acked/quarantined (AC3)', () => {
  it('protects a note with an unacknowledged update and releases it when acked', async () => {
    const database = await openDatabase();
    await insertUpdate(database, { noteId: 'note-1', seq: 1, bytes: 16, acked: 0 });

    expect(await hasUnackedOrQuarantined(database.driver, 'note-1')).toBe(true);

    await database.driver.run('UPDATE yjs_updates SET acked = 1 WHERE note_id = ?', ['note-1']);

    expect(await hasUnackedOrQuarantined(database.driver, 'note-1')).toBe(false);
  });

  it('protects a quarantined update of an old generation', async () => {
    const database = await openDatabase();
    await insertUpdate(database, {
      noteId: 'note-1',
      seq: 1,
      bytes: 8,
      acked: 1,
      quarantined: 1,
    });

    expect(await hasUnackedOrQuarantined(database.driver, 'note-1')).toBe(true);
    expect(await hasUnackedOrQuarantined(database.driver, 'note-2')).toBe(false);
  });

  it('adds length(update) to the accounted bytes once the table exists (AC1)', async () => {
    const database = await openDatabase();
    await writeState(database, 'note-1', 3, 1024);
    await insertUpdate(database, { noteId: 'note-1', seq: 1, bytes: 64, acked: 1 });

    expect(await contentBytes(database.driver)).toBe(1088);
  });
});

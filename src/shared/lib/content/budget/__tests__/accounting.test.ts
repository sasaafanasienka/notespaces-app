/**
 * Учёт объёма контента (E2-S6, AC1, AC3; AD-55).
 *
 * Проверяется настоящий SQLite (`openTestDatabase`: тот же драйвер, миграции и
 * WAL, что в приложении), а не заглушка: интересует именно `length(state)` по
 * BLOB'ам и условный запрос по `sqlite_master`, а не форма вызова.
 *
 * Два состояния схемы проверяются оба и намеренно:
 * 1. **схема эпика** — `yjs_updates` нет, проверка неотправленных правок обязана
 *    быть no-op, а не ошибкой;
 * 2. **таблица, созданная тестом** — условие `acked = 0`/`quarantined = 1`
 *    работает. В схему приложения таблица не добавляется: миграция v2
 *    закреплена, а tail-апдейты появятся своим эпиком (инвариант 6).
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
 * Таблица tail-апдейтов «как её создаст realtime-эпик» (AD-34).
 *
 * Создаётся только тестом и только в его временной базе: приложение её не
 * создаёт, миграции не меняются.
 */
async function createUpdatesTable(database: Db): Promise<void> {
  await database.driver.exec(`
    CREATE TABLE yjs_updates (
      note_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      "update" BLOB NOT NULL,
      acked INTEGER NOT NULL DEFAULT 0,
      quarantined INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (note_id, generation, seq)
    );
  `);
}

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

describe('yjs_updates: no-op в схеме эпика (AC3)', () => {
  it('does not have the table and counts snapshots only', async () => {
    const database = await openDatabase();

    await writeState(database, 'note-1', 3, 512);

    expect(await tableExists(database.driver, YJS_UPDATES_TABLE)).toBe(false);
    expect(await contentBytes(database.driver)).toBe(512);
    // Проверка неотправленных правок существует, но ей нечего читать.
    expect(await hasUnackedOrQuarantined(database.driver, 'note-1')).toBe(false);
  });

  it('leaves the migration untouched: yjs_updates appears only in the test schema', async () => {
    const database = await openDatabase();
    const tables = await database.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('notes', 'sync_state', 'yjs_snapshot', 'yjs_updates') ORDER BY name",
    );

    expect(tables.map((table) => table.name)).toEqual(['notes', 'sync_state', 'yjs_snapshot']);
  });
});

describe('yjs_updates: условие acked/quarantined работает на таблице теста (AC3)', () => {
  it('protects a note with an unacknowledged update and releases it when acked', async () => {
    const database = await openDatabase();
    await createUpdatesTable(database);
    await insertUpdate(database, { noteId: 'note-1', seq: 1, bytes: 16, acked: 0 });

    expect(await hasUnackedOrQuarantined(database.driver, 'note-1')).toBe(true);

    await database.driver.run('UPDATE yjs_updates SET acked = 1 WHERE note_id = ?', ['note-1']);

    expect(await hasUnackedOrQuarantined(database.driver, 'note-1')).toBe(false);
  });

  it('protects a quarantined update of an old generation', async () => {
    const database = await openDatabase();
    await createUpdatesTable(database);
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
    await createUpdatesTable(database);
    await insertUpdate(database, { noteId: 'note-1', seq: 1, bytes: 64, acked: 1 });

    expect(await contentBytes(database.driver)).toBe(1088);
  });
});

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { SchemaNewerThanAppError, type Db, type SqlDriver } from '../../db/driver';
import { openNodeDatabase } from '../../db/nodeDriver';
import { openDatabase } from '../../db/openDatabase';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, type Migration } from '../index';
import { applyMigrations } from '../migrate';

/**
 * Тесты миграций на реальном SQLite через `nodeDriver` (AC10): без устройства,
 * нативного модуля и сети. WAL проверяется на файле — у `:memory:` SQLite
 * держит режим `memory`, поэтому все тесты работают во временном каталоге.
 */

interface Opened {
  close(): Promise<void>;
}

interface TableInfoRow {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

const NOTES_COLUMNS = [
  { name: 'id', type: 'TEXT', notnull: 0, dflt: null, pk: 1 },
  { name: 'workspace_id', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'title', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
  { name: 'type', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'lifecycle', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'note_generation', type: 'INTEGER', notnull: 1, dflt: null, pk: 0 },
  { name: 'version', type: 'INTEGER', notnull: 1, dflt: null, pk: 0 },
  { name: 'raw_json', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'updated_at', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
];

const SYNC_STATE_COLUMNS = [
  { name: 'user_id', type: 'TEXT', notnull: 0, dflt: null, pk: 1 },
  { name: 'cursor', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
  { name: 'watermark', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
  { name: 'authorization_generation', type: 'INTEGER', notnull: 1, dflt: '0', pk: 0 },
];

/**
 * Колонки `yjs_snapshot` из AD-55 (v2): `state` — BLOB, `etag` — NULL-able
 * (строка без валидатора валидна), `applied_seq` — DEFAULT 0, PK — по
 * `(note_id, generation)`, потому что строки старой generation сохраняются
 * (AD-35).
 */
const YJS_SNAPSHOT_COLUMNS = [
  { name: 'note_id', type: 'TEXT', notnull: 1, dflt: null, pk: 1 },
  { name: 'generation', type: 'INTEGER', notnull: 1, dflt: null, pk: 2 },
  { name: 'state', type: 'BLOB', notnull: 1, dflt: null, pk: 0 },
  { name: 'applied_seq', type: 'INTEGER', notnull: 1, dflt: '0', pk: 0 },
  { name: 'etag', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
  { name: 'last_used_at', type: 'INTEGER', notnull: 1, dflt: null, pk: 0 },
];

/**
 * Колонки `yjs_updates` из AC1 (v3): `update` — BLOB, `acked`/`quarantined` —
 * `DEFAULT 0`, PK — по `(note_id, generation, seq)` в этом порядке.
 */
const YJS_UPDATES_COLUMNS = [
  { name: 'note_id', type: 'TEXT', notnull: 1, dflt: null, pk: 1 },
  { name: 'generation', type: 'INTEGER', notnull: 1, dflt: null, pk: 2 },
  { name: 'seq', type: 'INTEGER', notnull: 1, dflt: null, pk: 3 },
  { name: 'update', type: 'BLOB', notnull: 1, dflt: null, pk: 0 },
  { name: 'acked', type: 'INTEGER', notnull: 1, dflt: '0', pk: 0 },
  { name: 'quarantined', type: 'INTEGER', notnull: 1, dflt: '0', pk: 0 },
  { name: 'published', type: 'INTEGER', notnull: 1, dflt: '0', pk: 0 },
  { name: 'draft', type: 'INTEGER', notnull: 1, dflt: '0', pk: 0 },
];

/**
 * Колонки `outbox` из AC1 (v4): ровно семь, `payload_json` — полный
 * `SyncCommand`, `conflict_json` — единственная NULL-able колонка,
 * `attempts` — `DEFAULT 0`.
 */
const OUTBOX_COLUMNS = [
  { name: 'command_id', type: 'TEXT', notnull: 0, dflt: null, pk: 1 },
  { name: 'entity_id', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'type', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'payload_json', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'state', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'attempts', type: 'INTEGER', notnull: 1, dflt: '0', pk: 0 },
  { name: 'conflict_json', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
];

/**
 * Колонки `access_revocations` из AC6 (v5): ровно три, `workspace_id` — PK,
 * поколение и момент — обязательные целые. Ни текста, ни контента здесь нет и
 * быть не может: маркер обязан пережить вычищение (E6-S5).
 */
const ACCESS_REVOCATIONS_COLUMNS = [
  { name: 'workspace_id', type: 'TEXT', notnull: 0, dflt: null, pk: 1 },
  { name: 'authorization_generation', type: 'INTEGER', notnull: 1, dflt: null, pk: 0 },
  { name: 'purged_at', type: 'INTEGER', notnull: 1, dflt: null, pk: 0 },
];

/**
 * Колонки `schedules` из `Schedule` контракта 1.1.0 (v6, AC1): ровно шесть.
 * `recurrence` — единственная NULL-able колонка (одноразовое расписание),
 * `generation` и обе даты — обязательные, `start_date` — TEXT, чтобы дата
 * серии не пересчитывалась (AD-40).
 */
const SCHEDULES_COLUMNS = [
  { name: 'id', type: 'TEXT', notnull: 0, dflt: null, pk: 1 },
  { name: 'note_id', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'generation', type: 'INTEGER', notnull: 1, dflt: null, pk: 0 },
  { name: 'start_date', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'timezone', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'recurrence', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
];

/**
 * Колонки `occurrences` из `Occurrence` контракта 1.1.0 (v7, AC1): ровно девять.
 * `checklist_state` — единственная NULL-able колонка (обязательна ⇔
 * `CHECKLIST` + `RECURRING`), `local_date` — TEXT, `version` — целое.
 */
const OCCURRENCES_COLUMNS = [
  { name: 'id', type: 'TEXT', notnull: 0, dflt: null, pk: 1 },
  { name: 'note_id', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'schedule_id', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'note_type', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'schedule_kind', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'local_date', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'status', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'checklist_state', type: 'TEXT', notnull: 0, dflt: null, pk: 0 },
  { name: 'version', type: 'INTEGER', notnull: 1, dflt: null, pk: 0 },
];

/**
 * Колонки `workspaces` из миграции v8: ровно пять, PK по `id` с явным NOT NULL,
 * остальные NOT NULL. `kind` и `lifecycle` — TEXT без `CHECK`: неизвестное
 * значение enum обязано сохраниться, а не упасть на вставке (AD-38).
 */
const WORKSPACES_COLUMNS = [
  { name: 'id', type: 'TEXT', notnull: 1, dflt: null, pk: 1 },
  { name: 'name', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'kind', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'lifecycle', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
  { name: 'updated_at', type: 'TEXT', notnull: 1, dflt: null, pk: 0 },
];

/**
 * Таблицы, существующие до E7 (v1…v5), — ровно тот объём данных, который
 * миграции v6/v7 обязаны не тронуть (AC2).
 */
const E1_E6_TABLES = [
  'notes',
  'yjs_snapshot',
  'yjs_updates',
  'sync_state',
  'outbox',
  'access_revocations',
] as const;

const openedHandles: Opened[] = [];
const temporaryDirectories: string[] = [];

async function createTemporaryDatabasePath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'notespaces-db-'));
  temporaryDirectories.push(directory);
  return join(directory, 'notespaces.db');
}

async function openTrackedDatabase(path: string): Promise<Db> {
  const handle = await openNodeDatabase(path);
  const db = await openDatabase(handle);
  openedHandles.push(db);
  return db;
}

async function readNotesColumns(db: Db): Promise<unknown[]> {
  const rows = await db.driver.getAll<TableInfoRow>('PRAGMA table_info(notes)');
  return rows.map(({ name, type, notnull, dflt_value, pk }) => ({
    name,
    type,
    notnull,
    dflt: dflt_value,
    pk,
  }));
}

async function readSyncStateColumns(db: Db): Promise<unknown[]> {
  const rows = await db.driver.getAll<TableInfoRow>('PRAGMA table_info(sync_state)');
  return rows.map(({ name, type, notnull, dflt_value, pk }) => ({
    name,
    type,
    notnull,
    dflt: dflt_value,
    pk,
  }));
}

async function readYjsSnapshotColumns(db: Db): Promise<unknown[]> {
  const rows = await db.driver.getAll<TableInfoRow>('PRAGMA table_info(yjs_snapshot)');
  return rows.map(({ name, type, notnull, dflt_value, pk }) => ({
    name,
    type,
    notnull,
    dflt: dflt_value,
    pk,
  }));
}

async function readYjsUpdatesColumns(db: Db): Promise<unknown[]> {
  const rows = await db.driver.getAll<TableInfoRow>('PRAGMA table_info(yjs_updates)');
  return rows.map(({ name, type, notnull, dflt_value, pk }) => ({
    name,
    type,
    notnull,
    dflt: dflt_value,
    pk,
  }));
}

async function readOutboxColumns(db: Db): Promise<unknown[]> {
  const rows = await db.driver.getAll<TableInfoRow>('PRAGMA table_info(outbox)');
  return rows.map(({ name, type, notnull, dflt_value, pk }) => ({
    name,
    type,
    notnull,
    dflt: dflt_value,
    pk,
  }));
}

async function readAccessRevocationsColumns(db: Db): Promise<unknown[]> {
  const rows = await db.driver.getAll<TableInfoRow>('PRAGMA table_info(access_revocations)');
  return rows.map(({ name, type, notnull, dflt_value, pk }) => ({
    name,
    type,
    notnull,
    dflt: dflt_value,
    pk,
  }));
}

async function readSchedulesColumns(db: Db): Promise<unknown[]> {
  const rows = await db.driver.getAll<TableInfoRow>('PRAGMA table_info(schedules)');
  return rows.map(({ name, type, notnull, dflt_value, pk }) => ({
    name,
    type,
    notnull,
    dflt: dflt_value,
    pk,
  }));
}

async function readOccurrencesColumns(db: Db): Promise<unknown[]> {
  const rows = await db.driver.getAll<TableInfoRow>('PRAGMA table_info(occurrences)');
  return rows.map(({ name, type, notnull, dflt_value, pk }) => ({
    name,
    type,
    notnull,
    dflt: dflt_value,
    pk,
  }));
}

async function readWorkspacesColumns(db: Db): Promise<unknown[]> {
  const rows = await db.driver.getAll<TableInfoRow>('PRAGMA table_info(workspaces)');
  return rows.map(({ name, type, notnull, dflt_value, pk }) => ({
    name,
    type,
    notnull,
    dflt: dflt_value,
    pk,
  }));
}

/**
 * Снимок данных E1–E6: все строки каждой существующей таблицы в порядке
 * вставки. Сравнение «до/после» этим снимком покрывает и `COUNT(*)`, и
 * содержимое колонок — миграция вперёд не имеет права ни потерять строку, ни
 * переписать значение (AC2).
 */
async function readE1E6Snapshot(
  driver: SqlDriver,
): Promise<Record<string, ReadonlyArray<Record<string, unknown>>>> {
  const snapshot: Record<string, ReadonlyArray<Record<string, unknown>>> = {};

  for (const table of E1_E6_TABLES) {
    // v9 adds `published` to `yjs_updates` with DEFAULT 0; compare the columns
    // that existed before E11 so the test still proves those values were not
    // rewritten, while the new flag is covered by its own v9 test.
    const columns =
      table === 'yjs_updates'
        ? 'note_id, generation, seq, "update", acked, quarantined'
        : '*';

    snapshot[table] = await driver.getAll<Record<string, unknown>>(
      `SELECT ${columns} FROM ${table} ORDER BY rowid`,
    );
  }

  return snapshot;
}

async function readTableNames(db: Db): Promise<string[]> {
  const rows = await db.driver.getAll<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  );
  return rows.map(({ name }) => name);
}

async function readUserVersion(db: Db): Promise<number> {
  const rows = await db.driver.getAll<{ user_version: number }>('PRAGMA user_version');
  return rows[0]?.user_version ?? -1;
}

async function readJournalMode(db: Db): Promise<string> {
  const rows = await db.driver.getAll<{ journal_mode: string }>('PRAGMA journal_mode');
  return rows[0]?.journal_mode ?? '';
}

afterEach(async () => {
  for (const handle of openedHandles.splice(0)) {
    try {
      await handle.close();
    } catch {
      // Соединение могло быть закрыто самим тестом — при уборке это не ошибка.
    }
  }
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('storage migrations', () => {
  it('applies migrations from scratch and lands on schema version 8', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(db.schemaVersion).toBe(10);
    expect(await readUserVersion(db)).toBe(10);

    expect(await readTableNames(db)).toEqual([
      'access_revocations',
      'note_drafts',
      'note_saved_revisions',
      'notes',
      'occurrences',
      'outbox',
      'schedules',
      'sync_state',
      'workspaces',
      'yjs_snapshot',
      'yjs_updates',
    ]);
  });

  it('turns on WAL and a busy timeout for the connection', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(await readJournalMode(db)).toBe('wal');

    const timeouts = await db.driver.getAll<{ timeout: number }>('PRAGMA busy_timeout');
    expect(timeouts[0]?.timeout).toBe(5000);
  });

  it('creates the notes table with the exact contract columns (AC7)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(await readNotesColumns(db)).toEqual(NOTES_COLUMNS);
  });

  it('creates the pagination index on workspace, recency and id (AC8)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    const indexes = await db.driver.getAll<{ name: string }>("PRAGMA index_list('notes')");
    expect(indexes.map(({ name }) => name)).toContain('idx_notes_workspace_updated');

    const indexColumns = await db.driver.getAll<{
      seqno: number;
      name: string | null;
      desc: number;
      key: number;
    }>("PRAGMA index_xinfo('idx_notes_workspace_updated')");

    const keyColumns = indexColumns
      .filter(({ key }) => key === 1)
      .sort((left, right) => left.seqno - right.seqno);

    expect(keyColumns.map(({ name, desc }) => ({ name, desc }))).toEqual([
      { name: 'workspace_id', desc: 0 },
      { name: 'updated_at', desc: 1 },
      { name: 'id', desc: 1 },
    ]);
  });

  it('creates an empty sync_state table scoped by user (AC9)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(await readSyncStateColumns(db)).toEqual(SYNC_STATE_COLUMNS);

    const rows = await db.driver.getAll<{ count: number }>(
      'SELECT COUNT(*) AS count FROM sync_state',
    );
    expect(rows[0]?.count).toBe(0);
  });

  it('creates yjs_snapshot with the exact AD-55 columns and a last_used_at index (AC8)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(await readYjsSnapshotColumns(db)).toEqual(YJS_SNAPSHOT_COLUMNS);

    const indexes = await db.driver.getAll<{ name: string }>(
      "PRAGMA index_list('yjs_snapshot')",
    );
    expect(indexes.map(({ name }) => name)).toContain(
      'idx_yjs_snapshot_last_used_at',
    );

    const indexColumns = await db.driver.getAll<{
      seqno: number;
      name: string | null;
      key: number;
    }>("PRAGMA index_xinfo('idx_yjs_snapshot_last_used_at')");

    expect(
      indexColumns.filter(({ key }) => key === 1).map(({ name }) => name),
    ).toEqual(['last_used_at']);

    // До E3-S4 у контента была одна таблица (инвариант 6 эпика 2). Теперь
    // tail-апдейты появляются своей миграцией v3 — вторая `yjs_*` таблица.
    expect(
      (await readTableNames(db)).filter((name) => name.startsWith('yjs_')),
    ).toEqual(['yjs_snapshot', 'yjs_updates']);

    // `state` — байты: `length()` считает байты, `applied_seq` по умолчанию 0,
    // `etag` может отсутствовать (AD-55).
    await db.driver.run(
      'INSERT INTO yjs_snapshot (note_id, generation, state, last_used_at) VALUES (?, ?, ?, ?)',
      ['01JNOTE', 1, new Uint8Array([0x00, 0x01]), 1],
    );

    const rows = await db.driver.getAll<{
      bytes: number;
      applied_seq: number;
      etag: string | null;
    }>('SELECT length(state) AS bytes, applied_seq, etag FROM yjs_snapshot');

    expect(rows[0]).toEqual({ bytes: 2, applied_seq: 0, etag: null });
  });

  it('creates yjs_updates with the exact AC1 DDL and the pending index', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(await readYjsUpdatesColumns(db)).toEqual(YJS_UPDATES_COLUMNS);

    const indexes = await db.driver.getAll<{ name: string }>(
      "PRAGMA index_list('yjs_updates')",
    );
    expect(indexes.map(({ name }) => name)).toContain('idx_yjs_updates_pending');

    const indexColumns = await db.driver.getAll<{
      seqno: number;
      name: string | null;
      key: number;
    }>("PRAGMA index_xinfo('idx_yjs_updates_pending')");

    expect(
      indexColumns
        .filter(({ key }) => key === 1)
        .sort((left, right) => left.seqno - right.seqno)
        .map(({ name }) => name),
    ).toEqual(['note_id', 'generation', 'acked', 'quarantined', 'seq']);

    // Миграция создаёт схему, а не данные.
    const rows = await db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM yjs_updates',
    );
    expect(rows[0]?.total).toBe(0);
  });

  it('round-trips update as a BLOB — 0x00, one byte and 512 KiB (AC1)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    const zero = new Uint8Array([0x00]);
    const single = new Uint8Array([0xff]);
    const large = new Uint8Array(512 * 1024);
    for (let index = 0; index < large.length; index += 1) {
      large[index] = index % 251;
    }

    await db.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update") VALUES (?, ?, ?, ?)',
      ['note-1', 3, 1, zero],
    );
    await db.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update") VALUES (?, ?, ?, ?)',
      ['note-1', 3, 2, single],
    );
    await db.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update") VALUES (?, ?, ?, ?)',
      ['note-1', 3, 3, large],
    );

    const rows = await db.driver.getAll<{
      seq: number;
      kind: string;
      bytes: number;
      update_blob: Uint8Array;
    }>(
      `SELECT seq, typeof("update") AS kind, length("update") AS bytes,
              "update" AS update_blob
       FROM yjs_updates WHERE note_id = ? ORDER BY seq ASC`,
      ['note-1'],
    );

    // `length()` считает байты, а не символы: 512 KiB — это 524288, и BLOB не
    // раздут base64.
    expect(rows.map(({ seq, kind, bytes }) => ({ seq, kind, bytes }))).toEqual([
      { seq: 1, kind: 'blob', bytes: 1 },
      { seq: 2, kind: 'blob', bytes: 1 },
      { seq: 3, kind: 'blob', bytes: 512 * 1024 },
    ]);
    expect(rows[0]?.update_blob).toEqual(zero);
    expect(rows[1]?.update_blob).toEqual(single);
    expect(rows[2]?.update_blob).toEqual(large);
  });

  it('creates durable savedRevision storage and defaults published to 0 (v9)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    // Existing tails from v8 get `published = 0`: they are local unpublished
    // until a save packet is accepted or compaction moves them into the snapshot.
    await db.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update") VALUES (?, ?, ?, ?)',
      ['01JNOTE', 1, 1, new Uint8Array([0x00])],
    );
    const tail = await db.driver.getAll<{ published: number }>(
      'SELECT published FROM yjs_updates WHERE note_id = ?',
      ['01JNOTE'],
    );
    expect(tail).toEqual([{ published: 0 }]);

    const columns = await db.driver.getAll<TableInfoRow>(
      'PRAGMA table_info(note_saved_revisions)',
    );
    expect(columns.map(({ name, type, notnull, dflt_value, pk }) => ({
      name,
      type,
      notnull,
      dflt: dflt_value,
      pk,
    }))).toEqual([
      { name: 'note_id', type: 'TEXT', notnull: 1, dflt: null, pk: 1 },
      { name: 'generation', type: 'INTEGER', notnull: 1, dflt: null, pk: 2 },
      { name: 'saved_revision', type: 'INTEGER', notnull: 1, dflt: '0', pk: 0 },
    ]);

    // Revision is monotonic and scoped by (note_id, generation).
    await db.driver.run(
      `INSERT INTO note_saved_revisions (note_id, generation, saved_revision)
       VALUES (?, ?, ?)`,
      ['01JNOTE', 1, 4],
    );
    await db.driver.run(
      `INSERT INTO note_saved_revisions (note_id, generation, saved_revision)
       VALUES (?, ?, ?)
       ON CONFLICT(note_id, generation) DO UPDATE SET
         saved_revision = MAX(note_saved_revisions.saved_revision, excluded.saved_revision)`,
      ['01JNOTE', 1, 3],
    );
    const revision = await db.driver.getAll<{ saved_revision: number }>(
      'SELECT saved_revision FROM note_saved_revisions WHERE note_id = ?',
      ['01JNOTE'],
    );
    expect(revision).toEqual([{ saved_revision: 4 }]);
  });

  it('upgrades a v8 database to v9 without rewriting existing tails (E11-S4 AC7)', async () => {
    const path = await createTemporaryDatabasePath();
    const raw = await openNodeDatabase(path);
    openedHandles.push(raw);

    await applyMigrations(raw.driver, 0, MIGRATIONS.slice(0, 8));
    await raw.driver.run(
      `INSERT INTO notes (
        id, workspace_id, title, type, lifecycle,
        note_generation, version, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['01JNOTE', '01JWORKSPACE', 'Title', 'TEXT', 'READY', 2, 3, '{"id":"01JNOTE"}', '2026-12-16T00:00:00.000Z'],
    );
    await raw.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JNOTE', 2, 1, new Uint8Array([0x02]), 0, 0],
    );
    await raw.close();

    const db = await openTrackedDatabase(path);

    expect(db.schemaVersion).toBe(10);
    const tails = await db.driver.getAll<{ seq: number; acked: number; published: number }>(
      'SELECT seq, acked, published FROM yjs_updates',
    );
    expect(tails).toEqual([{ seq: 1, acked: 0, published: 0 }]);
    const saved = await db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM note_saved_revisions',
    );
    expect(saved[0]?.total).toBe(0);
  });

  it('creates outbox with the exact AD-29 columns and a single pending index (AC1)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(await readOutboxColumns(db)).toEqual(OUTBOX_COLUMNS);

    // Индекс «на будущее» не создаётся: у таблицы ровно один явный индекс.
    const indexes = await db.driver.getAll<{ name: string; origin: string }>(
      "PRAGMA index_list('outbox')",
    );
    expect(indexes.filter(({ origin }) => origin === 'c').map(({ name }) => name)).toEqual([
      'idx_outbox_pending',
    ]);

    // Ключ индекса — `state`; `rowid` последний ключ неявно (`cid = -1`), поэтому
    // `WHERE state = ? ORDER BY rowid` не заводит temp b-tree (AC1, AC6).
    const indexColumns = await db.driver.getAll<{
      seqno: number;
      cid: number;
      name: string | null;
      key: number;
    }>("PRAGMA index_xinfo('idx_outbox_pending')");

    expect(indexColumns.filter(({ key }) => key === 1).map(({ name }) => name)).toEqual(['state']);
    expect(indexColumns.some(({ cid, key }) => cid === -1 && key === 0)).toBe(true);

    // Постановка без attempts/conflict_json даёт «ни разу не отправлялась».
    await db.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state) VALUES (?, ?, ?, ?, ?)',
      ['01JCMD', '01JNOTE', 'DELETE_NOTE', '{}', 'PENDING'],
    );

    const rows = await db.driver.getAll<{ attempts: number; conflict_json: string | null }>(
      'SELECT attempts, conflict_json FROM outbox',
    );
    expect(rows[0]).toEqual({ attempts: 0, conflict_json: null });
  });

  it('creates access_revocations with exactly the marker columns (AC6 E6-S5)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(await readAccessRevocationsColumns(db)).toEqual(ACCESS_REVOCATIONS_COLUMNS);

    // Одна строка на workspace: повторный барьер обновляет, а не добавляет.
    await db.driver.run(
      `INSERT INTO access_revocations (workspace_id, authorization_generation, purged_at)
       VALUES (?, ?, ?)`,
      ['01JWORKSPACE', 8, 1_760_000_000_000],
    );
    await db.driver.run(
      `INSERT INTO access_revocations (workspace_id, authorization_generation, purged_at)
       VALUES (?, ?, ?)
       ON CONFLICT(workspace_id) DO UPDATE SET
         authorization_generation = excluded.authorization_generation,
         purged_at = excluded.purged_at`,
      ['01JWORKSPACE', 9, 1_760_000_000_001],
    );

    const markers = await db.driver.getAll<{
      workspace_id: string;
      authorization_generation: number;
      purged_at: number;
    }>('SELECT workspace_id, authorization_generation, purged_at FROM access_revocations');
    expect(markers).toEqual([
      {
        workspace_id: '01JWORKSPACE',
        authorization_generation: 9,
        purged_at: 1_760_000_000_001,
      },
    ]);

    // Ни текста, ни контента: колонок для них не существует (AC6).
    expect(ACCESS_REVOCATIONS_COLUMNS.map(({ name }) => name)).toEqual([
      'workspace_id',
      'authorization_generation',
      'purged_at',
    ]);
  });

  it('creates schedules with exactly the six Schedule columns and the note index (AC1)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(await readSchedulesColumns(db)).toEqual(SCHEDULES_COLUMNS);

    // Индекс «на будущее» не создаётся: у таблицы ровно один явный индекс.
    const indexes = await db.driver.getAll<{ name: string; origin: string }>(
      "PRAGMA index_list('schedules')",
    );
    expect(indexes.filter(({ origin }) => origin === 'c').map(({ name }) => name)).toEqual([
      'idx_schedules_note',
    ]);

    const indexColumns = await db.driver.getAll<{
      seqno: number;
      name: string | null;
      key: number;
    }>("PRAGMA index_xinfo('idx_schedules_note')");
    expect(
      indexColumns
        .filter(({ key }) => key === 1)
        .sort((left, right) => left.seqno - right.seqno)
        .map(({ name }) => name),
    ).toEqual(['note_id']);

    // Одноразовое расписание: `recurrence` — NULL, дата серии — те же байты.
    await db.driver.run(
      `INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['01JSCHEDULE', '01JNOTE', 1, '2026-10-25', 'Pacific/Kiritimati', null],
    );

    const rows = await db.driver.getAll<{
      start_date: string;
      timezone: string;
      recurrence: string | null;
    }>('SELECT start_date, timezone, recurrence FROM schedules');
    expect(rows).toEqual([
      {
        start_date: '2026-10-25',
        timezone: 'Pacific/Kiritimati',
        recurrence: null,
      },
    ]);
  });

  it('creates occurrences with exactly the nine Occurrence columns and the range index (AC1)', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(await readOccurrencesColumns(db)).toEqual(OCCURRENCES_COLUMNS);

    const indexes = await db.driver.getAll<{ name: string; origin: string }>(
      "PRAGMA index_list('occurrences')",
    );
    expect(indexes.filter(({ origin }) => origin === 'c').map(({ name }) => name)).toEqual([
      'idx_occurrences_note_date',
    ]);

    const indexColumns = await db.driver.getAll<{
      seqno: number;
      name: string | null;
      key: number;
    }>("PRAGMA index_xinfo('idx_occurrences_note_date')");
    expect(
      indexColumns
        .filter(({ key }) => key === 1)
        .sort((left, right) => left.seqno - right.seqno)
        .map(({ name }) => name),
    ).toEqual(['note_id', 'local_date', 'id']);

    // `CHECK` на enum нет: незнакомое значение сервера обязано сохраниться
    // дословно, а не упасть на вставке (AD-38).
    await db.driver.run(
      `INSERT INTO occurrences (
        id, note_id, schedule_id, note_type, schedule_kind,
        local_date, status, checklist_state, version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'occ:v1:01JSCHEDULE00000000000000A:1:2026-10-25',
        '01JNOTE',
        '01JSCHEDULE',
        'AUDIO',
        'ZOMBIE',
        '2026-10-25',
        'PAUSED',
        '{"01JITEM":true}',
        4,
      ],
    );

    const rows = await db.driver.getAll<{
      note_type: string;
      schedule_kind: string;
      local_date: string;
      status: string;
      version: number;
    }>('SELECT note_type, schedule_kind, local_date, status, version FROM occurrences');
    expect(rows).toEqual([
      {
        note_type: 'AUDIO',
        schedule_kind: 'ZOMBIE',
        local_date: '2026-10-25',
        status: 'PAUSED',
        version: 4,
      },
    ]);
  });

  it('upgrades a v5 database with E1–E6 data to v8 without changing or losing a row (AC2)', async () => {
    const path = await createTemporaryDatabasePath();
    const raw = await openNodeDatabase(path);
    openedHandles.push(raw);

    // Ровно состояние базы Epic 1–6: применены миграции v1…v5.
    await applyMigrations(raw.driver, 0, MIGRATIONS.slice(0, 5));
    const versions = await raw.driver.getAll<{ user_version: number }>('PRAGMA user_version');
    expect(versions[0]?.user_version).toBe(5);

    await raw.driver.run(
      `INSERT INTO notes (
        id, workspace_id, title, type, lifecycle,
        note_generation, version, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['01JNOTE', '01JWORKSPACE', 'Title', 'CHECKLIST', 'READY', 3, 5, '{"id":"01JNOTE","type":"CHECKLIST"}', '2026-11-15T00:00:00.000Z'],
    );
    await raw.driver.run(
      'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, ?, ?, ?)',
      ['01JUSER', 'cursor-7', 'watermark-7', 12],
    );
    await raw.driver.run(
      'INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JNOTE', 3, new Uint8Array([0x00, 0x01, 0x02]), 2, '"ncb1.v6"', 79],
    );
    await raw.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JNOTE', 3, 1, new Uint8Array([0x02]), 1, 0],
    );
    // DS-строка E5: `acked = 0`, живёт до смены generation (поправка AD-34/Q1).
    await raw.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JNOTE', 3, 2, new Uint8Array([0x03]), 0, 0],
    );
    await raw.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JCMD', '01JNOTE', 'DELETE_NOTE', '{"commandId":"01JCMD","type":"DELETE_NOTE"}', 'PENDING', 2],
    );
    await raw.driver.run(
      'INSERT INTO access_revocations (workspace_id, authorization_generation, purged_at) VALUES (?, ?, ?)',
      ['01JWORKSPACE', 12, 1_760_000_000_000],
    );

    const before = await readE1E6Snapshot(raw.driver);
    // Снимок действительно непустой: иначе сравнение «до/после» ничего не докажет.
    for (const table of E1_E6_TABLES) {
      expect(before[table]?.length, table).toBeGreaterThan(0);
    }
    await raw.close();

    const db = await openTrackedDatabase(path);

    expect(db.schemaVersion).toBe(10);
    expect(await readUserVersion(db)).toBe(10);
    expect(await readSchedulesColumns(db)).toEqual(SCHEDULES_COLUMNS);
    expect(await readOccurrencesColumns(db)).toEqual(OCCURRENCES_COLUMNS);
    expect(await readWorkspacesColumns(db)).toEqual(WORKSPACES_COLUMNS);

    // Миграция E11-S7 (v10) намеренно переводит старые note-scoped команды в
    // терминальное локальное `LEGACY_UNSENT`; все остальные строки/поля
    // сохраняются. Сравниваем с этим единственным ожидаемым изменением.
    const legacyBefore = {
      ...before,
      outbox: before.outbox?.map((row) => ({ ...row, state: 'LEGACY_UNSENT' })),
    };
    expect(await readE1E6Snapshot(db.driver)).toEqual(legacyBefore);

    // `yjs_updates` старой сборки помечен как явный черновик; сами байты и
    // `acked`/`quarantined` не переписаны.
    const tail = await db.driver.getAll<{ seq: number; acked: number; draft: number }>(
      'SELECT seq, acked, draft FROM yjs_updates ORDER BY seq ASC',
    );
    expect(tail).toEqual([
      { seq: 1, acked: 1, draft: 0 },
      { seq: 2, acked: 0, draft: 1 },
    ]);
    const draftMarker = await db.driver.getAll<{
      note_id: string;
      generation: number;
      base_saved_revision: number;
    }>('SELECT note_id, generation, base_saved_revision FROM note_drafts');
    expect(draftMarker).toEqual([
      { note_id: '01JNOTE', generation: 3, base_saved_revision: -1 },
    ]);

    // Новые таблицы расписаний/occurrence/workspace пусты.
    for (const table of ['schedules', 'occurrences', 'workspaces'] as const) {
      const rows = await db.driver.getAll<{ total: number }>(
        `SELECT COUNT(*) AS total FROM ${table}`,
      );
      expect(rows[0]?.total, table).toBe(0);
    }

    // Повторный прогон — no-op: версия не растёт, данные не меняются.
    await expect(applyMigrations(db.driver, db.schemaVersion)).resolves.toBe(10);
    expect(await readUserVersion(db)).toBe(10);
    expect(await readE1E6Snapshot(db.driver)).toEqual(legacyBefore);
  });

  it('upgrades a v7 database with notes and a trash to v8 without losing a row (AC4 v8)', async () => {
    const path = await createTemporaryDatabasePath();
    const raw = await openNodeDatabase(path);
    openedHandles.push(raw);

    // Ровно состояние базы Epic 1–10 до v8: применены миграции v1…v7.
    await applyMigrations(raw.driver, 0, MIGRATIONS.slice(0, 7));
    const versions = await raw.driver.getAll<{ user_version: number }>('PRAGMA user_version');
    expect(versions[0]?.user_version).toBe(7);

    // Живая заметка и удалённая (корзина) — ровно те строки, которые v8 не имеет
    // права ни потерять, ни переписать: справочник папок добавляется рядом.
    await raw.driver.run(
      `INSERT INTO notes (
        id, workspace_id, title, type, lifecycle,
        note_generation, version, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['01JLIVE', '01JWORKSPACE', 'Live', 'TEXT', 'READY', 2, 4, '{"id":"01JLIVE"}', '2026-11-19T00:00:00.000Z'],
    );
    await raw.driver.run(
      `INSERT INTO notes (
        id, workspace_id, title, type, lifecycle,
        note_generation, version, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['01JTRASH', '01JWORKSPACE', null, 'CHECKLIST', 'TOMBSTONED', 3, 5, '{"id":"01JTRASH","deletedAt":"2026-11-20T00:00:00.000Z"}', '2026-11-20T00:00:00.000Z'],
    );
    await raw.close();

    const db = await openTrackedDatabase(path);

    expect(db.schemaVersion).toBe(10);
    expect(await readUserVersion(db)).toBe(10);
    // Колонки ровно из миграции v8: пять, PK по `id`, без `CHECK` на enum.
    expect(await readWorkspacesColumns(db)).toEqual(WORKSPACES_COLUMNS);

    // Заметки на месте — и в списке, и в корзине: миграция добавляет таблицу,
    // а не переписывает данные.
    const notes = await db.driver.getAll<{ id: string; lifecycle: string; title: string | null }>(
      'SELECT id, lifecycle, title FROM notes ORDER BY id ASC',
    );
    expect(notes).toEqual([
      { id: '01JLIVE', lifecycle: 'READY', title: 'Live' },
      { id: '01JTRASH', lifecycle: 'TOMBSTONED', title: null },
    ]);

    // Справочник создан пустым: имена появятся первым успешным чтением
    // `GET /workspaces`, а не миграцией.
    const directory = await db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM workspaces',
    );
    expect(directory[0]?.total).toBe(0);

    // Повторное открытие — no-op: версия не растёт.
    await expect(applyMigrations(db.driver, db.schemaVersion)).resolves.toBe(10);
    expect(await readUserVersion(db)).toBe(10);
  });

  it('upgrades a v3 database with E1–E5 data to the latest schema without losing a row (AC1)', async () => {
    const path = await createTemporaryDatabasePath();
    const raw = await openNodeDatabase(path);
    openedHandles.push(raw);

    // Ровно состояние базы Epic 1–5: применены миграции v1, v2 и v3.
    await applyMigrations(raw.driver, 0, [MIGRATIONS[0], MIGRATIONS[1], MIGRATIONS[2]]);
    const versions = await raw.driver.getAll<{ user_version: number }>('PRAGMA user_version');
    expect(versions[0]?.user_version).toBe(3);

    await raw.driver.run(
      `INSERT INTO notes (
        id, workspace_id, title, type, lifecycle,
        note_generation, version, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['01JNOTE', '01JWORKSPACE', 'Title', 'TEXT', 'READY', 3, 5, '{"id":"01JNOTE"}', '2026-11-13T00:00:00.000Z'],
    );
    await raw.driver.run(
      'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, ?, ?, ?)',
      ['01JUSER', 'cursor-3', 'watermark-3', 11],
    );
    await raw.driver.run(
      'INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JNOTE', 3, new Uint8Array([0x00, 0x01, 0x02]), 1, '"ncb1.v4"', 78],
    );
    await raw.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JNOTE', 3, 1, new Uint8Array([0x02]), 1, 0],
    );
    // DS-строка E5: `acked = 0` и живёт до смены generation (поправка AD-34/Q1).
    await raw.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JNOTE', 3, 2, new Uint8Array([0x03]), 0, 0],
    );
    await raw.close();

    const db = await openTrackedDatabase(path);

    expect(db.schemaVersion).toBe(10);
    expect(await readUserVersion(db)).toBe(10);
    expect(await readOutboxColumns(db)).toEqual(OUTBOX_COLUMNS);
    expect(await readAccessRevocationsColumns(db)).toEqual(ACCESS_REVOCATIONS_COLUMNS);

    // Ни одна строка E1–E5 не потеряна: миграция добавляет таблицу, а не данные.
    const notes = await db.driver.getAll<{ id: string; note_generation: number }>(
      'SELECT id, note_generation FROM notes',
    );
    expect(notes).toEqual([{ id: '01JNOTE', note_generation: 3 }]);

    const syncState = await db.driver.getAll<{ cursor: string; authorization_generation: number }>(
      'SELECT cursor, authorization_generation FROM sync_state',
    );
    expect(syncState).toEqual([{ cursor: 'cursor-3', authorization_generation: 11 }]);

    const snapshots = await db.driver.getAll<{ applied_seq: number; etag: string | null }>(
      'SELECT applied_seq, etag FROM yjs_snapshot',
    );
    expect(snapshots).toEqual([{ applied_seq: 1, etag: '"ncb1.v4"' }]);

    // `yjs_updates` остаётся шестиколоночной, DS-строка не тронута (AC1).
    expect(await readYjsUpdatesColumns(db)).toEqual(YJS_UPDATES_COLUMNS);
    const updates = await db.driver.getAll<{ seq: number; acked: number }>(
      'SELECT seq, acked FROM yjs_updates ORDER BY seq ASC',
    );
    expect(updates).toEqual([
      { seq: 1, acked: 1 },
      { seq: 2, acked: 0 },
    ]);

    const outbox = await db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM outbox',
    );
    expect(outbox[0]?.total).toBe(0);
  });

  it('upgrades a v4 database with E1–E5 data to the latest schema without losing a row (AC1, E6-S5)', async () => {
    const path = await createTemporaryDatabasePath();
    const raw = await openNodeDatabase(path);
    openedHandles.push(raw);

    // Ровно состояние базы Epic 1–5: применены миграции v1…v4.
    await applyMigrations(raw.driver, 0, [
      MIGRATIONS[0],
      MIGRATIONS[1],
      MIGRATIONS[2],
      MIGRATIONS[3],
    ]);
    const versions = await raw.driver.getAll<{ user_version: number }>('PRAGMA user_version');
    expect(versions[0]?.user_version).toBe(4);

    await raw.driver.run(
      `INSERT INTO notes (
        id, workspace_id, title, type, lifecycle,
        note_generation, version, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['01JNOTE', '01JWORKSPACE', 'Title', 'TEXT', 'READY', 3, 5, '{"id":"01JNOTE"}', '2026-11-14T00:00:00.000Z'],
    );
    await raw.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JCMD', '01JNOTE', 'DELETE_NOTE', '{"commandId":"01JCMD"}', 'PENDING', 0],
    );
    await raw.close();

    const db = await openTrackedDatabase(path);

    expect(db.schemaVersion).toBe(10);
    expect(await readUserVersion(db)).toBe(10);
    expect(await readAccessRevocationsColumns(db)).toEqual(ACCESS_REVOCATIONS_COLUMNS);

    // Миграция добавляет таблицу, а не данные: строки E1–E5 на месте.
    const notes = await db.driver.getAll<{ id: string }>('SELECT id FROM notes');
    expect(notes).toEqual([{ id: '01JNOTE' }]);

    const outbox = await db.driver.getAll<{ command_id: string; payload_json: string }>(
      'SELECT command_id, payload_json FROM outbox',
    );
    expect(outbox).toEqual([{ command_id: '01JCMD', payload_json: '{"commandId":"01JCMD"}' }]);

    const markers = await db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM access_revocations',
    );
    expect(markers[0]?.total).toBe(0);
  });

  it('upgrades a v2 database to the latest schema without losing v2 data (AC1)', async () => {
    const path = await createTemporaryDatabasePath();
    const raw = await openNodeDatabase(path);
    openedHandles.push(raw);

    // Ровно состояние базы Epic 1 + Epic 2: применены миграции v1 и v2.
    await applyMigrations(raw.driver, 0, [MIGRATIONS[0], MIGRATIONS[1]]);
    const versions = await raw.driver.getAll<{ user_version: number }>(
      'PRAGMA user_version',
    );
    expect(versions[0]?.user_version).toBe(2);

    await raw.driver.run(
      `INSERT INTO notes (
        id, workspace_id, title, type, lifecycle,
        note_generation, version, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['01JNOTE', '01JWORKSPACE', 'Title', 'TEXT', 'READY', 3, 5, '{"id":"01JNOTE"}', '2026-11-11T00:00:00.000Z'],
    );
    await raw.driver.run(
      'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, ?, ?, ?)',
      ['01JUSER', 'cursor-2', 'watermark-2', 9],
    );
    await raw.driver.run(
      'INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JNOTE', 3, new Uint8Array([0x00, 0x01, 0x02]), 4, '"ncb1.v2"', 77],
    );
    await raw.close();

    const db = await openTrackedDatabase(path);

    expect(db.schemaVersion).toBe(10);
    expect(await readUserVersion(db)).toBe(10);
    expect(await readYjsSnapshotColumns(db)).toEqual(YJS_SNAPSHOT_COLUMNS);
    expect(await readYjsUpdatesColumns(db)).toEqual(YJS_UPDATES_COLUMNS);

    const notes = await db.driver.getAll<{ id: string; title: string; note_generation: number }>(
      'SELECT id, title, note_generation FROM notes',
    );
    expect(notes).toEqual([{ id: '01JNOTE', title: 'Title', note_generation: 3 }]);

    const syncState = await db.driver.getAll<{
      user_id: string;
      cursor: string;
      watermark: string;
      authorization_generation: number;
    }>(
      'SELECT user_id, cursor, watermark, authorization_generation FROM sync_state',
    );
    expect(syncState).toEqual([
      {
        user_id: '01JUSER',
        cursor: 'cursor-2',
        watermark: 'watermark-2',
        authorization_generation: 9,
      },
    ]);

    const snapshots = await db.driver.getAll<{
      state: Uint8Array;
      applied_seq: number;
      etag: string | null;
      last_used_at: number;
    }>('SELECT state, applied_seq, etag, last_used_at FROM yjs_snapshot');

    expect(snapshots).toEqual([
      {
        state: new Uint8Array([0x00, 0x01, 0x02]),
        applied_seq: 4,
        etag: '"ncb1.v2"',
        last_used_at: 77,
      },
    ]);

    const updates = await db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM yjs_updates',
    );
    expect(updates[0]?.total).toBe(0);
  });

  it('upgrades a v1 database to the latest schema without losing projection rows', async () => {
    const path = await createTemporaryDatabasePath();
    const raw = await openNodeDatabase(path);
    openedHandles.push(raw);

    // Ровно состояние базы Epic 1: применена только миграция v1.
    await applyMigrations(raw.driver, 0, [MIGRATIONS[0]]);
    const versions = await raw.driver.getAll<{ user_version: number }>(
      'PRAGMA user_version',
    );
    expect(versions[0]?.user_version).toBe(1);

    await raw.driver.run(
      `INSERT INTO notes (
        id, workspace_id, title, type, lifecycle,
        note_generation, version, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['01JNOTE', '01JWORKSPACE', 'Title', 'TEXT', 'READY', 1, 3, '{"id":"01JNOTE"}', '2026-11-11T00:00:00.000Z'],
    );
    await raw.driver.run(
      'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, ?, ?, ?)',
      ['01JUSER', 'cursor-1', 'watermark-1', 7],
    );
    await raw.close();

    const db = await openTrackedDatabase(path);

    expect(db.schemaVersion).toBe(10);
    expect(await readUserVersion(db)).toBe(10);
    expect(await readYjsSnapshotColumns(db)).toEqual(YJS_SNAPSHOT_COLUMNS);

    const notes = await db.driver.getAll<{ id: string; title: string }>(
      'SELECT id, title FROM notes',
    );
    expect(notes).toEqual([{ id: '01JNOTE', title: 'Title' }]);

    const syncState = await db.driver.getAll<{
      user_id: string;
      cursor: string;
      watermark: string;
      authorization_generation: number;
    }>(
      'SELECT user_id, cursor, watermark, authorization_generation FROM sync_state',
    );
    expect(syncState).toEqual([
      {
        user_id: '01JUSER',
        cursor: 'cursor-1',
        watermark: 'watermark-1',
        authorization_generation: 7,
      },
    ]);

    // Новая таблица пуста: миграция создаёт схему, а не данные.
    const snapshots = await db.driver.getAll<{ count: number }>(
      'SELECT COUNT(*) AS count FROM yjs_snapshot',
    );
    expect(snapshots[0]?.count).toBe(0);
  });

  it('does not migrate a second time when the database is reopened (AC5)', async () => {
    const path = await createTemporaryDatabasePath();
    const first = await openTrackedDatabase(path);

    await first.driver.run(
      `INSERT INTO notes (
        id, workspace_id, title, type, lifecycle,
        note_generation, version, raw_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['01JNOTE', '01JWORKSPACE', 'Title', 'TEXT', 'READY', 1, 3, '{"id":"01JNOTE"}', '2026-11-11T00:00:00.000Z'],
    );

    const schemaBefore = await first.driver.getAll<{ schema_version: number }>(
      'PRAGMA schema_version',
    );
    const columnsBefore = await readNotesColumns(first);
    await first.close();

    const second = await openTrackedDatabase(path);

    expect(second.schemaVersion).toBe(10);
    expect(await readUserVersion(second)).toBe(10);

    const schemaAfter = await second.driver.getAll<{ schema_version: number }>(
      'PRAGMA schema_version',
    );
    expect(schemaAfter).toEqual(schemaBefore);
    expect(await readNotesColumns(second)).toEqual(columnsBefore);

    const rows = await second.driver.getAll<{ count: number }>(
      'SELECT COUNT(*) AS count FROM notes',
    );
    expect(rows[0]?.count).toBe(1);
  });

  it('rejects a database from a newer schema without touching it (AC6)', async () => {
    const path = await createTemporaryDatabasePath();
    const raw = await openNodeDatabase(path);
    await raw.driver.exec('PRAGMA user_version = 99');
    await raw.close();

    const handle = await openNodeDatabase(path);

    let thrown: unknown;
    try {
      await openDatabase(handle);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(SchemaNewerThanAppError);
    expect((thrown as SchemaNewerThanAppError).schemaVersion).toBe(99);
    expect((thrown as SchemaNewerThanAppError).supportedVersion).toBe(10);

    // Неудачное открытие закрывает соединение, чтобы не держать файл.
    await expect(handle.driver.getAll('PRAGMA user_version')).rejects.toThrow();

    const inspector = await openNodeDatabase(path);
    openedHandles.push(inspector);

    const versions = await inspector.driver.getAll<{ user_version: number }>(
      'PRAGMA user_version',
    );
    expect(versions[0]?.user_version).toBe(99);

    const modes = await inspector.driver.getAll<{ journal_mode: string }>(
      'PRAGMA journal_mode',
    );
    expect(modes[0]?.journal_mode).toBe('delete');

    const tables = await inspector.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    expect(tables).toEqual([]);
  });

  it('applies pending migrations in ascending version order (AC5)', async () => {
    const raw = await openNodeDatabase(await createTemporaryDatabasePath());
    openedHandles.push(raw);

    const applied: number[] = [];
    const migrations: readonly Migration[] = [
      {
        version: 1,
        name: 'first',
        async up(driver: SqlDriver): Promise<void> {
          applied.push(1);
          await driver.exec('CREATE TABLE first_table (id TEXT)');
        },
      },
      {
        version: 2,
        name: 'second',
        async up(driver: SqlDriver): Promise<void> {
          applied.push(2);
          await driver.exec('CREATE TABLE second_table (id TEXT)');
        },
      },
    ];

    const version = await applyMigrations(raw.driver, 0, migrations);

    expect(version).toBe(2);
    expect(applied).toEqual([1, 2]);

    const rows = await raw.driver.getAll<{ user_version: number }>('PRAGMA user_version');
    expect(rows[0]?.user_version).toBe(2);
  });

  it('refuses to skip a migration version (AC6)', async () => {
    const raw = await openNodeDatabase(await createTemporaryDatabasePath());
    openedHandles.push(raw);

    const migrations: readonly Migration[] = [
      {
        version: 1,
        name: 'first',
        async up(driver: SqlDriver): Promise<void> {
          await driver.exec('CREATE TABLE first_table (id TEXT)');
        },
      },
      {
        version: 3,
        name: 'third',
        async up(driver: SqlDriver): Promise<void> {
          await driver.exec('CREATE TABLE third_table (id TEXT)');
        },
      },
    ];

    await expect(applyMigrations(raw.driver, 0, migrations)).rejects.toThrow(
      /cannot be applied/,
    );

    const rows = await raw.driver.getAll<{ user_version: number }>('PRAGMA user_version');
    expect(rows[0]?.user_version).toBe(1);

    const tables = await raw.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    expect(tables.map(({ name }) => name)).toEqual(['first_table']);
  });

  it('declares only forward migrations, numbered from 1 consecutively without gaps (AC1)', () => {
    const versions = MIGRATIONS.map(({ version }) => version);

    expect(versions[0]).toBe(1);
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toEqual([...versions].sort((left, right) => left - right));
    // Подряд без дырок: версия `i`-й миграции равна `i + 1`, а не «растёт».
    expect(versions).toEqual(versions.map((_, index) => index + 1));

    for (const migration of MIGRATIONS) {
      expect(Object.keys(migration)).not.toContain('down');
      expect(typeof migration.up).toBe('function');
    }
  });

  it('reports the latest schema version as 10 (AC1)', () => {
    expect(LATEST_SCHEMA_VERSION).toBe(10);
    expect(MIGRATIONS.map(({ name }) => name)).toEqual([
      'init',
      'yjs_snapshot',
      'yjs_updates',
      'outbox',
      'access_revocations',
      'schedules',
      'occurrences',
      'workspaces',
      'saved_revisions',
      'offline_drafts',
    ]);
  });
});

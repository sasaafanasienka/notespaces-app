import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { SchemaNewerThanAppError, type Db, type SqlDriver } from '../../db/driver';
import { openNodeDatabase } from '../../db/nodeDriver';
import { openDatabase } from '../../db/openDatabase';
import { MIGRATIONS, type Migration } from '../index';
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
  it('applies migrations from scratch and lands on schema version 1', async () => {
    const db = await openTrackedDatabase(await createTemporaryDatabasePath());

    expect(db.schemaVersion).toBe(1);
    expect(await readUserVersion(db)).toBe(1);

    const tables = await db.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    expect(tables.map(({ name }) => name)).toEqual(['notes', 'sync_state']);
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

    expect(second.schemaVersion).toBe(1);
    expect(await readUserVersion(second)).toBe(1);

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
    expect((thrown as SchemaNewerThanAppError).supportedVersion).toBe(1);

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

  it('declares only forward migrations, numbered from 1 without gaps (AC6)', () => {
    const versions = MIGRATIONS.map(({ version }) => version);

    expect(versions[0]).toBe(1);
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions).toEqual([...versions].sort((left, right) => left - right));

    for (const migration of MIGRATIONS) {
      expect(Object.keys(migration)).not.toContain('down');
      expect(typeof migration.up).toBe('function');
    }
  });
});

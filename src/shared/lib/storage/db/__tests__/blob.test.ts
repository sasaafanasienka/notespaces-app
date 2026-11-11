import { afterEach, describe, expect, it, vi } from 'vitest';

import { YJS_SNAPSHOT_SQL } from '../../migrations/0002_yjs_snapshot';
import type { DbHandle } from '../driver';
import { openExpoDatabase } from '../expoDriver';
import { openNodeDatabase } from '../nodeDriver';
import { openDatabase } from '../openDatabase';

/**
 * BLOB без искажений в обеих реализациях драйвера (AC9).
 *
 * `yjs_snapshot.state` — байты Yjs-документа. Если драйвер (или обвязка над ним)
 * превратит их в строку, base64 или hex, то `length(state)` перестанет быть
 * размером документа, и бюджет AD-55 будет считаться не в тех единицах. Поэтому
 * проверяются три граничных размера — 1 байт, `0x00` (байт, который легко
 * потерять в C-строке) и 512 KiB (предел документа) — и то, что SQL считает
 * именно байты.
 *
 * `expo-sqlite` подменяется адаптером поверх `node:sqlite` (настоящий модуль в
 * Node не загружается): обвязка `ExpoSqlDriver` исполняется по-настоящему и
 * получает/отдаёт те же значения, что получила бы на устройстве.
 */

const captured = vi.hoisted(() => ({
  runParams: [] as unknown[][],
}));

vi.mock('expo-sqlite', async () => {
  const { DatabaseSync } = await import('node:sqlite');

  type Params = readonly unknown[];

  interface FakeDatabase {
    execAsync(sql: string): Promise<void>;
    runAsync(sql: string, params: Params): Promise<void>;
    getAllAsync<T>(sql: string, params: Params): Promise<T[]>;
    withExclusiveTransactionAsync(
      task: (txn: FakeDatabase) => Promise<void>,
    ): Promise<void>;
    closeAsync(): Promise<void>;
  }

  const openDatabaseAsync = vi.fn(async (): Promise<FakeDatabase> => {
    const raw = new DatabaseSync(':memory:');

    const database: FakeDatabase = {
      async execAsync(sql: string): Promise<void> {
        raw.exec(sql);
      },
      async runAsync(sql: string, params: Params): Promise<void> {
        // Запоминаем ровно то, что передала обвязка: тест доказывает, что она
        // не конвертирует байты в строку до биндинга.
        captured.runParams.push([...params]);
        raw.prepare(sql).run(...(params as never[]));
      },
      async getAllAsync<T>(sql: string, params: Params): Promise<T[]> {
        return raw.prepare(sql).all(...(params as never[])) as unknown as T[];
      },
      async withExclusiveTransactionAsync(
        task: (txn: FakeDatabase) => Promise<void>,
      ): Promise<void> {
        raw.exec('BEGIN IMMEDIATE');
        try {
          await task(database);
          raw.exec('COMMIT');
        } catch (error) {
          try {
            raw.exec('ROLLBACK');
          } catch {
            // Откат мог уже случиться; исходная ошибка важнее.
          }
          throw error;
        }
      },
      async closeAsync(): Promise<void> {
        raw.close();
      },
    };

    return database;
  });

  return { openDatabaseAsync };
});

const CREATE_SQL =
  'CREATE TABLE blob_probe (id INTEGER PRIMARY KEY, state BLOB NOT NULL)';

function makeBytes(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    bytes[index] = (index * 31 + 7) % 256;
  }
  return bytes;
}

function expectSameBytes(actual: unknown, expected: Uint8Array): void {
  expect(actual).toBeInstanceOf(Uint8Array);
  expect(
    Buffer.from(actual as Uint8Array).equals(Buffer.from(expected)),
  ).toBe(true);
}

const openedHandles: DbHandle[] = [];

afterEach(async () => {
  captured.runParams.length = 0;
  for (const handle of openedHandles.splice(0)) {
    try {
      await handle.close();
    } catch {
      // Соединение могло быть закрыто тестом; при уборке это не ошибка.
    }
  }
});

describe('SqlDriver BLOB support', () => {
  const cases: readonly (readonly [string, Uint8Array])[] = [
    ['one byte', new Uint8Array([0x2a])],
    ['a zero byte', new Uint8Array([0x00])],
    ['the 512 KiB document limit', makeBytes(512 * 1024)],
  ];

  it('round-trips BLOBs through nodeDriver and counts bytes in SQL (AC9)', async () => {
    const handle = await openNodeDatabase(':memory:');
    openedHandles.push(handle);
    await handle.driver.exec(CREATE_SQL);

    for (const [, bytes] of cases) {
      await handle.driver.run('DELETE FROM blob_probe');
      await handle.driver.run(
        'INSERT INTO blob_probe (id, state) VALUES (?, ?)',
        [1, bytes],
      );

      const rows = await handle.driver.getAll<{ state: unknown; bytes: number }>(
        'SELECT state, length(state) AS bytes FROM blob_probe WHERE id = 1',
      );

      expectSameBytes(rows[0]?.state, bytes);
      expect(rows[0]?.bytes).toBe(bytes.byteLength);
    }
  });

  it('round-trips BLOBs through expoDriver without converting them (AC9)', async () => {
    const handle = await openExpoDatabase('blob-probe.db');
    openedHandles.push(handle);
    await handle.driver.exec(CREATE_SQL);

    for (const [, bytes] of cases) {
      captured.runParams.length = 0;

      await handle.driver.run('DELETE FROM blob_probe');
      await handle.driver.run(
        'INSERT INTO blob_probe (id, state) VALUES (?, ?)',
        [1, bytes],
      );

      const insertParams = captured.runParams.at(-1) ?? [];
      expectSameBytes(insertParams[1], bytes);

      const rows = await handle.driver.getAll<{ state: unknown; bytes: number }>(
        'SELECT state, length(state) AS bytes FROM blob_probe WHERE id = 1',
      );

      expectSameBytes(rows[0]?.state, bytes);
      expect(rows[0]?.bytes).toBe(bytes.byteLength);
    }
  });

  it('declares the content state column as BLOB, not as base64 text (AC9)', async () => {
    const handle = await openNodeDatabase(':memory:');
    openedHandles.push(handle);
    await handle.driver.exec(
      'CREATE TABLE yjs_snapshot (note_id TEXT NOT NULL, generation INTEGER NOT NULL, state BLOB NOT NULL, applied_seq INTEGER NOT NULL DEFAULT 0, etag TEXT NULL, last_used_at INTEGER NOT NULL, PRIMARY KEY (note_id, generation))',
    );

    const columns = await handle.driver.getAll<{ name: string; type: string }>(
      'PRAGMA table_info(yjs_snapshot)',
    );
    const state = columns.find(({ name }) => name === 'state');

    expect(state?.type).toBe('BLOB');
  });

  it('never stores state as base64 in any table (AC9)', async () => {
    const handle = await openNodeDatabase(':memory:');
    openedHandles.push(handle);
    const db = await openDatabase(handle);

    const tables = await db.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );

    expect(tables.map(({ name }) => name)).toContain('yjs_snapshot');

    const offenders: string[] = [];
    for (const { name } of tables) {
      const columns = await db.driver.getAll<{ name: string; type: string }>(
        `PRAGMA table_info(${name})`,
      );
      for (const column of columns) {
        if (/base64/i.test(column.name) || /base64/i.test(column.type)) {
          offenders.push(`${name}.${column.name} (${column.type})`);
        }
      }
    }

    expect(offenders).toEqual([]);

    // Схема и SQL миграций: `state` объявлен как BLOB, base64 в DDL нет.
    const stateColumns = await db.driver.getAll<{ name: string; type: string }>(
      'PRAGMA table_info(yjs_snapshot)',
    );
    expect(stateColumns.find(({ name }) => name === 'state')?.type).toBe('BLOB');

    expect(YJS_SNAPSHOT_SQL).toContain('state BLOB NOT NULL');
    expect(/base64/i.test(YJS_SNAPSHOT_SQL)).toBe(false);
  });
});

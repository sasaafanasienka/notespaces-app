import * as expoSqlite from 'expo-sqlite';
import { describe, expect, it, vi } from 'vitest';

import { openAppDatabase, SchemaNewerThanAppError, type Db, type SqlDriver } from '../../index';

/**
 * Проверка ленивого единственного соединения (AC1) и публичного API среза.
 *
 * `expo-sqlite` подменяется адаптером поверх `node:sqlite`: настоящий модуль в
 * Node не загружается (у него нативные привязки), а тест проверяет именно то,
 * ради чего срез существует — что `openAppDatabase` открывает базу один раз и
 * дальше отдаёт тот же экземпляр, прогнав реальные прагмы и миграции.
 */
vi.mock('expo-sqlite', async () => {
  const { DatabaseSync } = await import('node:sqlite');

  type Params = readonly (string | number | null)[];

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
        raw.prepare(sql).run(...params);
      },
      async getAllAsync<T>(sql: string, params: Params): Promise<T[]> {
        return raw.prepare(sql).all(...params) as unknown as T[];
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

describe('openAppDatabase', () => {
  it('opens the database once and reuses the same instance (AC1)', async () => {
    const first: Db = await openAppDatabase();
    const second = await openAppDatabase();

    expect(second).toBe(first);
    expect(first.schemaVersion).toBe(3);
    expect(vi.mocked(expoSqlite.openDatabaseAsync)).toHaveBeenCalledTimes(1);
  });

  it('exposes the driver contract from the slice API (AC1)', async () => {
    const db = await openAppDatabase();
    const driver: SqlDriver = db.driver;

    const rows = await driver.getAll<{ user_version: number }>('PRAGMA user_version');
    expect(rows[0]?.user_version).toBe(3);
  });

  it('keeps the node test driver out of the public API (AC1, AC2)', async () => {
    const api = await import('../../index');

    expect(typeof api.openAppDatabase).toBe('function');
    expect(new SchemaNewerThanAppError(2, 1)).toBeInstanceOf(Error);
    expect(Object.keys(api)).not.toContain('openNodeDatabase');
    expect(Object.keys(api)).not.toContain('nodeDriver');
  });
});

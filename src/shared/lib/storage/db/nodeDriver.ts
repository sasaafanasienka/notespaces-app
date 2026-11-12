/**
 * Драйвер для тестов на встроенном `node:sqlite` (Node 22+).
 *
 * Смысл: миграции и схему проверяем на настоящем SQLite без устройства,
 * нативного модуля и сети. Это тот же SQL-диалект, что и у `expo-sqlite`, но
 * другой биндинг, поэтому драйвер сознательно НЕ попадает в публичный API
 * среза: `src/shared/lib/storage/index.ts` его не реэкспортирует, и Metro не
 * втянет `node:sqlite` в бандл приложения. Тесты импортируют файл напрямую.
 *
 * `node:sqlite` в закреплённой Node 22.23.4 работает без флага и печатает
 * `ExperimentalWarning`; новых зависимостей для него не нужно (AC2).
 */

import { DatabaseSync } from 'node:sqlite';

import type { DbHandle, SqlDriver, SqlParams } from './driver';
import { createWriterQueue } from './writerQueue';

/** Обёртка над `node:sqlite`, приводящая его синхронный API к `SqlDriver`. */
class NodeSqlDriver implements SqlDriver {
  private readonly exclusive = createWriterQueue();

  constructor(private readonly database: DatabaseSync) {}

  async exec(sql: string): Promise<void> {
    this.database.exec(sql);
  }

  async run(sql: string, params: SqlParams = []): Promise<void> {
    this.database.prepare(sql).run(...params);
  }

  async getAll<T>(sql: string, params: SqlParams = []): Promise<T[]> {
    return this.database.prepare(sql).all(...params) as unknown as T[];
  }

  async withExclusiveTransaction<T>(
    task: (tx: SqlDriver) => Promise<T>,
  ): Promise<T> {
    // Очередь писателя (AD-25): второе `BEGIN IMMEDIATE` на том же соединении
    // иначе попадает внутрь первой транзакции и падает, а не ждёт.
    return this.exclusive(async () => {
      this.database.exec('BEGIN IMMEDIATE');

      try {
        const result = await task(this);
        this.database.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          this.database.exec('ROLLBACK');
        } catch {
          // Откат мог уже произойти (например, SQLite закрыл транзакцию сам);
          // исходная ошибка важнее и не должна быть затёрта ошибкой отката.
        }
        throw error;
      }
    });
  }
}

/**
 * Открывает файл (`':memory:'` тоже подходит) для тестов. Файл остаётся за
 * вызывающим: его нужно закрыть через `close`, иначе на Windows временный
 * каталог не удалится.
 */
export async function openNodeDatabase(filename: string): Promise<DbHandle> {
  const database = new DatabaseSync(filename);

  return {
    driver: new NodeSqlDriver(database),
    close: async () => {
      database.close();
    },
  };
}

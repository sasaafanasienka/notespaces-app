/**
 * Подменённый `expo-sqlite` поверх `node:sqlite` (E3H-S4, AC1).
 *
 * Настоящий модуль в Node не загружается — у него нативные привязки, — а тестам
 * нужно, чтобы `openAppDatabase` открывал **настоящую** базу: прагмы, версия
 * схемы и миграции идут тем же путём, что в приложении. Поэтому тест подменяет
 * только открыватель, а драйвер остаётся честным: `node:sqlite` с теми же
 * четырьмя методами, что у `expo-sqlite`.
 *
 * Файл лежит в `src/test` и в бандл не попадает: его импортируют только
 * `vi.mock('expo-sqlite')`-фабрики. Иначе каждая стори писала бы свой адаптер и
 * расходилась с остальными в мелочах вроде отката транзакции.
 */

import { DatabaseSync } from 'node:sqlite';

/** Параметры запроса: те же значения, что принимает драйвер приложения. */
export type FakeExpoSqlParams = readonly (string | number | null | Uint8Array)[];

/** Минимум `expo-sqlite`, который использует `ExpoSqlDriver`. */
export interface FakeExpoSqlDatabase {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params: FakeExpoSqlParams): Promise<void>;
  getAllAsync<T>(sql: string, params: FakeExpoSqlParams): Promise<T[]>;
  withExclusiveTransactionAsync(
    task: (txn: FakeExpoSqlDatabase) => Promise<void>,
  ): Promise<void>;
  closeAsync(): Promise<void>;
}

/**
 * Открывает пустую базу в памяти.
 *
 * `:memory:` здесь, а не файл: тест проверяет открытие и повтор открытия, а не
 * журнал; база на файле нужна только замерам (`openTestDatabase`).
 */
export function createFakeExpoDatabase(): FakeExpoSqlDatabase {
  const raw = new DatabaseSync(':memory:');

  const database: FakeExpoSqlDatabase = {
    async execAsync(sql: string): Promise<void> {
      raw.exec(sql);
    },
    async runAsync(sql: string, params: FakeExpoSqlParams): Promise<void> {
      raw.prepare(sql).run(...params);
    },
    async getAllAsync<T>(sql: string, params: FakeExpoSqlParams): Promise<T[]> {
      return raw.prepare(sql).all(...params) as unknown as T[];
    },
    async withExclusiveTransactionAsync(
      task: (txn: FakeExpoSqlDatabase) => Promise<void>,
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
}

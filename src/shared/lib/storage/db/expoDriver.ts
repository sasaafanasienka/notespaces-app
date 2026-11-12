/**
 * Драйвер приложения на `expo-sqlite`.
 *
 * Здесь живёт вся нативная привязка: остальной срез знает только `SqlDriver`.
 * Имя файла — одно на приложение (AD-25: одно хранилище): отдельной базы для
 * проекции или контента не появляется.
 *
 * Транзакции — только `withExclusiveTransactionAsync` (AD-25): неэксклюзивный
 * вариант пускает в транзакцию чужие запросы и ломает сериализацию писателя.
 */

import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

import { BUSY_TIMEOUT_MS, type DbHandle, type SqlDriver, type SqlParams } from './driver';
import { createWriterQueue } from './writerQueue';

/** Имя файла базы в каталоге приложения. */
export const APP_DATABASE_NAME = 'notespaces.db';

/** Обёртка над `expo-sqlite`, приводящая его API к `SqlDriver`. */
class ExpoSqlDriver implements SqlDriver {
  private readonly exclusive = createWriterQueue();

  constructor(private readonly database: SQLiteDatabase) {}

  async exec(sql: string): Promise<void> {
    await this.database.execAsync(sql);
  }

  async run(sql: string, params: SqlParams = []): Promise<void> {
    await this.database.runAsync(sql, [...params]);
  }

  async getAll<T>(sql: string, params: SqlParams = []): Promise<T[]> {
    return this.database.getAllAsync<T>(sql, [...params]);
  }

  async withExclusiveTransaction<T>(
    task: (tx: SqlDriver) => Promise<T>,
  ): Promise<T> {
    // Очередь писателя (AD-25): даже на отдельном соединении вторая транзакция
    // ждёт первую, а не упирается в `SQLITE_BUSY`. Порядок записи становится
    // порядком вызова, а не порядком, в котором кому повезло.
    return this.exclusive(async () => {
      let outcome: { value: T } | undefined;

      await this.database.withExclusiveTransactionAsync(async (txn) => {
        const transaction = new ExpoSqlDriver(txn);
        // Эксклюзивная транзакция идёт на отдельном соединении, которое
        // `expo-sqlite` открывает под капотом. `busy_timeout` — прагма
        // соединения, поэтому на нём её нужно выставить заново: иначе первая же
        // блокировка писателя вернёт `SQLITE_BUSY` сразу, без ожидания.
        await transaction.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
        outcome = { value: await task(transaction) };
      });

      if (outcome === undefined) {
        throw new Error('Exclusive transaction finished without a result');
      }

      return outcome.value;
    });
  }
}

/**
 * Открывает (или создаёт) файл базы приложения. Соединение не разделяется
 * между вызовами — этим занимается `openAppDatabase` в `openDatabase.ts`.
 */
export async function openExpoDatabase(
  name: string = APP_DATABASE_NAME,
): Promise<DbHandle> {
  const database = await openDatabaseAsync(name);

  return {
    driver: new ExpoSqlDriver(database),
    close: () => database.closeAsync(),
  };
}

/**
 * Открытие базы приложения: прагмы соединения, проверка версии, миграции.
 *
 * Порядок намеренный (AC3, AC6):
 * 1. `busy_timeout` — параметр соединения, файл не меняет;
 * 2. чтение `user_version` и fail-fast, если база новее приложения, — до любых
 *    записей, чтобы более новая схема осталась нетронутой;
 * 3. `journal_mode = WAL` — режим записи включается до первой транзакции;
 * 4. миграции только вперёд.
 */

import { applyMigrations, assertSchemaVersionSupported, readSchemaVersion } from '../migrations/migrate';
import { BUSY_TIMEOUT_MS, type Db, type DbHandle } from './driver';

/**
 * Доводит соединение до готовой к работе базы: прагмы, проверка версии,
 * миграции. Один и тот же путь используется приложением и тестами, отличается
 * только драйвер.
 */
export async function openDatabase(handle: DbHandle): Promise<Db> {
  const { driver, close } = handle;

  try {
    await driver.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);

    const currentVersion = await readSchemaVersion(driver);
    assertSchemaVersionSupported(currentVersion);

    await driver.exec('PRAGMA journal_mode = WAL');

    const schemaVersion = await applyMigrations(driver, currentVersion);

    return { driver, schemaVersion, close };
  } catch (error) {
    // Неудачное открытие не оставляет за собой открытый файл: база новее
    // приложения бросает ошибку до первой записи, и держать соединение незачем.
    try {
      await close();
    } catch {
      // Ошибка закрытия не должна затирать исходную причину отказа.
    }
    throw error;
  }
}

let appDatabase: Promise<Db> | undefined;

async function openApplicationDatabase(): Promise<Db> {
  // Импорт нативной привязки ленивый: модуль среза импортируют и тесты, а
  // `expo-sqlite` в Node не загружается вовсе. Приложению это не мешает —
  // соединение и так открывается при первом обращении к базе.
  const { openExpoDatabase } = await import('./expoDriver');
  return openDatabase(await openExpoDatabase());
}

/**
 * Единственное ленивое соединение приложения на процесс (AC1).
 *
 * Соединение создаётся при первом вызове, повторный вызов возвращает тот же
 * промис и, следовательно, тот же экземпляр `Db`. Отказ открытия тоже
 * кэшируется: повторять половину миграций на том же процессе не нужно, а
 * перезапуск приложения начинается с чистого модуля.
 */
export function openAppDatabase(): Promise<Db> {
  appDatabase ??= openApplicationDatabase();
  return appDatabase;
}

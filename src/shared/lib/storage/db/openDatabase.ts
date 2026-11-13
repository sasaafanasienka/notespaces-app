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

/**
 * Запомненное открытие уже отвергнуто (E3H-S4, AC1).
 *
 * `Promise` не отдаёт своё состояние синхронно, поэтому «забыть отказ» не может
 * решить, отвергнут ли промис, только по переменной: очистка на живом
 * соединении означала бы вторую базу в том же процессе (AD-25). Признак
 * ставится обработчиком отказа и снимается обработчиком успеха — ровно в тех же
 * двух местах, где промис получает исход.
 */
let appDatabaseRejected = false;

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
 *
 * Кэшированный отказ — не приговор навсегда (E3H-S4, AC1): временную ошибку
 * снимает `forgetRejectedAppDatabase`, и следующее обращение открывает базу
 * заново. Успешное соединение при этом остаётся единственным: сброс не трогает
 * разрешённый промис.
 */
export function openAppDatabase(): Promise<Db> {
  appDatabase ??= openApplicationDatabase().then(
    (db) => {
      appDatabaseRejected = false;
      return db;
    },
    (error: unknown) => {
      appDatabaseRejected = true;
      throw error;
    },
  );

  return appDatabase;
}

/**
 * Забывает запомненный отказ открытия (E3H-S4, AC1).
 *
 * Возвращает `true`, только если очищен **отвергнутый** промис: незавершённое
 * открытие и живая база не трогаются, иначе одно соединение на процесс
 * перестало бы быть одним. Вызывается действием повтора списка — через дверь
 * `entities/note`, а не из страницы (AD-50).
 */
export function forgetRejectedAppDatabase(): boolean {
  if (appDatabase === undefined || !appDatabaseRejected) {
    return false;
  }

  appDatabase = undefined;
  appDatabaseRejected = false;

  return true;
}

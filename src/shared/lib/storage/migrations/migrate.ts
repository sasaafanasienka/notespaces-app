/**
 * Применение миграций по `PRAGMA user_version`.
 *
 * Правила (AC5, AC6):
 * - версия читается из самой базы, а не из кода — это единственный способ
 *   отличить «пустая база» от «уже мигрированная»;
 * - база новее приложения — ошибка, а не повод что-то понижать: ни отката, ни
 *   перезаписи `user_version` не происходит;
 * - каждая миграция и повышение `user_version` — одна эксклюзивная транзакция,
 *   поэтому падение посередине оставляет базу на прежней версии;
 * - `user_version` присваивается только целым числом из реестра, поэтому
 *   подстановка в `PRAGMA` не может принести чужой SQL.
 */

import { SchemaNewerThanAppError, type SqlDriver } from '../db/driver';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, type Migration } from './index';

/** Читает `PRAGMA user_version`; пустая база отвечает нулём. */
export async function readSchemaVersion(driver: SqlDriver): Promise<number> {
  const rows = await driver.getAll<{ user_version: number }>('PRAGMA user_version');
  const version = rows[0]?.user_version;

  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw new Error(`Unexpected PRAGMA user_version value: ${String(version)}`);
  }

  return version;
}

/** Fail-fast, если база новее известной схемы (AC6). */
export function assertSchemaVersionSupported(schemaVersion: number): void {
  if (schemaVersion > LATEST_SCHEMA_VERSION) {
    throw new SchemaNewerThanAppError(schemaVersion, LATEST_SCHEMA_VERSION);
  }
}

/**
 * Применяет все миграции новее `currentVersion` по порядку и возвращает
 * итоговую версию схемы. Повторный вызов на актуальной базе — no-op (AC5).
 *
 * Список миграций — параметр, а не жёстко зашитый реестр: так порядок и запрет
 * перепрыгнуть версию проверяются тестом на подставленном списке, а не только
 * на единственной существующей миграции. Приложение всегда передаёт реестр.
 */
export async function applyMigrations(
  driver: SqlDriver,
  currentVersion: number,
  migrations: readonly Migration[] = MIGRATIONS,
): Promise<number> {
  let version = currentVersion;

  for (const migration of migrations) {
    if (migration.version <= version) {
      continue;
    }

    if (migration.version !== version + 1) {
      throw new Error(
        `Migration ${migration.version} cannot be applied to schema version ${version}`,
      );
    }

    await driver.withExclusiveTransaction(async (tx) => {
      await migration.up(tx);
      await tx.exec(`PRAGMA user_version = ${migration.version}`);
    });

    version = migration.version;
  }

  return version;
}

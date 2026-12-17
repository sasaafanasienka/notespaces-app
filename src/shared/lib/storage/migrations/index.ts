/**
 * Реестр миграций схемы (AD-25: только вперёд).
 *
 * Список — единственный источник и версии схемы, и порядка применения.
 * `MIGRATIONS` упорядочен по возрастанию `version`, версии идут подряд с 1:
 * дырка между версиями означает, что миграция потеряна, и `applyMigrations`
 * такую базу не откроет.
 */

import type { SqlDriver } from '../db/driver';
import { migration as migration0001 } from './0001_init';
import { migration as migration0002 } from './0002_yjs_snapshot';
import { migration as migration0003 } from './0003_yjs_updates';
import { migration as migration0004 } from './0004_outbox';
import { migration as migration0005 } from './0005_access_revocations';
import { migration as migration0006 } from './0006_schedules';
import { migration as migration0007 } from './0007_occurrences';
import { migration as migration0008 } from './0008_workspaces';
import { migration as migration0009 } from './0009_saved_revisions';
import { migration as migration0010 } from './0010_offline_drafts';

export interface Migration {
  /** Версия схемы после применения этой миграции. */
  readonly version: number;
  /** Короткое имя для диагностики; на схему не влияет. */
  readonly name: string;
  /** Применяет изменения схемы внутри уже открытой транзакции. */
  up(driver: SqlDriver): Promise<void>;
}

export const MIGRATIONS: readonly Migration[] = [
  migration0001,
  migration0002,
  migration0003,
  migration0004,
  migration0005,
  migration0006,
  migration0007,
  migration0008,
  migration0009,
  migration0010,
];

/** Максимальная версия схемы, известная этой сборке приложения. */
export const LATEST_SCHEMA_VERSION: number = MIGRATIONS.reduce(
  (latest, migration) => Math.max(latest, migration.version),
  0,
);

/**
 * Запись dev-сида в локальную базу (AC6, AC8).
 *
 * Сид — только dev-фикстура: он не ходит в сеть, не требует разрешений и
 * пишет исключительно через `insertMany`, то есть одной эксклюзивной
 * транзакцией с пачками по 200 строк. Повторный запуск идемпотентен:
 * `ON CONFLICT(id) DO NOTHING` не дублирует и не перезаписывает строки.
 */

import type { SqlDriver } from '../db/driver';
import { insertMany } from '../repositories/notesRepository';
import { buildDevSeedNotes, buildSeedNotes } from './fixtures';

/** Параметры сида одного workspace (AC6). */
export interface SeedOptions {
  readonly workspaceId: string;
  readonly count: number;
}

/** Сколько строк сид отправил в базу (повторный запуск пишет столько же). */
export interface SeedResult {
  readonly rows: number;
}

/**
 * Сеет `count` детерминированных `READY`-заметок в указанный workspace.
 *
 * Возвращает число отправленных строк, а не «вставленных»: `run` драйвера не
 * сообщает `changes` (контракт S4), а фактическое число строк в базе читается
 * через `count`.
 */
export async function seedNotes(driver: SqlDriver, options: SeedOptions): Promise<SeedResult> {
  const notes = buildSeedNotes({ workspaceId: options.workspaceId, count: options.count });

  await insertMany(driver, notes);

  return { rows: notes.length };
}

/**
 * Полный dev-набор стори: 1000 заметок в workspace A и 10 в workspace B
 * (AC6) — одной пачкой и, следовательно, одной эксклюзивной транзакцией.
 */
export async function seedDevFixture(driver: SqlDriver): Promise<SeedResult> {
  const notes = buildDevSeedNotes();

  await insertMany(driver, notes);

  return { rows: notes.length };
}

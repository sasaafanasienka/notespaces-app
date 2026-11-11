/**
 * Миграция v1: проекция заметок и состояние синхронизации.
 *
 * Колонки `notes` — ровно то, что нужно списку и чтению проекции (AD-15/AD-38,
 * форма `components.schemas.Note` контракта). Ни одной колонки «на будущее»:
 * outbox, Yjs, расписания и корзина появятся своими миграциями тогда, когда
 * появятся их потребители.
 *
 * `raw_json` хранит тело ответа целиком, поэтому неизвестные поля контракта не
 * теряются при обновлении строки (AD-38). `CHECK` на `type` и `lifecycle`
 * сознательно не ставится: неизвестное значение enum контракта должно
 * сохраниться, а не упасть на вставке (AD-38), а клиентское `PURGED` из AD-46 в
 * серверный enum не входит.
 */

import type { SqlDriver } from '../db/driver';

export const INIT_SQL = `
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NULL,
  type TEXT NOT NULL,
  lifecycle TEXT NOT NULL,
  note_generation INTEGER NOT NULL,
  version INTEGER NOT NULL,
  raw_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_notes_workspace_updated
  ON notes (workspace_id, updated_at DESC, id DESC);

CREATE TABLE sync_state (
  user_id TEXT PRIMARY KEY,
  cursor TEXT NULL,
  watermark TEXT NULL,
  authorization_generation INTEGER NOT NULL DEFAULT 0
);
`;

/** Миграция описывается только «вперёд»: `up` и версия, без `down` (AC6). */
export const migration = {
  version: 1,
  name: 'init',
  async up(driver: SqlDriver): Promise<void> {
    await driver.exec(INIT_SQL);
  },
};

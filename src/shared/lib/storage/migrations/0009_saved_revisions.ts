/**
 * Миграция v9: durable `savedRevision` и признак публикации tail-строк (E11-S4;
 * AD-34, AD-57).
 *
 * `published` отличает локальный неопубликованный хвост от строк, которые уже
 * стали сохранённой версией сервера. `acked` по-прежнему означает только
 * доказательство компакции по durable state vector, поэтому подтверждение
 * сохранения не подменяет его и не удаляет строки: пакет, принятый сервером,
 * помечается `published = 1`, но ждёт обычной компакции по DV/Q1.
 *
 * `note_saved_revisions` — маленькая метаданная таблица «база следующего
 * сохранения» для пары `(note_id, generation)`. Это не второй владелец
 * контента: байты документа остаются в `yjs_snapshot`/`yjs_updates`, а здесь
 * хранится только серверная монотонная ревизия.
 *
 * Миграция только вперёд: `down` не существует, откат — новая миграция.
 */

import type { SqlDriver } from '../db/driver';

export const SAVED_REVISIONS_SQL = `
ALTER TABLE yjs_updates ADD COLUMN published INTEGER NOT NULL DEFAULT 0;

CREATE TABLE note_saved_revisions (
  note_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  saved_revision INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (note_id, generation)
);
`;

/** Миграция v8 → v9. */
export const migration = {
  version: 9,
  name: 'saved_revisions',
  async up(driver: SqlDriver): Promise<void> {
    await driver.exec(SAVED_REVISIONS_SQL);
  },
};

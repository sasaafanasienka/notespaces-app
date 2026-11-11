/**
 * Миграция v2: `yjs_snapshot` — единственная таблица контента (AD-25, AD-55).
 *
 * Зачем отдельная таблица. Проекция (`notes`) отвечает на «что показать в
 * списке», снапшот — на «что открыть в заметке». Это разные владельцы и разные
 * объёмы: строка проекции мелкая и живёт всегда, снапшот крупный и вытесняется
 * по бюджету (AD-55). Одна таблица смешала бы два жизненных цикла.
 *
 * Почему `PRIMARY KEY (note_id, generation)`. AD-35: строки старой generation
 * сохраняются до решения пользователя, поэтому на заметку допускается несколько
 * снапшотов — по одному на generation. Одна строка на заметку запрещена именно
 * потому, что уничтожила бы материал для явного rebase.
 *
 * Почему `state` — BLOB. Учёт объёма идёт по `length(state)` в байтах (AD-55).
 * Base64 в колонке увеличил бы объём на треть и сделал бы бюджет игрушкой:
 * 512 KiB документа занимали бы ~683 KiB на устройстве.
 *
 * Почему `etag` и `last_used_at`. `etag` — валидатор `ncb1` для условного
 * `GET` (AD-54), без него каждый префетч тянул бы полный документ.
 * `last_used_at` — порядок вытеснения LRU (AD-55). Обе колонки nullable/служебные:
 * строка без `etag` валидна (контент пришёл без валидатора быть не может, но
 * старые строки могли появиться до появления ETag в контракте).
 *
 * Почему `applied_seq`. Снапшот и будущий tail скоупятся по generation:
 * `applied_seq` фиксирует, до какого `seq` снапшот впитал апдейты. Таблицы
 * tail-апдейтов этой миграцией нет — она появится вместе с realtime-эпиком, и
 * создавать её «на будущее» запрещено (AD-50, инвариант 6 эпика 2).
 *
 * Миграция только вперёд (AD-25): `down` не существует, откат — новая миграция.
 */

import type { SqlDriver } from '../db/driver';

export const YJS_SNAPSHOT_SQL = `
CREATE TABLE yjs_snapshot (
  note_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  state BLOB NOT NULL,
  applied_seq INTEGER NOT NULL DEFAULT 0,
  etag TEXT NULL,
  last_used_at INTEGER NOT NULL,
  PRIMARY KEY (note_id, generation)
);

CREATE INDEX idx_yjs_snapshot_last_used_at
  ON yjs_snapshot (last_used_at);
`;

/** Миграция v1 → v2. */
export const migration = {
  version: 2,
  name: 'yjs_snapshot',
  async up(driver: SqlDriver): Promise<void> {
    await driver.exec(YJS_SNAPSHOT_SQL);
  },
};

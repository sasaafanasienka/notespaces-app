/**
 * Миграция v3: `yjs_updates` — durable tail Yjs-апдейтов (AD-5, AD-25, AD-34).
 *
 * Зачем отдельная таблица. Снапшот (`yjs_snapshot`) отвечает на «что открыть»,
 * tail — на «что ещё не впитано в снапшот»: каждая локальная правка сначала
 * ложится сюда и только потом уходит в сокет (AD-5), а каждая входящая — сюда и
 * только потом применяется к `Y.Doc` (AD-27). Без этой таблицы «персист →
 * отправка» неотличим от «отправка → персист»: падение между ними теряет правку
 * молча.
 *
 * Почему `PRIMARY KEY (note_id, generation, seq)`. `seq` — порядковый номер
 * апдейта внутри пары `(note_id, generation)`, он же порядок применения
 * (AD-34). Generation в ключе обязательна: строки старой generation
 * сохраняются (AD-35) и не должны сталкиваться с номерами новой.
 *
 * Почему `acked` и `quarantined` — флаги. `acked = 0` — «ещё не подтверждено»
 * (компакция по DV в S5), `quarantined = 1` — «generation не совпала, применять
 * нельзя» (AD-35). Оба — колонки, а не отдельные таблицы: одна строка несёт всё,
 * что нужно и отправке, и карантину, и учёту неотправленных правок (AD-55).
 *
 * Почему `update` — BLOB. Учёт объёма идёт по `length(update)` в байтах; base64 в
 * колонке добавил бы треть к размеру и сделал бы лимиты и бюджет игрушкой.
 *
 * Почему индекс именно такой. Единственный горячий запрос — «что ещё не
 * отправлено / не в карантине для этой пары, по порядку `seq`»; он и покрыт
 * `idx_yjs_updates_pending`. Индекс «на будущее» не создаётся (AD-50).
 *
 * Миграция только вперёд (AD-25): `down` не существует, откат — новая миграция.
 * `yjs_snapshot` этой миграцией не меняется: состав её колонок закреплён AD-55.
 *
 * Почему `"update"` в кавычках. `UPDATE` — зарезервированное слово SQLite, и
 * `update BLOB NOT NULL` в DDL не парсится (`near "update": syntax error`).
 * Кавычки-идентификаторы дают ровно ту колонку, которую требует AC1 (`update`,
 * тип `BLOB`), поэтому это не отклонение от схемы, а единственная её запись,
 * которую SQLite принимает.
 */

import type { SqlDriver } from '../db/driver';

/** DDL ровно в форме AC1: таблица, PK по `(note_id, generation, seq)`, индекс. */
export const YJS_UPDATES_SQL = `
CREATE TABLE yjs_updates (
  note_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  "update" BLOB NOT NULL,
  acked INTEGER NOT NULL DEFAULT 0,
  quarantined INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (note_id, generation, seq)
);

CREATE INDEX idx_yjs_updates_pending
  ON yjs_updates(note_id, generation, acked, quarantined, seq);
`;

/** Миграция v2 → v3. */
export const migration = {
  version: 3,
  name: 'yjs_updates',
  async up(driver: SqlDriver): Promise<void> {
    await driver.exec(YJS_UPDATES_SQL);
  },
};

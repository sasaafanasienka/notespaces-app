/**
 * Миграция v10: явный офлайн-черновик и одноразовая миграция локальных данных
 * 1.1.0 (E11-S7; AD-58, AD-59).
 *
 * `yjs_updates.draft` отличает строку явного локального черновика от обычного
 * неопубликованного хвоста онлайн-редакции. Такая строка никогда не уходит
 * обычным save-пакетом: она применяется только после подтверждённого права и
 * проверки базы, а при конфликте/потере права становится отдельной копией.
 *
 * `note_drafts` — маленькие метаданные черновика: база `savedRevision`,
 * workspace/тип (куда положить копию обычным путём создания) и заранее
 * выбранный идентификатор копии (идемпотентность при повторе/pаден­ии). Байты
 * документа остаются в `yjs_snapshot`/`yjs_updates`: второго контентного
 * хранилища нет (NFR6).
 *
 * Маркер применения — `PRAGMA user_version = 10` (миграция версионированная и
 * применяется одной эксклюзивной транзакцией). На новой установке таблицы пусты,
 * и обработка данных — no-op; маркер при этом ставится.
 *
 * Данные 1.1.0 (первый запуск на 2.0.0) обрабатываются здесь один раз и только
 * локально, без сети:
 * - неподтверждённый `yjs_updates` (`acked = 0`) становится явным черновиком
 *   с базой `-1` («неизвестна», автоматически не применяется);
 * - старые note-scoped outbox-команды переводятся в терминальное локальное
 *   состояние `LEGACY_UNSENT`; сами строки и payload сохраняются;
 * - схема документа v1 и снапшоты не переписываются;
 * - повторный прогон не дублирует записи (условия `draft = 0`/`INSERT OR IGNORE`).
 */

import type { SqlDriver } from '../db/driver';

export const OFFLINE_DRAFTS_SQL = `
ALTER TABLE yjs_updates ADD COLUMN draft INTEGER NOT NULL DEFAULT 0;

CREATE TABLE note_drafts (
  note_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  base_saved_revision INTEGER NOT NULL,
  workspace_id TEXT NOT NULL,
  note_type TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  copy_note_id TEXT NULL,
  PRIMARY KEY (note_id, generation)
);
`;

/** Терминальное локальное состояние старых команд (не PENDING/IN_FLIGHT). */
export const LEGACY_OUTBOX_STATE = 'LEGACY_UNSENT';

const LEGACY_NON_TERMINAL_STATES = ['PENDING', 'IN_FLIGHT', 'PARKED'] as const;

const NOTE_SCOPED_OUTBOX_TYPES = [
  'CREATE_NOTE',
  'DELETE_NOTE',
  'RESTORE_NOTE',
  'PUT_SCHEDULE',
  'DELETE_SCHEDULE',
  'PATCH_OCCURRENCE',
] as const;

interface LegacyTailRow {
  readonly note_id: string;
  readonly generation: number;
}

interface NoteMetaRow {
  readonly workspace_id: string;
  readonly type: string;
}

/**
 * Достаёт workspace и тип заметки для черновика обычной (READY) заметки.
 * Для офлайн-созданной заметки строки `notes` ещё нет — значения приходят из
 * сохранённой команды `CREATE_NOTE` (только чтение payload, без сети).
 */
async function readDraftMeta(
  driver: SqlDriver,
  noteId: string,
): Promise<{ readonly workspaceId: string; readonly noteType: string } | null> {
  const noteRows = await driver.getAll<NoteMetaRow>(
    'SELECT workspace_id, type FROM notes WHERE id = ?',
    [noteId],
  );
  const note = noteRows[0];

  if (note !== undefined) {
    return { workspaceId: note.workspace_id, noteType: note.type };
  }

  const commands = await driver.getAll<{ readonly payload_json: string }>(
    "SELECT payload_json FROM outbox WHERE entity_id = ? AND type = 'CREATE_NOTE' ORDER BY rowid ASC",
    [noteId],
  );

  for (const row of commands) {
    try {
      const parsed = JSON.parse(row.payload_json) as {
        readonly workspaceId?: unknown;
        readonly note?: { readonly type?: unknown };
      };

      if (
        typeof parsed.workspaceId === 'string' &&
        parsed.workspaceId.length > 0 &&
        parsed.note !== undefined &&
        typeof parsed.note.type === 'string' &&
        parsed.note.type.length > 0
      ) {
        return { workspaceId: parsed.workspaceId, noteType: parsed.note.type };
      }
    } catch {
      // Нечитаемый payload старой строки не мешает пометить tail черновиком:
      // строка сохраняется, просто без метаданных для копии.
    }
  }

  return null;
}

/**
 * Одноразовая локальная миграция данных 1.1.0 (AC4).
 *
 * Идемпотентна по состояниям (`draft = 0`, `INSERT OR IGNORE`) и не делает
 * сетевых вызовов. Выполняется в уже открытой транзакции миграции.
 */
export async function migrateLegacyLocalData(driver: SqlDriver): Promise<void> {
  const tails = await driver.getAll<LegacyTailRow>(
    `SELECT DISTINCT note_id, generation
     FROM yjs_updates
     WHERE acked = 0 AND quarantined = 0 AND draft = 0`,
  );

  for (const tail of tails) {
    await driver.run(
      `UPDATE yjs_updates SET draft = 1
       WHERE note_id = ? AND generation = ? AND acked = 0 AND quarantined = 0 AND draft = 0`,
      [tail.note_id, tail.generation],
    );

    const meta = await readDraftMeta(driver, tail.note_id);

    if (meta !== null) {
      await driver.run(
        `INSERT OR IGNORE INTO note_drafts (
           note_id, generation, base_saved_revision, workspace_id, note_type,
           created_at, copy_note_id
         ) VALUES (?, ?, -1, ?, ?, ?, NULL)`,
        [tail.note_id, tail.generation, meta.workspaceId, meta.noteType, Date.now()],
      );
    }
  }

  // Старые note-scoped команды нельзя отправлять как v2-запись и нельзя
  // потерять: они остаются durable в терминальном локальном состоянии.
  await driver.run(
    `UPDATE outbox SET state = ?
     WHERE type IN (${NOTE_SCOPED_OUTBOX_TYPES.map(() => '?').join(', ')})
       AND state IN (${LEGACY_NON_TERMINAL_STATES.map(() => '?').join(', ')})`,
    [LEGACY_OUTBOX_STATE, ...NOTE_SCOPED_OUTBOX_TYPES, ...LEGACY_NON_TERMINAL_STATES],
  );
}

/** Миграция v9 → v10. */
export const migration = {
  version: 10,
  name: 'offline_drafts',
  async up(driver: SqlDriver): Promise<void> {
    await driver.exec(OFFLINE_DRAFTS_SQL);
    await migrateLegacyLocalData(driver);
  },
};

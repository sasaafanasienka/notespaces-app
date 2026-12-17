/**
 * Метаданные сохранённой версии заметки (E11-S4, AC7; AD-57).
 *
 * Хранит только серверную монотонную `savedRevision` для пары
 * `(note_id, generation)`. Байты контента остаются у `yjs_snapshot` и
 * `yjs_updates`; эта таблица — база следующего save-пакета, а не второй
 * владелец документа.
 *
 * Ревизия не уменьшается: запоздавший bootstrap/наблюдение/повтор
 * `SAVE_RESULT` не откатывает уже подтверждённое значение.
 */

import type { SqlDriver } from '../db/driver';

export interface SavedRevisionScope {
  readonly noteId: string;
  readonly generation: number;
}

export interface WriteSavedRevisionInput extends SavedRevisionScope {
  readonly savedRevision: number;
}

const SELECT_SAVED_REVISION_SQL = `
SELECT saved_revision
FROM note_saved_revisions
WHERE note_id = ? AND generation = ?
`;

const UPSERT_SAVED_REVISION_SQL = `
INSERT INTO note_saved_revisions (note_id, generation, saved_revision)
VALUES (?, ?, ?)
ON CONFLICT(note_id, generation) DO UPDATE SET
  saved_revision = CASE
    WHEN note_saved_revisions.saved_revision >= excluded.saved_revision
      THEN note_saved_revisions.saved_revision
    ELSE excluded.saved_revision
  END
`;

function assertRevision(value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Unexpected savedRevision value: ${String(value)}`);
  }
}

/** Ревизия пары; `null` — строка ещё не создавалась (0 неотличим от «неизвестно»). */
export async function readSavedRevision(
  driver: SqlDriver,
  scope: SavedRevisionScope,
): Promise<number | null> {
  const rows = await driver.getAll<{ saved_revision: number }>(
    SELECT_SAVED_REVISION_SQL,
    [scope.noteId, scope.generation],
  );
  const value = rows[0]?.saved_revision;

  return value === undefined ? null : Number(value);
}

/** Пишет ревизию, не позволяя ей уменьшиться. */
export async function writeSavedRevision(
  driver: SqlDriver,
  input: WriteSavedRevisionInput,
): Promise<void> {
  await driver.withExclusiveTransaction(async (tx) => {
    await writeSavedRevisionInTransaction(tx, input);
  });
}

/** Та же запись в уже открытой транзакции вызывающего. */
export async function writeSavedRevisionInTransaction(
  tx: SqlDriver,
  input: WriteSavedRevisionInput,
): Promise<void> {
  assertRevision(input.savedRevision);
  await tx.run(UPSERT_SAVED_REVISION_SQL, [
    input.noteId,
    input.generation,
    input.savedRevision,
  ]);
}

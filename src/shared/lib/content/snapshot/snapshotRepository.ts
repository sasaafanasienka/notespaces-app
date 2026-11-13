/**
 * Репозиторий снапшота контента (AC3, AC5; AD-35, AD-54, AD-55).
 *
 * Что здесь есть:
 * - `readSnapshotMeta` — строка без байтов: нужна условному `GET` (`etag`) и
 *   состоянию контента (`loaded`/`missing`). Читать ради этого мегабайты
 *   документа незачем;
 * - `readSnapshot` — полная строка: из неё документ восстанавливается после
 *   перезапуска и из неё же считается заголовок при повторной загрузке;
 * - `writeSnapshot` — upsert по `(note_id, generation)` с `applied_seq = 0`,
 *   ETag и `last_used_at`;
 * - `touchSnapshot` — единственная запись, которую делает `304`: контент не
 *   применяется, но «использованность» строки обновляется (LRU AD-55);
 * - `writeSnapshotStateInTransaction` / `markSnapshotAppliedInTransaction` —
 *   шаги 2 и 3 компакции (E3-S5): запись только `state` с сохранением `etag` и
 *   подъём `applied_seq` без опускания, в транзакции вызывающего.
 *
 * Все записи идут одной эксклюзивной транзакцией (AD-25). Два писателя одной
 * строки (условный `GET` и вытеснение из E2-S6) сериализуются на уровне
 * драйвера, а не на уровне «повезёт».
 */

import type { SqlDriver } from '../../storage';
import type { NoteSnapshot, NoteSnapshotInput, NoteSnapshotMeta } from './types';

/** Колонки снапшота в порядке миграции v2. */
export const SNAPSHOT_COLUMNS =
  'note_id, generation, state, applied_seq, etag, last_used_at' as const;

const SELECT_SNAPSHOT_SQL = `SELECT ${SNAPSHOT_COLUMNS} FROM yjs_snapshot WHERE note_id = ? AND generation = ?`;

const SELECT_SNAPSHOT_META_SQL = `
SELECT note_id, generation, length(state) AS state_bytes, etag, last_used_at
FROM yjs_snapshot
WHERE note_id = ? AND generation = ?
`;

/**
 * Upsert снапшота: одна строка на пару `(note_id, generation)` (AC5).
 *
 * `DO UPDATE` перезаписывает `state`, `applied_seq`, `etag` и `last_used_at`:
 * `200` приносит новый полный update и новый валидатор, а `304` обновляет
 * только `last_used_at` (отдельным запросом, чтобы не трогать байты).
 */
const UPSERT_SNAPSHOT_SQL = `
INSERT INTO yjs_snapshot (${SNAPSHOT_COLUMNS})
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(note_id, generation) DO UPDATE SET
  state = excluded.state,
  applied_seq = excluded.applied_seq,
  etag = excluded.etag,
  last_used_at = excluded.last_used_at
`;

const TOUCH_SNAPSHOT_SQL = `
UPDATE yjs_snapshot SET last_used_at = ? WHERE note_id = ? AND generation = ?
`;

/**
 * Пишет только `state`, не трогая `etag`, `applied_seq` и `last_used_at` (E3-S5,
 * AC4).
 *
 * Нужно компакции: второй шаг её транзакции — влить покрытые апдейты в снапшот,
 * и `etag` при этом обязан сохраниться (это валидатор последнего bootstrap-ответа,
 * AD-54, а не производная контента). Если строки ещё нет, она создаётся с
 * `applied_seq = 0` и `etag = NULL`: третий шаг транзакции поднимет `applied_seq`
 * до `maxSeq`, а валидатора у локально собранного снапшота нет.
 */
const WRITE_SNAPSHOT_STATE_SQL = `
INSERT INTO yjs_snapshot (${SNAPSHOT_COLUMNS})
VALUES (?, ?, ?, 0, NULL, ?)
ON CONFLICT(note_id, generation) DO UPDATE SET state = excluded.state
`;

/**
 * Поднимает `applied_seq` и обновляет `last_used_at` (E3-S5, AC4).
 *
 * `MAX(applied_seq, ?)` — не защита от гонки, а записанное правило: «покрыто до»
 * не уменьшается никогда. Устаревший DV, пришедший после более нового, не должен
 * откатывать границу компакции — иначе следующая строка, которую снапшот уже
 * впитал, снова выглядела бы непокрытой, а «покрытая» — наоборот, покрытой.
 */
const MARK_SNAPSHOT_APPLIED_SQL = `
UPDATE yjs_snapshot
SET applied_seq = MAX(applied_seq, ?), last_used_at = ?
WHERE note_id = ? AND generation = ?
`;

interface SnapshotRow {
  readonly note_id: string;
  readonly generation: number;
  readonly state: unknown;
  readonly applied_seq: number;
  readonly etag: string | null;
  readonly last_used_at: number;
}

interface SnapshotMetaRow {
  readonly note_id: string;
  readonly generation: number;
  readonly state_bytes: number | null;
  readonly etag: string | null;
  readonly last_used_at: number;
}

/**
 * Приводит значение колонки `state` к байтам.
 *
 * `node:sqlite` и `expo-sqlite` отдают `Uint8Array`, но формально драйвер
 * обещает только «BLOB». Конверсия здесь, а не у потребителя: ни один
 * вызывающий не должен знать, чем представлен BLOB в конкретном драйвере.
 */
export function toSnapshotStateBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }

  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }

  if (typeof value === 'string') {
    // Строка в этой колонке — испорченная строка (base64 или текст), а не
    // «почти байты»: контент обязан лежать BLOB'ом (AC5).
    throw new Error('yjs_snapshot.state is not a BLOB');
  }

  return new Uint8Array(0);
}

/** Полная строка снапшота для `(noteId, generation)`; `null` — не скачано. */
export async function readSnapshot(
  driver: SqlDriver,
  noteId: string,
  generation: number,
): Promise<NoteSnapshot | null> {
  const rows = await driver.getAll<SnapshotRow>(SELECT_SNAPSHOT_SQL, [noteId, generation]);
  const row = rows[0];

  if (row === undefined) {
    return null;
  }

  return {
    noteId: row.note_id,
    generation: row.generation,
    state: toSnapshotStateBytes(row.state),
    appliedSeq: row.applied_seq,
    etag: row.etag,
    lastUsedAt: row.last_used_at,
  };
}

/**
 * Ключи снимков одного workspace без колонки `state` (E3H-S2, AD-54).
 *
 * `yjs_snapshot` не знает workspace: он живёт на проекции. Соединение нужно,
 * чтобы чужой workspace и снимок без строки заметки не попали в пакет.
 * `state` в список колонок не входит — список спрашивает «есть ли снимок»,
 * а не «какие байты».
 */
const SELECT_WORKSPACE_SNAPSHOT_KEYS_SQL = `
SELECT yjs_snapshot.note_id AS note_id, yjs_snapshot.generation AS generation
FROM yjs_snapshot
INNER JOIN notes ON notes.id = yjs_snapshot.note_id
WHERE notes.workspace_id = ?
ORDER BY yjs_snapshot.note_id, yjs_snapshot.generation
`;

interface SnapshotKeyRow {
  readonly note_id: string;
  readonly generation: number;
}

/** Пары `(note_id, generation)`, у которых в этом workspace есть снимок. */
export async function readSnapshotKeysByWorkspace(
  driver: SqlDriver,
  workspaceId: string,
): Promise<readonly { noteId: string; generation: number }[]> {
  const rows = await driver.getAll<SnapshotKeyRow>(SELECT_WORKSPACE_SNAPSHOT_KEYS_SQL, [
    workspaceId,
  ]);

  return rows.map((row) => ({
    noteId: row.note_id,
    generation: row.generation,
  }));
}

/** Метаданные строки без `state` (AC3, AC7). */
export async function readSnapshotMeta(
  driver: SqlDriver,
  noteId: string,
  generation: number,
): Promise<NoteSnapshotMeta | null> {
  const rows = await driver.getAll<SnapshotMetaRow>(SELECT_SNAPSHOT_META_SQL, [
    noteId,
    generation,
  ]);
  const row = rows[0];

  if (row === undefined) {
    return null;
  }

  return {
    noteId: row.note_id,
    generation: row.generation,
    stateBytes: row.state_bytes ?? 0,
    etag: row.etag,
    lastUsedAt: row.last_used_at,
  };
}

/**
 * Дополнительная работа в той же транзакции, что и запись снапшота (AD-25).
 *
 * Единственный потребитель — учёт и вытеснение по бюджету (E2-S6, AC2, AD-55):
 * пересчёт объёма обязан произойти после записи и до коммита, иначе между
 * «записали» и «посчитали» поместится чужая запись, и решение по бюджету будет
 * принято по устаревшему числу. Хук, а не прямой вызов, потому что репозиторий
 * не должен знать о политике вытеснения: он умеет писать строку и не решает,
 * сколько контента держать на устройстве.
 */
export interface SnapshotWriteHooks {
  /** Выполняется в той же эксклюзивной транзакции после upsert. */
  readonly afterWrite?: (tx: SqlDriver) => Promise<void>;
}

/**
 * Пишет снапшот одной эксклюзивной транзакцией (AC5, AD-25).
 *
 * `applied_seq` — из входа или 0: tail-апдейтов в эпике нет, и любое другое
 * значение означало бы «снапшот впитал апдейты», которых не существует.
 */
export async function writeSnapshot(
  driver: SqlDriver,
  input: NoteSnapshotInput,
  hooks: SnapshotWriteHooks = {},
): Promise<void> {
  const appliedSeq = input.appliedSeq ?? 0;

  await driver.withExclusiveTransaction(async (tx) => {
    await tx.run(UPSERT_SNAPSHOT_SQL, [
      input.noteId,
      input.generation,
      input.state,
      appliedSeq,
      input.etag,
      input.lastUsedAt,
    ]);

    // Учёт и вытеснение — здесь, а не после `await writeSnapshot`: транзакция
    // ещё открыта, и коммит фиксирует либо запись вместе с вытеснением, либо
    // ничего (AD-25, AD-55).
    await hooks.afterWrite?.(tx);
  });
}

/**
 * Обновляет `last_used_at` — ровно то, что делает `304` (AC3).
 *
 * Отдельная функция, а не `writeSnapshot` с тем же `state`: `304` не несёт
 * тела, и перезапись байтов была бы работой, которая ничего не меняет, но
 * участвует в учёте объёма и в блокировках писателя.
 */
export async function touchSnapshot(
  driver: SqlDriver,
  noteId: string,
  generation: number,
  lastUsedAt: number,
): Promise<void> {
  await driver.withExclusiveTransaction(async (tx) => {
    await tx.run(TOUCH_SNAPSHOT_SQL, [lastUsedAt, noteId, generation]);
  });
}

/** Вход второго шага компакции: байты снапшота и «сейчас» (E3-S5, AC4). */
export interface SnapshotStateWrite {
  readonly noteId: string;
  readonly generation: number;
  /** Новый полный state: старый снапшот + покрытые апдейты (или только они). */
  readonly state: Uint8Array;
  readonly lastUsedAt: number;
}

/**
 * Пишет `state` в уже открытой транзакции вызывающего (E3-S5, AC4).
 *
 * Своей транзакции не открывает: компакция обязана записать `state`, поднять
 * `applied_seq` и удалить покрытые строки атомарно (AD-25). Вложенный `BEGIN`
 * запрещён, а второй коммит оставил бы при падении снапшот без удаления или
 * удаление без снапшота.
 */
export async function writeSnapshotStateInTransaction(
  tx: SqlDriver,
  input: SnapshotStateWrite,
): Promise<void> {
  await tx.run(WRITE_SNAPSHOT_STATE_SQL, [
    input.noteId,
    input.generation,
    input.state,
    input.lastUsedAt,
  ]);
}

/** Вход третьего шага компакции: граница покрытия и «сейчас» (E3-S5, AC4). */
export interface SnapshotAppliedWrite {
  readonly noteId: string;
  readonly generation: number;
  /** High-water `seq` покрытых апдейтов; меньше текущего значения не опускает. */
  readonly appliedSeq: number;
  readonly lastUsedAt: number;
}

/** Поднимает `applied_seq` в уже открытой транзакции вызывающего (E3-S5, AC4). */
export async function markSnapshotAppliedInTransaction(
  tx: SqlDriver,
  input: SnapshotAppliedWrite,
): Promise<void> {
  await tx.run(MARK_SNAPSHOT_APPLIED_SQL, [
    input.appliedSeq,
    input.lastUsedAt,
    input.noteId,
    input.generation,
  ]);
}

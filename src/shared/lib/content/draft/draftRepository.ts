/**
 * Явный офлайн-черновик (E11-S7; AD-57, AD-58).
 *
 * Черновик — это durable неподтверждённый хвост `yjs_updates` с меткой
 * `draft = 1` плюс маленькая запись `note_drafts` с базой `savedRevision`,
 * workspace/типом заметки и заранее выбранным id будущей копии. Байты документа
 * остаются в `yjs_snapshot`/`yjs_updates`: второго контентного хранилища нет
 * (NFR6). Строки черновика не входят в обычный save-пакет и не показываются в
 * просмотре; они применяются только после подтверждённого права и проверки базы,
 * а при конфликте/потере права становятся отдельной обычной заметкой-копией.
 *
 * Здесь нет сети и React: только SQLite и Yjs. Все пишущие операции открывают
 * ровно одну эксклюзивную транзакцию (AD-25) либо работают в транзакции
 * вызывающего (`...InTransaction`).
 */

import * as Y from 'yjs';

import type { SqlDriver } from '../../storage';
import { openAppDatabase, type Db } from '../../storage';
import { ensureNonReservedClientId } from '../bridge/clientId';
import {
  DOCUMENT_SCHEMA_VERSION,
  META_ROOT,
  materializeDocumentRoots,
} from '../document/schema';
import { readSnapshot } from '../snapshot/snapshotRepository';
import {
  listDraftUpdates,
  listLocalUnpublished,
  readTail,
} from '../tail/tailRepository';

export interface DraftScope {
  readonly noteId: string;
  readonly generation: number;
}

/** Durable метаданные черновика (без контента). */
export interface NoteDraftRecord {
  readonly noteId: string;
  readonly generation: number;
  /** База пакета; `-1` — неизвестна/устарела и автоматически не применяется. */
  readonly baseSavedRevision: number;
  readonly workspaceId: string;
  readonly noteType: string;
  readonly createdAt: number;
  /** Заранее выбранный id копии (идемпотентность при повторе/падении). */
  readonly copyNoteId: string | null;
}

const SELECT_DRAFT_SQL = `
SELECT note_id, generation, base_saved_revision, workspace_id, note_type,
       created_at, copy_note_id
FROM note_drafts
WHERE note_id = ? AND generation = ?
`;

const INSERT_DRAFT_SQL = `
INSERT INTO note_drafts (
  note_id, generation, base_saved_revision, workspace_id, note_type,
  created_at, copy_note_id
) VALUES (?, ?, ?, ?, ?, ?, ?)
`;

const CLAIM_UNPUBLISHED_SQL = `
UPDATE yjs_updates SET draft = 1
WHERE note_id = ? AND generation = ?
  AND acked = 0 AND quarantined = 0 AND published = 0 AND draft = 0
`;

const SET_COPY_ID_SQL = `
UPDATE note_drafts SET copy_note_id = ?
WHERE note_id = ? AND generation = ?
`;

const DELETE_DRAFT_MARKER_SQL = `
DELETE FROM note_drafts WHERE note_id = ? AND generation = ?
`;

/** Удаляет локальную неопубликованную версию (обычный хвост и черновик). */
const DELETE_LOCAL_UNPUBLISHED_SQL = `
DELETE FROM yjs_updates
WHERE note_id = ? AND generation = ?
  AND acked = 0 AND quarantined = 0 AND published = 0
`;

interface DraftRow {
  readonly note_id: string;
  readonly generation: number;
  readonly base_saved_revision: number;
  readonly workspace_id: string;
  readonly note_type: string;
  readonly created_at: number;
  readonly copy_note_id: string | null;
}

function toRecord(row: DraftRow): NoteDraftRecord {
  return {
    noteId: row.note_id,
    generation: row.generation,
    baseSavedRevision: row.base_saved_revision,
    workspaceId: row.workspace_id,
    noteType: row.note_type,
    createdAt: row.created_at,
    copyNoteId: row.copy_note_id,
  };
}

/** Читает метаданные черновика; `null` — явного черновика нет. */
export async function readNoteDraft(
  driver: SqlDriver,
  scope: DraftScope,
): Promise<NoteDraftRecord | null> {
  const rows = await driver.getAll<DraftRow>(SELECT_DRAFT_SQL, [
    scope.noteId,
    scope.generation,
  ]);

  return rows[0] === undefined ? null : toRecord(rows[0]);
}

export interface EnterOfflineDraftInput extends DraftScope {
  /** Workspace заметки: туда же попадёт копия при конфликте. */
  readonly workspaceId: string;
  readonly noteType: string;
  /** Текущая durable `savedRevision`; `null` — неизвестна (`-1`). */
  readonly baseSavedRevision: number | null;
  readonly now?: number;
}

export interface EnterOfflineDraftOutcome {
  readonly record: NoteDraftRecord;
  /** Сколько строк обычного хвоста стало строками черновика. */
  readonly claimedRows: number;
}

/**
 * Вход в явный офлайн-черновик (AC1).
 *
 * Обычный неопубликованный хвост (например, после падения онлайн-редакции)
 * становится частью черновика: он тоже не должен автоматически уйти в сеть без
 * подтверждённого права и проверки базы. Повторный вход сохраняет уже
 * зафиксированную базу/идентификатор копии.
 */
export async function enterOfflineDraft(
  input: EnterOfflineDraftInput,
  options: { readonly openDatabase?: () => Promise<Pick<Db, 'driver'>> } = {},
): Promise<EnterOfflineDraftOutcome> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();

  return db.driver.withExclusiveTransaction(async (tx) => {
    const existing = await readNoteDraft(tx, input);

    if (existing !== null) {
      await tx.run(CLAIM_UNPUBLISHED_SQL, [input.noteId, input.generation]);

      return { record: existing, claimedRows: 0 };
    }

    const record: NoteDraftRecord = {
      noteId: input.noteId,
      generation: input.generation,
      baseSavedRevision:
        input.baseSavedRevision === null || !Number.isInteger(input.baseSavedRevision)
          ? -1
          : input.baseSavedRevision,
      workspaceId: input.workspaceId,
      noteType: input.noteType,
      createdAt: input.now ?? Date.now(),
      copyNoteId: null,
    };

    await tx.run(INSERT_DRAFT_SQL, [
      record.noteId,
      record.generation,
      record.baseSavedRevision,
      record.workspaceId,
      record.noteType,
      record.createdAt,
      record.copyNoteId,
    ]);
    await tx.run(CLAIM_UNPUBLISHED_SQL, [input.noteId, input.generation]);

    return { record, claimedRows: 0 };
  });
}

export interface DraftLocalUpdate {
  /** Объединённые байты локальной неопубликованной версии. */
  readonly update: Uint8Array;
  readonly seqs: readonly number[];
  readonly draftSeqs: readonly number[];
}

/**
 * Локальная неопубликованная версия целиком (обычный хвост + черновик).
 *
 * Нужна, чтобы показать/применить локальную версию в редакции после того, как
 * просмотр открылся сохранённой версией. Это не публикация: строки не меняются.
 */
export async function readLocalUnpublishedUpdate(
  scope: DraftScope,
  options: { readonly openDatabase?: () => Promise<Pick<Db, 'driver'>> } = {},
): Promise<DraftLocalUpdate | null> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  const rows = await listLocalUnpublished(db.driver, scope);

  if (rows.length === 0) return null;

  const draftRows = await listDraftUpdates(db.driver, scope);

  return {
    update: Y.mergeUpdates(rows.map((row) => row.update)),
    seqs: rows.map((row) => row.seq),
    draftSeqs: draftRows.map((row) => row.seq),
  };
}

/** Сколько строк черновика (без чтения BLOB'ов) — для статуса/решений. */
export async function countDraftUpdates(
  driver: SqlDriver,
  scope: DraftScope,
): Promise<number> {
  const rows = await driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM yjs_updates
     WHERE note_id = ? AND generation = ?
       AND acked = 0 AND quarantined = 0 AND published = 0 AND draft = 1`,
    [scope.noteId, scope.generation],
  );

  return Number(rows[0]?.total ?? 0);
}

/**
 * Полное локальное состояние документа для копии (без сети).
 *
 * Собирается тем же правилом, что `openNoteDocument`: снапшот + все
 * некарантинные строки tail'а по `seq`. Работает в транзакции вызывающего,
 * потому что создание копии и отвязка черновика атомарны (AC3).
 */
export async function readLocalDocumentStateInTransaction(
  tx: SqlDriver,
  input: DraftScope & { readonly noteType: string },
): Promise<{ readonly state: Uint8Array; readonly bytes: number }> {
  const snapshot = await readSnapshot(tx, input.noteId, input.generation);
  const tail = (await readTail(tx, {
    noteId: input.noteId,
    generation: input.generation,
  })).filter((row) => !row.quarantined);

  const doc = new Y.Doc();
  ensureNonReservedClientId(doc);

  try {
    if (snapshot !== null) Y.applyUpdate(doc, snapshot.state);
    for (const row of tail) Y.applyUpdate(doc, row.update);

    if (snapshot === null && tail.length === 0) {
      const meta = doc.getMap(META_ROOT);
      meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
      meta.set('noteType', input.noteType);
    }

    materializeDocumentRoots(doc, input.noteType);
    const state = Y.encodeStateAsUpdate(doc);

    return { state, bytes: state.length };
  } finally {
    doc.destroy();
  }
}

/** Закрепляет id копии за черновиком до транзакции создания (идемпотентность). */
export async function setDraftCopyNoteIdInTransaction(
  tx: SqlDriver,
  scope: DraftScope,
  copyNoteId: string,
): Promise<void> {
  await tx.run(SET_COPY_ID_SQL, [copyNoteId, scope.noteId, scope.generation]);
}

/**
 * Отвязывает локальную версию от оригинала: удаляет неопубликованный хвост
 * (включая строки черновика) и запись `note_drafts`.
 *
 * Вызывается в одной транзакции с durable-записью копии: падение до коммита
 * оставляет черновик на месте, падение после — копия уже durable.
 */
export async function detachLocalDraftInTransaction(
  tx: SqlDriver,
  scope: DraftScope,
): Promise<void> {
  await tx.run(DELETE_LOCAL_UNPUBLISHED_SQL, [scope.noteId, scope.generation]);
  await tx.run(DELETE_DRAFT_MARKER_SQL, [scope.noteId, scope.generation]);
}

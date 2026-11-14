/**
 * Первичный снапшот офлайн-созданной заметки (E6-S8, AC1; AD-24, AD-28, AD-43).
 *
 * Единственная операция, которая создаёт локальный документ заметки до ответа
 * сервера. Она живёт в контентном слое, а не в `sync`, по той же причине, по
 * которой `openNoteDocument` живёт здесь: форма документа v1 и колонки
 * `yjs_snapshot` — собственность контента, и второй сборщик документа разошёлся
 * бы с guard'ом схемы (AD-43).
 *
 * Почему транзакция вызывающего, а не своя. `CREATE_NOTE` обязан появиться в
 * базе одной транзакцией со снапшотом (AC1): «команда без документа» и
 * «документ без команды» — два разных полу-состояния, и оба запрещены. Вложенный
 * `BEGIN` невозможен (AD-25), поэтому функция пишет строку в уже открытую
 * транзакцию `sync/notes.ts`.
 *
 * Почему документ не остаётся в памяти. У создания нет открытого экрана: это
 * намерение, а не сессия. Документ нужен ровно для того, чтобы закодировать
 * `meta`-корни v1 и получить байты снапшота; дальше его открывает обычный
 * `openNoteDocument` (тот же путь, что у скачанного контента).
 */

import * as Y from 'yjs';

import type { SqlDriver } from '../../storage';
import { writeSnapshotStateInTransaction } from '../snapshot/snapshotRepository';
import {
  DOCUMENT_SCHEMA_VERSION,
  META_ROOT,
  materializeDocumentRoots,
} from './schema';

/** Вход первичного снапшота: заметка, поколение и момент создания. */
export interface InitialNoteSnapshotInput {
  /** Идентификатор заметки — он же `CREATE_NOTE.note.id`. */
  readonly noteId: string;
  /** Поколение документа; у созданной заметки всегда 1 (AC1). */
  readonly generation: number;
  /** Тип заметки v1; офлайн-создание в этой стори умеет только `TEXT`. */
  readonly noteType: string;
  /** `yjs_snapshot.last_used_at`, мс: дата черновика без колонки времени (AR1). */
  readonly lastUsedAt: number;
}

/** Чем закончилась запись: длина состояния в байтах. */
export interface InitialNoteSnapshotResult {
  /** `length(state)` записанного снапшота. */
  readonly stateBytes: number;
}

/**
 * Собирает документ v1 и пишет его снапшот в транзакции вызывающего (AC1).
 *
 * `applied_seq = 0` и `etag = NULL` — не «значение по умолчанию», а факт:
 * снапшот не впитал ни одного апдейта и получен не по HTTP, поэтому валидатора
 * условного `GET` у него нет (AD-54). Заголовок и тело пусты: корни
 * материализуются, но пустые типы не кодируются в state — их достроит
 * `openNoteDocument` по тому же `noteType` (AD-43).
 */
export async function writeInitialSnapshotInTransaction(
  tx: SqlDriver,
  input: InitialNoteSnapshotInput,
): Promise<InitialNoteSnapshotResult> {
  const doc = new Y.Doc();

  try {
    const meta = doc.getMap(META_ROOT);
    meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
    meta.set('noteType', input.noteType);

    materializeDocumentRoots(doc, input.noteType);

    const state = Y.encodeStateAsUpdate(doc);

    await writeSnapshotStateInTransaction(tx, {
      noteId: input.noteId,
      generation: input.generation,
      state,
      lastUsedAt: input.lastUsedAt,
    });

    return { stateBytes: state.length };
  } finally {
    doc.destroy();
  }
}

/**
 * Применение bootstrap-контента к пустому `Y.Doc` с guard'ами (AC4, AC5).
 *
 * Порядок ровно тот, который требует AC4 и AD-54: создать пустой `Y.Doc`,
 * применить полный `update` (`Y.applyUpdate`, yjs 13.6.33), и только потом
 * проверять `meta.schemaVersion`, `meta.noteType` и `noteGeneration`. Обратный
 * порядок («проверить по конверту и применить») доверял бы конверту больше, чем
 * документу: сервер мог прислать конверт generation N и документ generation N-1,
 * и клиент применил бы чужие правки (AD-35).
 *
 * Любое несовпадение — отказ **без исправления**: документ не «приводится» к
 * ожидаемому типу, `schemaVersion` не подменяется, generation не переименовывается.
 * Автоматического rebase нет (AD-35), неизвестная схема — read-only (AD-43), а
 * документ, не проходящий схему v1, не персистится вовсе.
 *
 * Владелец контента — нативный `Y.Doc` (AD-27): функция возвращает именно тот
 * документ, который дальше живёт в контентном слое, а не JSON-представление.
 */

import * as Y from 'yjs';

import { readDocumentPreview } from './preview';
import { DOCUMENT_SCHEMA_VERSION, materializeDocumentRoots, readDocumentShape } from './schema';
import { normalizeNoteTitle, readDocumentTitle } from './title';

/**
 * Почему контент не применён.
 *
 * Три причины из AC4 (`SCHEMA_UNSUPPORTED`, `TYPE_MISMATCH`,
 * `GENERATION_MISMATCH`) плюс `DOCUMENT_SCHEMA_INVALID` — документ не проходит
 * схему v1 (AD-43). Каждая — терминальна для этой загрузки: повторять тот же
 * ответ бессмысленно, «исправлять» чужой документ запрещено.
 */
export type ContentRejectionReason =
  | 'SCHEMA_UNSUPPORTED'
  | 'TYPE_MISMATCH'
  | 'GENERATION_MISMATCH'
  | 'DOCUMENT_SCHEMA_INVALID';

/** Конверт ответа `NoteContent`: то, что сервер утверждает о документе. */
export interface NoteContentEnvelope {
  /** `NoteContent.noteGeneration` — поколение, к которому относится update. */
  readonly noteGeneration: number;
  /** `NoteContent.schemaVersion` — версия схемы документа по конверту. */
  readonly schemaVersion: number;
}

/** Вход применения: байты update, ожидания проекции и конверт ответа. */
export interface ApplyNoteContentInput {
  /** Декодированный полный state update. */
  readonly update: Uint8Array;
  /** `notes.type` — тип заметки в локальной проекции (AC4). */
  readonly noteType: string;
  /** `notes.note_generation` — текущее поколение заметки (AC4, AD-35). */
  readonly noteGeneration: number;
  readonly content: NoteContentEnvelope;
}

/** Результат применения: либо документ, либо типизированная причина отказа. */
export type ApplyNoteContentResult =
  | {
      readonly ok: true;
      readonly doc: Y.Doc;
      /** Заголовок, нормализованный по AD-26 (пустой → `null`). */
      readonly title: string | null;
      /** Начало текста заметки для строки списка; пустым не бывает при валидном документе. */
      readonly preview: string;
      readonly schemaVersion: number;
      readonly noteType: string;
    }
  | { readonly ok: false; readonly reason: ContentRejectionReason };

/**
 * Применяет `update` к новому документу и проверяет схему и поколение.
 *
 * Документ создаётся здесь и нигде больше: `Y.Doc` — владелец контента (AD-27),
 * а не промежуточный объект разбора. При отказе документ не возвращается, то
 * есть вызывающий физически не может его персистить.
 */
export function applyNoteContent(input: ApplyNoteContentInput): ApplyNoteContentResult {
  const doc = new Y.Doc();

  try {
    Y.applyUpdate(doc, input.update);
  } catch {
    // Нечитаемый update — не «пустой контент»: применить нечего, а молчаливая
    // подмена скрыла бы расхождение с контрактом (AD-38, AD-43).
    doc.destroy();

    return { ok: false, reason: 'DOCUMENT_SCHEMA_INVALID' };
  }

  const shape = readDocumentShape(doc);

  if (shape === null) {
    doc.destroy();

    return { ok: false, reason: 'DOCUMENT_SCHEMA_INVALID' };
  }

  // Схема проверяется и в документе, и в конверте: расхождение между ними —
  // тоже неизвестная версия, а не «возьмём ту, что поновее» (AD-43).
  if (
    shape.schemaVersion !== DOCUMENT_SCHEMA_VERSION ||
    input.content.schemaVersion !== DOCUMENT_SCHEMA_VERSION
  ) {
    doc.destroy();

    return { ok: false, reason: 'SCHEMA_UNSUPPORTED' };
  }

  if (shape.noteType !== input.noteType) {
    doc.destroy();

    return { ok: false, reason: 'TYPE_MISMATCH' };
  }

  if (input.content.noteGeneration !== input.noteGeneration) {
    doc.destroy();

    return { ok: false, reason: 'GENERATION_MISMATCH' };
  }

  materializeDocumentRoots(doc, shape.noteType);

  return {
    ok: true,
    doc,
    title: normalizeNoteTitle(readDocumentTitle(doc)),
    preview: readDocumentPreview(doc),
    schemaVersion: shape.schemaVersion,
    noteType: shape.noteType,
  };
}

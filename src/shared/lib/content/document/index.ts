/**
 * Внутренний barrel контентного слоя документа (AC4, AC5).
 *
 * Модули документа не обязаны быть публичными: наружу контентный слой отдаёт
 * загрузку и состояние, а `Y.Doc` из `applyNoteContent` получает только тот, кто
 * пишет снапшот и заголовок.
 */
export {
  applyNoteContent,
  type ApplyNoteContentInput,
  type ApplyNoteContentResult,
  type ContentRejectionReason,
  type NoteContentEnvelope,
} from './apply';
export {
  resolveNoteEditability,
  type NoteEditability,
  type NoteEditabilityInput,
  type NoteEditabilityReason,
} from './editability';
export {
  CHECKLIST_ROOT,
  DOCUMENT_NOTE_TYPES,
  DOCUMENT_SCHEMA_VERSION,
  META_ROOT,
  TEXT_ROOT,
  TITLE_ROOT,
  materializeDocumentRoots,
  readDocumentShape,
  type DocumentShape,
} from './schema';
export {
  normalizeNoteTitle,
  readDocumentTitle,
  readNormalizedNoteTitle,
} from './title';

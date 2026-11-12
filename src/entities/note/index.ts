/**
 * Публичный API среза `entities/note` (AD-50).
 *
 * Ровно то, что нужно экрану списка: хук чтения строк, строка, её скелетон, тип
 * проекции и — с E2-S4 — состояние контента строки (`contentState`). Ничего «на
 * будущее»: ни селекторов, ни стора, ни доступа к базе; страница не знает, откуда
 * приходят данные (AD-41).
 *
 * Это единственный срез, который обращается к `shared/lib/storage`
 * (`openAppDatabase`, `listByWorkspace`, `count`) и к контентному движку
 * `shared/lib/content` (`useNoteContent`): правило «pages не импортируют
 * shared/lib» проверяет Steiger (AD-50), поэтому дверь к контенту для страницы —
 * именно `entities/note`, а не сам движок. С E2-S3 у среза нет workspace по
 * умолчанию: обязательный `workspaceId` приходит от `entities/workspace`, поэтому
 * список показывает то, что нашлось у пользователя, а не синтетический сид.
 */
export { useNotesList } from './model/useNotesList';
export { useNoteContent } from './model/useNoteContent';
export { useNoteContentPrefetch } from './model/useNoteContentPrefetch';
export type {
  NoteContentPrefetchResult,
  UseNoteContentPrefetchOptions,
} from './model/useNoteContentPrefetch';
export type {
  ContentPrefetchEngine,
  ContentPrefetchSnapshot,
} from './model/contentPrefetch';
export {
  EMPTY_NOTE_CONTENT_VIEW,
  type NoteContentController,
  type NoteContentControllerDeps,
  type NoteContentView,
} from './model/noteContentState';
export type { NoteContentAuth, NoteContentResult, UseNoteContentOptions } from './model/useNoteContent';
export type {
  NoteContentState,
  NoteContentUnavailableReason,
} from '@/shared/lib/content';
export type { NotesListResult, UseNotesListOptions } from './model/types';
export type { NotesListStatus } from './model/types';
export {
  NOTE_ROW_CONTENT_NOTICES,
  formatNoteContentNotice,
  formatNoteRow,
  resolveNoteRowContentState,
} from './model/noteRowFormat';
export type {
  NoteRowContentNotice,
  NoteRowContentState,
  NoteRowView,
  ResolveNoteRowContentStateInput,
} from './model/noteRowFormat';
export { NoteListRow } from './ui/NoteListRow';
export type { NoteListRowProps } from './ui/NoteListRow';
export { NoteListRowSkeleton } from './ui/NoteListRowSkeleton';
export type { NoteProjection } from './model/types';

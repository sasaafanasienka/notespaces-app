/**
 * Публичный API среза `entities/note` (AD-50).
 *
 * Ровно то, что нужно экрану списка: хук чтения, строка, её скелетон и тип
 * проекции. Ничего «на будущее»: ни селекторов, ни стора, ни доступа к базе —
 * страница не знает, откуда приходят данные (AD-41).
 *
 * Это единственный срез, который обращается к `shared/lib/storage`
 * (`openAppDatabase`, `listByWorkspace`, `count`); правило «pages не
 * импортируют shared/lib» проверяет Steiger (AD-50). С E2-S3 у среза нет
 * workspace по умолчанию: обязательный `workspaceId` приходит от
 * `entities/workspace`, поэтому список показывает то, что нашлось у
 * пользователя, а не синтетический сид.
 */
export { useNotesList } from './model/useNotesList';
export type { NotesListResult, UseNotesListOptions } from './model/types';
export { NoteListRow } from './ui/NoteListRow';
export type { NoteListRowProps } from './ui/NoteListRow';
export { NoteListRowSkeleton } from './ui/NoteListRowSkeleton';
export type { NoteProjection } from './model/types';

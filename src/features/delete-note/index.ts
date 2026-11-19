/**
 * Публичный API среза `features/delete-note` (AD-50, E6-S8 AC4–AC6).
 *
 * Срез действий пользователя над жизненным циклом заметки: удаление, возврат из
 * корзины и явная очистка. Страница получает готовые кнопки и чистую модель
 * строки корзины, а не доступ к outbox.
 */

export {
  daysUntilPurge,
  deleteNoteAction,
  describeLifecycleFailure,
  formatPurgeAfter,
  PURGE_ACTION_LABEL,
  PURGING_ACTION_LABEL,
  purgeNoteAction,
  readPurgeAfter,
  RESTORE_ACTION_LABEL,
  restoreNoteAction,
  trashItemView,
  type NoteLifecycleFailure,
  type TrashItemView,
} from './model/deleteNoteState';
export { DeleteNoteButton } from './ui/DeleteNoteButton';
export type { DeleteNoteButtonProps } from './ui/DeleteNoteButton';
export { RestoreNoteButton } from './ui/RestoreNoteButton';
export type { RestoreNoteButtonProps } from './ui/RestoreNoteButton';

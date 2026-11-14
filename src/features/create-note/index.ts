/**
 * Публичный API среза `features/create-note` (AD-50, E6-S8 AC6).
 *
 * Срез действия пользователя: чистое ядро (состояния создания) и кнопка. Страница
 * не импортирует `shared/lib` и не строит команду сама — это единственная дверь
 * создания заметки.
 */

export {
  CREATE_NOTE_TEST_IDS,
  createAppCreateNoteController,
  createCreateNoteController,
  describeCreateNoteFailure,
  EMPTY_CREATE_NOTE_STATE,
  reduceCreateNote,
  type CreateNoteController,
  type CreateNoteControllerDeps,
  type CreateNoteEvent,
  type CreateNoteState,
  type CreateNoteStatus,
} from './model/createNoteState';
export { CreateNoteButton } from './ui/CreateNoteButton';
export type { CreateNoteButtonProps } from './ui/CreateNoteButton';

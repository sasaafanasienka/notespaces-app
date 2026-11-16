/**
 * Публичный API среза `features/edit-checklist` (E9-S2; AD-50).
 *
 * Наружу — ровно действия пользователя и их чистое состояние: кнопка добавления,
 * поле текста, кнопка удаления и словарь/функции состояния `idle|pending|failed`.
 * Ни порта сессии, ни `Y.Doc`, ни движка: запись идёт через `@/entities/note`, а
 * композиция — на странице (AD-50). `testID` компоненты получают пропсами, чтобы
 * словарь разметки жил в одном месте.
 */

export {
  AddItemButton,
  type AddItemButtonProps,
} from './ui/AddItemButton';
export {
  ChecklistItemDeleteButton,
  type ChecklistItemDeleteButtonProps,
} from './ui/ChecklistItemDeleteButton';
export {
  ChecklistItemTextInput,
  type ChecklistItemTextInputProps,
} from './ui/ChecklistItemTextInput';
export {
  CHECKLIST_ACTIONS,
  CHECKLIST_ACTION_STATUSES,
  CHECKLIST_ACTION_TEXTS,
  canRunChecklistAction,
  checklistActionStatus,
  resolveChecklistActionState,
  type ChecklistActionName,
  type ChecklistActionState,
  type ChecklistActionStateInput,
  type ChecklistActionStatus,
} from './model/checklistActionState';

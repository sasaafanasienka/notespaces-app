/**
 * Публичный API среза `features/edit-checklist` (E9-S2, E9-S3; AD-50).
 *
 * Наружу — ровно действия пользователя и их чистое состояние: кнопка добавления,
 * поле текста, кнопка удаления, кнопки перестановки и переключатель отметки, плюс
 * словарь/функции состояния `idle|pending|failed` и решение «куда идёт отметка»
 * (`checklistCheckAction`). Ни порта сессии, ни документа, ни движка: запись идёт
 * через `@/entities/note`, а композиция — на странице (AD-50). `testID` компоненты
 * получают пропсами, чтобы словарь разметки жил в одном месте.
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
  MoveItemButton,
  type ChecklistMoveDirection,
  type MoveItemButtonProps,
} from './ui/MoveItemButton';
export {
  ToggleItemButton,
  type ToggleItemButtonProps,
} from './ui/ToggleItemButton';
export {
  CHECKLIST_ACTIONS,
  CHECKLIST_ACTION_STATUSES,
  CHECKLIST_ACTION_TEXTS,
  CHECKLIST_CHECK_ACTIONS,
  canRunChecklistAction,
  checklistActionStatus,
  checklistCheckAction,
  checklistReorderReason,
  resolveChecklistActionState,
  type ChecklistActionName,
  type ChecklistActionState,
  type ChecklistActionStateInput,
  type ChecklistActionStatus,
  type ChecklistCheckAction,
  type ChecklistCheckActionInput,
  type ChecklistCheckActionMode,
} from './model/checklistActionState';

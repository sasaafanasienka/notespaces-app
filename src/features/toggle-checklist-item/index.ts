/**
 * Публичный API среза `features/toggle-checklist-item` (E7-S7; AD-20, AD-49,
 * AD-50).
 *
 * Наружу — чистое решение переключателя, одно действие (постановка
 * `PATCH_OCCURRENCE` через движок) и ряд пункта. Ни `occurrences`, ни документ
 * срез не пишет: overlay живёт в occurrence, а Yjs правит контентный слой
 * (AD-20, AD-27).
 */

export {
  CHECKLIST_TOGGLE_MODES,
  TOGGLE_CHECKLIST_ITEM_REFUSALS,
  TOGGLE_CHECKLIST_ITEM_TEXTS,
  toggleChecklistItemAction,
  toggleChecklistItemState,
  type ChecklistToggleMode,
  type ToggleChecklistItemInput,
  type ToggleChecklistItemPlan,
  type ToggleChecklistItemRefusal,
} from './model/toggleChecklistItemState';

export {
  ChecklistItemRow,
  type ChecklistItemRowProps,
} from './ui/ChecklistItemRow';

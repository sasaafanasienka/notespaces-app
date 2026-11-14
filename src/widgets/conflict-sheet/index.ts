/**
 * Публичный API среза `widgets/conflict-sheet` (E6-S6; AD-50).
 *
 * Наружу — компонент листа и чистая модель: страница собирает снимок конфликта из
 * публичного API `entities/note`, переводит его в вход листа (`screenState.ts`) и
 * передаёт пропсами. Ни движков, ни базы, ни сети срез не отдаёт и не
 * импортирует: всё, что нужно листу, приходит сверху.
 */

export { ConflictSheet } from './ui/ConflictSheet';
export type { ConflictSheetProps } from './ui/ConflictSheet';
export {
  buildConflictSheetView,
  conflictFieldTestId,
  CONFLICT_SHEET_TEST_IDS,
  CONFLICT_SHEET_TEXTS,
  formatConflictValue,
} from './model/conflictSheet';
export type {
  ConflictSheetAction,
  ConflictSheetBlockedReason,
  ConflictSheetConflict,
  ConflictSheetField,
  ConflictSheetFieldValue,
  ConflictSheetView,
} from './model/conflictSheet';

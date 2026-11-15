/**
 * Публичный API среза `entities/schedule` (E7-S5, AC4, AC5; AD-14, AD-24, AD-50).
 *
 * Наружу уходит модель расписания и её UI, но не движки: страница не импортирует
 * `shared/lib` (AD-50), а срез для неё — единственная дверь к проекции `schedules`
 * и к намерению в outbox.
 *
 * Что именно отдаётся:
 * - форма (`recurrenceForm`): валидатор `Recurrence`/`startDate`/`timezone` с
 *   типизированными кодами отказов и проверкой IANA без пересчёта дат;
 * - намерение (`scheduleIntent`): `PutScheduleValue` из формы, сравнение
 *   подтверждённого с намерением;
 * - снимок (`scheduleState`): `empty | ready | intent-pending | conflict |
 *   rejected` и доступность действий;
 * - описание (`scheduleSummary`): человекочитаемая строка из полей;
 * - хук `useNoteSchedule` и компонент `ScheduleSummary`.
 *
 * Чего нет: ни записи в `schedules`/`occurrences`, ни расчёта дат повторения, ни
 * «сегодня» (это E7-S6). Проекция остаётся подтверждённым (AD-24).
 */

export {
  checkTimezone,
  emptyRecurrenceForm,
  emptyScheduleForm,
  intlTimezoneProbe,
  isCalendarDate,
  RECURRENCE_END_MODES,
  scheduleFormFromSchedule,
  SCHEDULE_FORM_ISSUE_CODES,
  TIMEZONE_STATUS,
  validateRecurrenceShape,
  validateScheduleForm,
  type RecurrenceEndMode,
  type RecurrenceForm,
  type ScheduleForm,
  type ScheduleFormIssue,
  type ScheduleFormIssueCode,
  type ScheduleFormValidation,
  type ScheduleFormValue,
  type TimezoneProbe,
  type TimezoneStatus,
} from './model/recurrenceForm';

export {
  buildScheduleValue,
  sameRecurrence,
  sameScheduleValue,
  type BuildScheduleValueInput,
  type ScheduleIdSource,
} from './model/scheduleIntent';

export {
  buildScheduleState,
  readNoteSchedule,
  SCHEDULE_ACTION_BLOCKS,
  SCHEDULE_STATE_KINDS,
  scheduleAvailability,
  type NoteScheduleNote,
  type NoteScheduleSnapshot,
  type ReadNoteScheduleOptions,
  type ScheduleActionBlock,
  type ScheduleAvailability,
  type ScheduleConflictState,
  type ScheduleEmptyState,
  type ScheduleIntentPendingState,
  type ScheduleReadyState,
  type ScheduleRejectedState,
  type ScheduleState,
  type ScheduleStateKind,
} from './model/scheduleState';

export {
  describeRecurrence,
  describeSchedule,
  formatCalendarDate,
  pluralRu,
  type ScheduleDescriptionInput,
} from './model/scheduleSummary';

export {
  createAppNoteScheduleController,
  createNoteScheduleController,
  EMPTY_NOTE_SCHEDULE_SNAPSHOT,
  EMPTY_NOTE_SCHEDULE_VIEW,
  useNoteSchedule,
  type NoteScheduleController,
  type NoteScheduleControllerDeps,
  type NoteScheduleResult,
  type NoteScheduleView,
  type UseNoteScheduleOptions,
} from './model/useNoteSchedule';

export { ScheduleSummary, type ScheduleSummaryProps } from './ui/ScheduleSummary';

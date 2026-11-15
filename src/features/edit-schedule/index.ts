/**
 * Публичный API среза `features/edit-schedule` (E7-S5, AC3, AC5; AD-29, AD-50).
 *
 * Срез действия: чистое ядро (состояния сохранения/удаления, тексты отказов),
 * подписи формы и кнопки. Страница не импортирует `shared/lib` и не строит
 * команду сама — это единственная дверь к `putSchedule`/`deleteSchedule`.
 *
 * Наружу не уходят ни `payload_json`, ни строка outbox: только состояния и
 * `commandId`, чтобы экран перечитал снимок (AD-41).
 */

export {
  createAppEditScheduleController,
  createEditScheduleController,
  describeEditScheduleFailure,
  EDIT_SCHEDULE_TEST_IDS,
  EMPTY_EDIT_SCHEDULE_STATE,
  isEditScheduleBusy,
  reduceEditSchedule,
  type AppEditScheduleControllerInput,
  type EditScheduleController,
  type EditScheduleControllerDeps,
  type EditScheduleEvent,
  type EditScheduleState,
  type EditScheduleStatus,
} from './model/editScheduleState';

export {
  describeScheduleFormIssues,
  SCHEDULE_FORM_ISSUE_LABELS,
  SCHEDULE_FORM_PATH_LABELS,
} from './model/scheduleFormLabels';

export {
  EditScheduleButton,
  ScheduleDeleteButton,
  ScheduleSaveButton,
  type EditScheduleButtonProps,
  type ScheduleDeleteButtonProps,
  type ScheduleSaveButtonProps,
} from './ui/EditScheduleButton';

export {
  RECURRENCE_FIELD_TEST_IDS,
  RecurrenceFields,
  type RecurrenceFieldsProps,
} from './ui/RecurrenceFields';

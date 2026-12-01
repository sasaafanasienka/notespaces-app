/**
 * Публичный API среза `entities/occurrence` (E7-S4, E7-S6; AD-20, AD-24, AD-40,
 * AD-50, AD-51).
 *
 * Наружу уходят четыре вещи:
 * - **модель overlay** (E7-S4): какой `checked` авторитетен для пары «тип
 *   заметки + вид расписания» и как собрать строки чек-листа;
 * - **календарь** (E7-S6): диапазон как транспортный параметр, строки за
 *   диапазон из SQLite, окно `GET /notes/{id}/occurrences` и «сегодня» в
 *   таймзоне серии;
 * - **модель списка**: порядок `localDate`, `id`, признак «сегодня»,
 *   `todayAvailable`, состояние окна и три состояния календаря;
 * - **UI сущности** и хук: страница не импортирует движки (AD-50), а получает
 *   готовое представление `useNoteOccurrences`.
 *
 * Чего здесь нет: ни Yjs, ни SQL по месту, ни второго пути записи occurrence.
 * Запись окна идёт через публичную функцию движка
 * (`applyOccurrenceUpsertsInTransaction`), а не через этот срез: сущность
 * решает «что показать», движок — «что записать» (AR8).
 */

export {
  CHECKLIST_AUTHORITIES,
  CHECKLIST_NOTE_TYPES,
  CHECKLIST_SCHEDULE_KINDS,
  nextChecklistState,
  resolveChecklistAuthority,
  resolveOccurrenceChecklist,
  unknownItemIds,
  type ChecklistAuthority,
  type OccurrenceChecklistItem,
  type OccurrenceChecklistRow,
  type ResolveOccurrenceChecklistInput,
} from './model/occurrenceChecklist';

export {
  isRangeReady,
  readOccurrenceRange,
  readStoredRange,
  WHOLE_RANGE,
  type OccurrenceRange,
} from './model/occurrenceRange';

/*
 * Лента календаря (CAP-1, CAP-2, CAP-3, CAP-5). Наружу — то, что нужно странице
 * `calendar`: «сегодня» устройства, окно дней, рост окна на неделю, модель ленты,
 * автодогрузка дат окна и хук. Догрузка — сеть сущности: страница запросов не
 * делает.
 */
export {
  addDays,
  CALENDAR_WINDOW_DAYS,
  CALENDAR_WINDOW_GROWTH_DAYS,
  calendarSpanDays,
  calendarWindowDays,
  deviceToday,
  growCalendarWindow,
  parseCivilDate,
  resetDeviceTodayCacheForTests,
  weekdayIndex,
  type CalendarWindow,
  type CalendarWindowEdge,
  type CalendarWindowGrowth,
  type CivilDate,
  type DeviceTodayFormatFactory,
  type DeviceTodayFormatter,
  type DeviceTodayOptions,
  type DeviceTodayPart,
} from './model/calendarWindow';

export {
  createAppCalendarAutoload,
  createCalendarAutoload,
  EMPTY_CALENDAR_AUTOLOAD_SUMMARY,
  type AppCalendarAutoloadInput,
  type CalendarAutoload,
  type CalendarAutoloadPorts,
  type CalendarAutoloadSummary,
  type CalendarAutoloadTarget,
} from './model/calendarAutoload';

export {
  buildCalendarFeed,
  CALENDAR_AUTOLOAD_PHASES,
  CALENDAR_FEED_PHASES,
  createAppCalendarFeedController,
  createCalendarFeedController,
  EMPTY_CALENDAR_FEED_VIEW,
  IDLE_CALENDAR_AUTOLOAD_VIEW,
  useCalendarFeed,
  type AppCalendarFeedInput,
  type CalendarAutoloadPhase,
  type CalendarAutoloadView,
  type CalendarFeed,
  type CalendarFeedController,
  type CalendarFeedControllerDeps,
  type CalendarFeedDay,
  type CalendarFeedInput,
  type CalendarFeedNote,
  type CalendarFeedPhase,
  type CalendarFeedResult,
  type CalendarFeedView,
  type UseCalendarFeedOptions,
} from './model/calendarDayFeed';

export {
  resetSeriesTodayCacheForTests,
  seriesToday,
  type SeriesTodayFormatFactory,
  type SeriesTodayFormatter,
  type SeriesTodayOptions,
  type SeriesTodayPart,
} from './model/seriesToday';

export {
  createAppOccurrenceWindow,
  createOccurrenceWindow,
  IDLE_OCCURRENCE_WINDOW,
  OCCURRENCE_WINDOW_FAILURES,
  OCCURRENCE_WINDOW_PHASES,
  type AppOccurrenceWindowInput,
  type OccurrenceWindowClient,
  type OccurrenceWindowController,
  type OccurrenceWindowFailure,
  type OccurrenceWindowOutcome,
  type OccurrenceWindowPhase,
  type OccurrenceWindowPorts,
  type OccurrenceWindowState,
} from './model/occurrenceWindow';

export {
  buildOccurrenceListState,
  describeOccurrenceStatus,
  OCCURRENCE_CALENDAR_KINDS,
  OCCURRENCE_ROW_SYNC_KINDS,
  OCCURRENCE_STATUS_LABELS,
  type OccurrenceCalendarKind,
  type OccurrenceCalendarRow,
  type OccurrenceListInput,
  type OccurrenceListState,
  type OccurrenceRowSyncKind,
} from './model/occurrenceListState';

export {
  createAppOccurrenceChecklistController,
  createOccurrenceChecklistController,
  EMPTY_OCCURRENCE_CHECKLIST_VIEW,
  OCCURRENCE_CHECKLIST_PHASES,
  useOccurrenceChecklist,
  type AppOccurrenceChecklistInput,
  type OccurrenceChecklistController,
  type OccurrenceChecklistControllerDeps,
  type OccurrenceChecklistPhase,
  type OccurrenceChecklistResult,
  type OccurrenceChecklistView,
  type OccurrenceDocumentHandle,
  type OccurrenceDocumentOpener,
  type UseOccurrenceChecklistOptions,
} from './model/occurrenceChecklistView';

export {
  createAppNoteOccurrencesController,
  createNoteOccurrencesController,
  EMPTY_NOTE_OCCURRENCES_VIEW,
  useNoteOccurrences,
  type AppNoteOccurrencesInput,
  type NoteOccurrencesController,
  type NoteOccurrencesControllerDeps,
  type NoteOccurrencesResult,
  type NoteOccurrencesView,
  type OccurrenceSessionAuth,
  type UseNoteOccurrencesOptions,
} from './model/useNoteOccurrences';

export { OccurrenceChecklist, type OccurrenceChecklistProps } from './ui/OccurrenceChecklist';
export { OccurrenceList, type OccurrenceListProps } from './ui/OccurrenceList';
export { OccurrenceRow, type OccurrenceRowProps } from './ui/OccurrenceRow';

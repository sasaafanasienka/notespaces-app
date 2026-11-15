/**
 * Публичный API страницы `pages/note-schedule` (E7-S5, E7-S6, E7-S7; AD-50).
 *
 * Наружу — экран и чистые решения о его состоянии: маршрут `app` монтирует
 * страницу, тесты проверяют `scheduleScreenState`/`calendarScreenState`/
 * `occurrenceScreenState` без рендера. Второго словаря `testID` нет: страница,
 * тест и статический страж читают `SCHEDULE_SCREEN_TEST_IDS`,
 * `CALENDAR_SCREEN_TEST_IDS` и `OCCURRENCE_SCREEN_TEST_IDS`.
 */

export {
  CALENDAR_SCREEN_REQUIRED_TEST_IDS,
  CALENDAR_SCREEN_TEST_IDS,
  CALENDAR_SCREEN_TEXTS,
  calendarScreenState,
  OCCURRENCE_SCREEN_REQUIRED_TEST_IDS,
  OCCURRENCE_SCREEN_TEXTS,
  OCCURRENCE_SCREEN_TEST_IDS,
  OCCURRENCE_SECTION_KINDS,
  occurrenceScreenState,
  SCHEDULE_SCREEN_TEST_IDS,
  scheduleScreenState,
  type CalendarScreenInput,
  type CalendarScreenKind,
  type CalendarScreenView,
  type OccurrenceChecklistSectionInput,
  type OccurrenceSectionInput,
  type OccurrenceSectionKind,
  type OccurrenceSectionView,
  type ScheduleScreenInput,
  type ScheduleScreenKind,
  type ScheduleScreenMode,
  type ScheduleScreenView,
} from './model/scheduleScreenState';

export { NoteSchedulePage, type NoteSchedulePageProps } from './ui/NoteSchedulePage';

/**
 * Публичный API страницы `pages/note-schedule` (E7-S5, AC4, AC5; AD-50).
 *
 * Наружу — экран и чистое решение о его состоянии: маршрут `app` монтирует
 * страницу, тест проверяет `scheduleScreenState` без рендера. Второго словаря
 * `testID` нет: страница, тест и статический страж читают `SCHEDULE_SCREEN_TEST_IDS`.
 */

export {
  SCHEDULE_SCREEN_TEST_IDS,
  scheduleScreenState,
  type ScheduleScreenInput,
  type ScheduleScreenKind,
  type ScheduleScreenView,
} from './model/scheduleScreenState';

export { NoteSchedulePage, type NoteSchedulePageProps } from './ui/NoteSchedulePage';

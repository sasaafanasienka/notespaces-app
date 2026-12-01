/**
 * Публичный API страницы `pages/calendar` (CAP-1, CAP-2, CAP-5; AD-50).
 *
 * Наружу — экран и чистые решения о его состоянии: маршрут `app` монтирует
 * страницу, тесты проверяют `calendarScreenState` без рендера. Второго словаря
 * `testID` нет: страница, тест и статический страж читают
 * `CALENDAR_SCREEN_TEST_IDS`, `CALENDAR_SCREEN_REQUIRED_TEST_IDS` и
 * `CALENDAR_SCREEN_TEXTS`.
 */

export {
  CALENDAR_SCREEN_REQUIRED_TEST_IDS,
  CALENDAR_SCREEN_TEST_IDS,
  CALENDAR_SCREEN_TEXTS,
  calendarScreenState,
  type CalendarAutoloadTone,
  type CalendarScreenDay,
  type CalendarScreenInput,
  type CalendarScreenKind,
  type CalendarScreenNote,
  type CalendarScreenView,
} from './model/calendarScreenState';

export { CalendarPage } from './ui/CalendarPage';

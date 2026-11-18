/**
 * Тексты формы расписания (E7-S5, AC1, AC5; AD-38).
 *
 * Модель (`entities/schedule/model/recurrenceForm.ts`) отдаёт код отказа и путь
 * поля, а не текст: подсказка — часть интерфейса, и её словарь живёт там, где
 * живёт форма. Разбор сообщения запрещён (AD-38), поэтому перевод идёт по коду, а
 * неизвестный код показывается как «проверьте поле» — без выдуманного смысла.
 *
 * Все подписи — данные, а не JSX: их проверяет тест без рендера, и они не могут
 * разойтись с тем, что видит пользователь в поле.
 */

import { SCHEDULE_FORM_ISSUE_CODES, type ScheduleFormIssue } from '@/entities/schedule';
import { COPY } from '@/shared/config';

/** Подписи полей по пути контракта: путь и подпись не расходятся. */
export const SCHEDULE_FORM_PATH_LABELS: Readonly<Record<string, string>> = {
  startDate: COPY.schedule.path.startDate,
  timezone: COPY.schedule.path.timezone,
  'recurrence.frequency': COPY.schedule.path.frequency,
  'recurrence.interval': COPY.schedule.path.interval,
  'recurrence.weekdays': COPY.schedule.path.weekdays,
  'recurrence.end': COPY.schedule.path.end,
  'recurrence.end.untilDate': COPY.schedule.path.untilDate,
  'recurrence.end.count': COPY.schedule.path.count,
  recurrence: COPY.schedule.path.recurrence,
};

/** Подписи отказов по коду. */
export const SCHEDULE_FORM_ISSUE_LABELS: Readonly<Record<string, string>> = {
  [SCHEDULE_FORM_ISSUE_CODES.invalidStartDate]: COPY.schedule.issue.invalidStartDate,
  [SCHEDULE_FORM_ISSUE_CODES.invalidTimezone]: COPY.schedule.issue.invalidTimezone,
  [SCHEDULE_FORM_ISSUE_CODES.invalidFrequency]: COPY.schedule.issue.invalidFrequency,
  [SCHEDULE_FORM_ISSUE_CODES.invalidInterval]: COPY.schedule.issue.invalidInterval,
  [SCHEDULE_FORM_ISSUE_CODES.weekdaysRequired]: COPY.schedule.issue.weekdaysRequired,
  [SCHEDULE_FORM_ISSUE_CODES.weekdaysForbidden]: COPY.schedule.issue.weekdaysForbidden,
  [SCHEDULE_FORM_ISSUE_CODES.invalidWeekday]: COPY.schedule.issue.invalidWeekday,
  [SCHEDULE_FORM_ISSUE_CODES.duplicateWeekday]: COPY.schedule.issue.duplicateWeekday,
  [SCHEDULE_FORM_ISSUE_CODES.invalidEnd]: COPY.schedule.issue.invalidEnd,
  [SCHEDULE_FORM_ISSUE_CODES.invalidUntilDate]: COPY.schedule.issue.invalidUntilDate,
  [SCHEDULE_FORM_ISSUE_CODES.invalidCount]: COPY.schedule.issue.invalidCount,
  [SCHEDULE_FORM_ISSUE_CODES.invalidRecurrence]: COPY.schedule.issue.invalidRecurrence,
};

/** Текст одного отказа формы: «Start date: …». */
export function describeScheduleFormIssue(issue: ScheduleFormIssue): string {
  const path = SCHEDULE_FORM_PATH_LABELS[issue.path] ?? issue.path;
  const label = SCHEDULE_FORM_ISSUE_LABELS[issue.code] ?? COPY.schedule.issue.fallback;

  return `${path}: ${label}`;
}

/** Подпись ошибки формы списком: экран показывает одну строку, а не поле на поле. */
export function describeScheduleFormIssues(issues: readonly ScheduleFormIssue[]): string | null {
  if (issues.length === 0) {
    return null;
  }

  return issues.map(describeScheduleFormIssue).join('\n');
}

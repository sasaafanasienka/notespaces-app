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

/** Подписи полей по пути контракта: путь и подпись не расходятся. */
export const SCHEDULE_FORM_PATH_LABELS: Readonly<Record<string, string>> = {
  startDate: 'Дата начала',
  timezone: 'Часовой пояс',
  'recurrence.frequency': 'Частота',
  'recurrence.interval': 'Интервал',
  'recurrence.weekdays': 'Дни недели',
  'recurrence.end': 'Завершение',
  'recurrence.end.untilDate': 'Дата окончания',
  'recurrence.end.count': 'Число повторений',
  recurrence: 'Повторение',
};

/** Подписи отказов по коду. */
export const SCHEDULE_FORM_ISSUE_LABELS: Readonly<Record<string, string>> = {
  [SCHEDULE_FORM_ISSUE_CODES.invalidStartDate]: 'дата в форме ГГГГ-ММ-ДД и существует в календаре',
  [SCHEDULE_FORM_ISSUE_CODES.invalidTimezone]: 'зона IANA, 1…64 символа (например Europe/Warsaw)',
  [SCHEDULE_FORM_ISSUE_CODES.invalidFrequency]: 'одна из DAILY, WEEKLY, MONTHLY',
  [SCHEDULE_FORM_ISSUE_CODES.invalidInterval]: 'целое от 1 до 365',
  [SCHEDULE_FORM_ISSUE_CODES.weekdaysRequired]: 'для еженедельного нужен хотя бы один день',
  [SCHEDULE_FORM_ISSUE_CODES.weekdaysForbidden]: 'для DAILY и MONTHLY дни недели не задаются',
  [SCHEDULE_FORM_ISSUE_CODES.invalidWeekday]: 'день недели из MO, TU, WE, TH, FR, SA, SU',
  [SCHEDULE_FORM_ISSUE_CODES.duplicateWeekday]: 'каждый день недели — один раз',
  [SCHEDULE_FORM_ISSUE_CODES.invalidEnd]: 'либо дата окончания, либо число повторений',
  [SCHEDULE_FORM_ISSUE_CODES.invalidUntilDate]: 'дата в форме ГГГГ-ММ-ДД и существует в календаре',
  [SCHEDULE_FORM_ISSUE_CODES.invalidCount]: 'целое от 1 до 10000',
  [SCHEDULE_FORM_ISSUE_CODES.invalidRecurrence]: 'правило повторения задано неверно',
};

/** Текст одного отказа формы: «Дата начала: …». */
export function describeScheduleFormIssue(issue: ScheduleFormIssue): string {
  const path = SCHEDULE_FORM_PATH_LABELS[issue.path] ?? issue.path;
  const label = SCHEDULE_FORM_ISSUE_LABELS[issue.code] ?? 'проверьте значение';

  return `${path}: ${label}`;
}

/** Подпись ошибки формы списком: экран показывает одну строку, а не поле на поле. */
export function describeScheduleFormIssues(issues: readonly ScheduleFormIssue[]): string | null {
  if (issues.length === 0) {
    return null;
  }

  return issues.map(describeScheduleFormIssue).join('\n');
}

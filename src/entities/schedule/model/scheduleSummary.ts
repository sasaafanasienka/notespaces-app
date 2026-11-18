/**
 * Человекочитаемое описание расписания из его полей (E7-S5, AC4; AD-14, AD-38,
 * AD-40).
 *
 * Всё здесь — строки из уже пришедших значений: частота, интервал, дни недели,
 * `untilDate`/`count`, `startDate`. Ни одна дата не вычисляется и в `Date` не
 * парсится: `YYYY-MM-DD` показывается как `MM/DD/YYYY` перестановкой частей
 * строки, поэтому смена таймзоны устройства не меняет ни одну цифру (AD-40).
 *
 * Почему описания, а не «первая дата». Показать «следующее occurrence» значило бы
 * реализовать календарь серии на клиенте и разойтись с сервером на `MONTHLY` без
 * 31-го и на нулевой неделе `WEEKLY` (AD-14). Описание серии — это пересказ
 * правила, а не расчёт.
 *
 * Неизвестная частота не притворяется известной: значение enum, которого сборка
 * не знает, показывается как «recurrence (frequency not recognized)», а не как
 * `DAILY` (AD-38).
 */

import type { Recurrence } from '@/shared/api';
import { COPY } from '@/shared/config';

/** Подписи дней недели контракта (`MO…SU`) в порядке ISO. */
const WEEKDAY_LABELS: Readonly<Record<string, string>> = COPY.schedule.weekday;

/** Описание одноразового расписания: повторения нет. */
const ONE_TIME_LABEL = COPY.schedule.noRecurrence;

/** Описание частоты, которой нет в контракте: не угадываем (AD-38). */
const UNKNOWN_FREQUENCY_LABEL = COPY.schedule.unknownFrequency;

/** Форма календарного дня контракта: та же, что у значения расписания. */
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

/**
 * `YYYY-MM-DD` → `MM/DD/YYYY` без `Date`.
 *
 * Не дата — строка: если значение не в форме контракта, оно возвращается как
 * есть. Подставлять «date unknown» вместо значения было бы ложью о том, что
 * лежит в проекции.
 */
export function formatCalendarDate(value: string): string {
  const match = CALENDAR_DATE.exec(value);

  if (match === null) {
    return value;
  }

  const [, year = '', month = '', day = ''] = match;

  return `${month}/${day}/${year}`;
}

/**
 * Выбор английской формы числительного: 1 day, 2 days.
 *
 * Нужен, потому что интервал вводит пользователь: «every 2 weeks» и «every 5
 * weeks» — разные слова, а не одно с числом.
 */
export function pluralEn(count: number, one: string, other: string): string {
  return count === 1 ? one : other;
}

/** Дни недели в порядке значения: клиент порядок не переставляет. */
function weekdaysLabel(weekdays: readonly string[]): string {
  return weekdays.map((day) => WEEKDAY_LABELS[day] ?? day).join(', ');
}

/** «until 12/31/2026» либо «4 times» — завершение серии из полей. */
function endLabel(recurrence: Recurrence): string | null {
  const end = recurrence.end ?? null;

  if (end === null) {
    return null;
  }

  if ('untilDate' in end) {
    return COPY.schedule.until(formatCalendarDate(String(end.untilDate ?? '')));
  }

  if ('count' in end) {
    return COPY.schedule.timesCount(end.count);
  }

  return null;
}

/**
 * Описание правила повторения из его полей (AC4).
 *
 * Примеры: «every day», «every 2 weeks, Mon», «monthly, until 12/31/2026»,
 * «every 3 months, 4 times». Ни одного occurrence и ни одной вычисленной даты.
 */
export function describeRecurrence(recurrence: Recurrence | null): string {
  if (recurrence === null) {
    return ONE_TIME_LABEL;
  }

  const interval = recurrence.interval;
  const end = endLabel(recurrence);
  const suffix = end === null ? '' : `, ${end}`;
  const frequency = recurrence.frequency;

  if (frequency === 'DAILY') {
    const base =
      interval === 1 ? COPY.schedule.everyDay : COPY.schedule.everyNDays(interval);

    return `${base}${suffix}`;
  }

  if (frequency === 'WEEKLY') {
    const base =
      interval === 1 ? COPY.schedule.everyWeek : COPY.schedule.everyNWeeks(interval);
    const days = weekdaysLabel(recurrence.weekdays ?? []);

    return days === '' ? `${base}${suffix}` : `${base}, ${days}${suffix}`;
  }

  if (frequency === 'MONTHLY') {
    const base =
      interval === 1 ? COPY.schedule.monthly : COPY.schedule.everyNMonths(interval);

    return `${base}${suffix}`;
  }

  return UNKNOWN_FREQUENCY_LABEL;
}

/** Поля подтверждённого расписания, которые нужны описанию. */
export interface ScheduleDescriptionInput {
  readonly startDate: string;
  readonly timezone: string;
  readonly recurrence: Recurrence | null;
}

/**
 * Полное описание подтверждённого расписания: дата начала, зона и правило.
 *
 * `startDate` показывается как есть по календарю (AD-40) и не переводится в
 * таймзону устройства; зона подписана потому, что она часть значения и её
 * смена — осознанное действие пользователя.
 */
export function describeSchedule(schedule: ScheduleDescriptionInput): string {
  return COPY.schedule.summaryPrefix(
    formatCalendarDate(schedule.startDate),
    schedule.timezone,
    describeRecurrence(schedule.recurrence),
  );
}

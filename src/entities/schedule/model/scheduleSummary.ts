/**
 * Человекочитаемое описание расписания из его полей (E7-S5, AC4; AD-14, AD-38,
 * AD-40).
 *
 * Всё здесь — строки из уже пришедших значений: частота, интервал, дни недели,
 * `untilDate`/`count`, `startDate`. Ни одна дата не вычисляется и в `Date` не
 * парсится: `YYYY-MM-DD` показывается как `дд.мм.гггг` перестановкой частей
 * строки, поэтому смена таймзоны устройства не меняет ни одну цифру (AD-40).
 *
 * Почему описания, а не «первая дата». Показать «следующее occurrence» значило бы
 * реализовать календарь серии на клиенте и разойтись с сервером на `MONTHLY` без
 * 31-го и на нулевой неделе `WEEKLY` (AD-14). Описание серии — это пересказ
 * правила, а не расчёт.
 *
 * Неизвестная частота не притворяется известной: значение enum, которого сборка
 * не знает, показывается как «повторение (частота не распознана)», а не как
 * `DAILY` (AD-38).
 */

import type { Recurrence } from '@/shared/api';

/** Подписи дней недели контракта (`MO…SU`) в порядке ISO. */
const WEEKDAY_LABELS: Readonly<Record<string, string>> = {
  MO: 'пн',
  TU: 'вт',
  WE: 'ср',
  TH: 'чт',
  FR: 'пт',
  SA: 'сб',
  SU: 'вс',
};

/** Описание одноразового расписания: повторения нет. */
const ONE_TIME_LABEL = 'без повторения';

/** Описание частоты, которой нет в контракте: не угадываем (AD-38). */
const UNKNOWN_FREQUENCY_LABEL = 'повторение (частота не распознана)';

/** Форма календарного дня контракта: та же, что у значения расписания. */
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

/**
 * `YYYY-MM-DD` → `дд.мм.гггг` без `Date`.
 *
 * Не дата — строка: если значение не в форме контракта, оно возвращается как
 * есть. Подставлять «дата неизвестна» вместо значения было бы ложью о том, что
 * лежит в проекции.
 */
export function formatCalendarDate(value: string): string {
  const match = CALENDAR_DATE.exec(value);

  if (match === null) {
    return value;
  }

  const [, year = '', month = '', day = ''] = match;

  return `${day}.${month}.${year}`;
}

/**
 * Выбор русской формы числительного: 1 день, 2 дня, 5 дней.
 *
 * Нужен, потому что интервал вводит пользователь: «каждые 2 недели» и «каждые 5
 * недель» — разные слова, а не одно с числом.
 */
export function pluralRu(count: number, one: string, few: string, many: string): string {
  const mod100 = count % 100;
  const mod10 = count % 10;

  if (mod10 === 1 && mod100 !== 11) {
    return one;
  }

  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return few;
  }

  return many;
}

/** Дни недели в порядке значения: клиент порядок не переставляет. */
function weekdaysLabel(weekdays: readonly string[]): string {
  return weekdays.map((day) => WEEKDAY_LABELS[day] ?? day).join(', ');
}

/** «до 31.12.2026» либо «4 раза» — завершение серии из полей. */
function endLabel(recurrence: Recurrence): string | null {
  const end = recurrence.end ?? null;

  if (end === null) {
    return null;
  }

  if ('untilDate' in end) {
    return `до ${formatCalendarDate(String(end.untilDate ?? ''))}`;
  }

  if ('count' in end) {
    return `${end.count} ${pluralRu(end.count, 'раз', 'раза', 'раз')}`;
  }

  return null;
}

/**
 * Описание правила повторения из его полей (AC4).
 *
 * Примеры: «каждый день», «каждые 2 недели, пн», «ежемесячно, до 31.12.2026»,
 * «каждые 3 месяца, 4 раза». Ни одного occurrence и ни одной вычисленной даты.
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
      interval === 1
        ? 'каждый день'
        : `каждые ${interval} ${pluralRu(interval, 'день', 'дня', 'дней')}`;

    return `${base}${suffix}`;
  }

  if (frequency === 'WEEKLY') {
    const base =
      interval === 1
        ? 'каждую неделю'
        : `каждые ${interval} ${pluralRu(interval, 'неделю', 'недели', 'недель')}`;
    const days = weekdaysLabel(recurrence.weekdays ?? []);

    return days === '' ? `${base}${suffix}` : `${base}, ${days}${suffix}`;
  }

  if (frequency === 'MONTHLY') {
    const base =
      interval === 1
        ? 'ежемесячно'
        : `каждые ${interval} ${pluralRu(interval, 'месяц', 'месяца', 'месяцев')}`;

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
  return `С ${formatCalendarDate(schedule.startDate)} · ${schedule.timezone} · ${describeRecurrence(schedule.recurrence)}`;
}

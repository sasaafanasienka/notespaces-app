/**
 * Окно календаря: календарный день устройства и арифметика по строкам
 * `YYYY-MM-DD` (CAP-2, CAP-3; AD-14, AD-40).
 *
 * Что здесь есть. Одна точка, где считается «сегодня» для **глобального**
 * календаря, и чистые функции над календарными строками: сдвиг на N дней, номер
 * дня недели, окно из N подряд идущих дней, длина окна между двумя границами и
 * рост окна на неделю в обе стороны.
 *
 * Чего здесь нет и почему:
 * - **`Date` в любом виде.** Ни создания объекта даты, ни разбора строки, ни
 *   форматирования в ISO, ни геттеров полей. Строка `YYYY-MM-DD` разбирается на
 *   три числа, сдвиг считается по правилам гражданского календаря (дни от
 *   1970-01-01), а обратно собирается та же строка. Через `Date` сдвиг складывался
 *   бы с часовым поясом устройства, и «сегодня + 6» дважды в год давало бы 6 или
 *   8 дней — ровно тот баг, ради которого AD-40 запрещает пересчёт дат;
 * - **зоны серии.** `seriesToday` отвечает на вопрос «какая дата сейчас в зоне
 *   серии», и это нужно экрану одной заметки. У глобального календаря одной зоны
 *   нет: он показывает дни устройства, поэтому форматтер здесь **без** `timeZone`,
 *   а зона берётся из системы. Подставить зону серии значило бы показать чужой
 *   день;
 * - **вычисления дат повторения.** Окно — это N подряд идущих календарных дат, а
 *   не даты серии: их раскрывает сервер (AD-14), и здесь ни `recurrence`, ни
 *   `start_date` не читаются. Рост окна (CAP-3) — тоже календарная арифметика:
 *   он сдвигает границу на неделю и ничего не знает о расписаниях.
 *
 * Деградация честная. Если рантайм не умеет `formatToParts` или форматтер не
 * отдал одну из трёх частей, `deviceToday` отвечает `null`; экран показывает
 * отказ, а не угаданную дату.
 */

/** Сколько дней в стартовом окне: сегодня и шесть следующих (CAP-2). */
export const CALENDAR_WINDOW_DAYS = 7;

/** Сколько дней добавляет один рост окна: «раньше» и «позже» — по неделе (CAP-3). */
export const CALENDAR_WINDOW_GROWTH_DAYS = 7;

/** Окно ленты: две границы календарными датами `YYYY-MM-DD` включительно. */
export interface CalendarWindow {
  readonly from: string;
  readonly to: string;
}

/** Сторона роста: предыдущие дни сверху или следующие снизу (CAP-3). */
export type CalendarWindowEdge = 'earlier' | 'later';

/**
 * Итог роста окна.
 *
 * `window` — новое окно целиком (его и читает проекция), `segment` — ровно
 * добавленные дни: только их и надо догружать. Границы участка считает этот же
 * модуль, иначе вторая арифметика появилась бы у вызывающего.
 */
export interface CalendarWindowGrowth {
  readonly window: CalendarWindow;
  readonly segment: CalendarWindow;
}

/** Три числа календарной даты — вход арифметики. */
export interface CivilDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

/** Форма календарного дня `YYYY-MM-DD`; проверка формы, а не календаря. */
const DATE_PATTERN = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

/** Дней в месяце гражданского календаря. */
function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

    return leap ? 29 : 28;
  }

  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * Разбор строки `YYYY-MM-DD` на три числа.
 *
 * `null` — не календарная дата: не та форма (`2026-1-1`, `31.12.2026`) или
 * значение вне календаря (`2026-13-01`, `2026-02-30`). Проверять это обязательно:
 * `2026-02-30` прошёл бы форму и дал бы день, которого нет, — а лента обещает
 * подряд идущие дни.
 */
export function parseCivilDate(value: string): CivilDate | null {
  const match = DATE_PATTERN.exec(value);

  if (match === null) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return null;
  }

  return { year, month, day };
}

/**
 * Строка `YYYY-MM-DD` из трёх чисел с ведущими нулями.
 *
 * Год тоже дополняется до четырёх цифр: без этого `addDays('0100-01-01', 0)` вернул
 * бы `100-01-01` и вышел бы из домена `YYYY-MM-DD`, на котором держатся и разбор, и
 * строковое сравнение диапазона.
 */
function formatCivilDate({ year, month, day }: CivilDate): string {
  const yyyy = `${year}`.padStart(4, '0');
  const mm = `${month}`.padStart(2, '0');
  const dd = `${day}`.padStart(2, '0');

  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Дней от 1970-01-01 до даты (алгоритм days-from-civil).
 *
 * Целые числа и `Math.floor` вместо `Date`: результат не зависит ни от часового
 * пояса, ни от летнего времени, ни от платформы.
 */
function daysFromCivil({ year, month, day }: CivilDate): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yearOfEra = y - era * 400;
  const monthOfYear = (month + 9) % 12;
  const dayOfYear = Math.floor((153 * monthOfYear + 2) / 5) + day - 1;
  const dayOfEra =
    yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;

  return era * 146097 + dayOfEra - 719468;
}

/** Дата по числу дней от 1970-01-01 (обратный к `daysFromCivil`). */
function civilFromDays(days: number): CivilDate {
  const shifted = days + 719468;
  const era = Math.floor(shifted / 146097);
  const dayOfEra = shifted - era * 146097;
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) /
      365,
  );
  const year = yearOfEra + era * 400;
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const monthOfYear = Math.floor((5 * dayOfYear + 2) / 153);
  const day = dayOfYear - Math.floor((153 * monthOfYear + 2) / 5) + 1;
  const month = monthOfYear < 10 ? monthOfYear + 3 : monthOfYear - 9;

  return { year: month <= 2 ? year + 1 : year, month, day };
}

/**
 * Сдвиг календарной даты на `delta` дней (может быть отрицательным) или `null`.
 *
 * `null` — исходная строка не календарная дата: сдвигать нечего, и выдумывать
 * «примерно эту» дату нельзя.
 */
export function addDays(date: string, delta: number): string | null {
  const parsed = parseCivilDate(date);

  if (parsed === null || !Number.isInteger(delta)) {
    return null;
  }

  return formatCivilDate(civilFromDays(daysFromCivil(parsed) + delta));
}

/**
 * Номер дня недели: `0` — воскресенье, `6` — суббота, или `null`.
 *
 * Индекс совпадает с порядком `COPY.calendar.weekdays`, поэтому подпись дня
 * собирается словарём, а не вычислением названия. 1970-01-01 — четверг, отсюда
 * смещение `+4`.
 */
export function weekdayIndex(date: string): number | null {
  const parsed = parseCivilDate(date);

  if (parsed === null) {
    return null;
  }

  return (((daysFromCivil(parsed) + 4) % 7) + 7) % 7;
}

/**
 * Окно из `count` подряд идущих дней, начиная с `start`.
 *
 * Пустой массив — `start` не календарная дата или `count` не положительное целое:
 * «окно ниоткуда» лучше пустого экрана отказа не описывает, и рисовать нечего.
 * Порядок — по возрастанию даты, потому что лента читается сверху вниз.
 */
export function calendarWindowDays(start: string, count: number): readonly string[] {
  const parsed = parseCivilDate(start);

  if (parsed === null || !Number.isInteger(count) || count <= 0) {
    return [];
  }

  const first = daysFromCivil(parsed);
  const days: string[] = [];

  for (let offset = 0; offset < count; offset += 1) {
    days.push(formatCivilDate(civilFromDays(first + offset)));
  }

  return days;
}

/**
 * Длина окна между двумя границами включительно, или `null`.
 *
 * Нужна, чтобы `from`/`to` превратились в число дней для `calendarWindowDays`:
 * второй формулы окна не появляется. `null` — граница не календарная дата или
 * окно перевёрнуто (`from > to`): «окно ниоткуда» рисовать нечего.
 */
export function calendarSpanDays(from: string, to: string): number | null {
  const start = parseCivilDate(from);
  const end = parseCivilDate(to);

  if (start === null || end === null) {
    return null;
  }

  const span = daysFromCivil(end) - daysFromCivil(start) + 1;

  return span > 0 ? span : null;
}

/**
 * Рост окна на неделю в выбранную сторону (CAP-3), или `null`.
 *
 * «Раньше» сдвигает `from` на семь дней назад, «позже» — `to` на семь вперёд.
 * Сдвиг идёт через `addDays`, то есть по гражданскому календарю: граница месяца,
 * года и 29 февраля считаются так же, как везде в этом модуле.
 *
 * `null` — границы окна не календарные или перевёрнуты: растить нечего, а
 * выдумывать «примерно эту» неделю нельзя.
 */
export function growCalendarWindow(
  window: CalendarWindow,
  edge: CalendarWindowEdge,
): CalendarWindowGrowth | null {
  if (calendarSpanDays(window.from, window.to) === null) {
    return null;
  }

  if (edge === 'earlier') {
    const from = addDays(window.from, -CALENDAR_WINDOW_GROWTH_DAYS);
    const last = addDays(window.from, -1);

    if (from === null || last === null) {
      return null;
    }

    return { window: { from, to: window.to }, segment: { from, to: last } };
  }

  const to = addDays(window.to, CALENDAR_WINDOW_GROWTH_DAYS);
  const first = addDays(window.to, 1);

  if (to === null || first === null) {
    return null;
  }

  return { window: { from: window.from, to }, segment: { from: first, to } };
}

/** Часть форматирования: `type` — `year`/`month`/`day`, `value` — цифры. */
export interface DeviceTodayPart {
  readonly type: string;
  readonly value: string;
}

/** Минимум `Intl.DateTimeFormat`, который нужен: `formatToParts` от timestamp. */
export interface DeviceTodayFormatter {
  formatToParts(instant: number): readonly DeviceTodayPart[];
}

/** Фабрика форматтера: подменяется тестом, чтобы ветку отказа можно было пройти. */
export type DeviceTodayFormatFactory = () => DeviceTodayFormatter;

/** Параметры «сегодня»: мгновение и фабрика форматтера — обе точки подменяемы. */
export interface DeviceTodayOptions {
  /** Мгновение в миллисекундах эпохи; по умолчанию — системные часы. */
  readonly now?: () => number;
  /** Фабрика форматтера; по умолчанию — настоящий `Intl.DateTimeFormat`. */
  readonly formatFactory?: DeviceTodayFormatFactory;
}

/**
 * Настоящая фабрика: **без** `timeZone`.
 *
 * Именно отсутствие `timeZone` и есть «календарный день устройства»: форматтер
 * берёт зону системы. Локаль `'en-US'` фиксирована — нужны цифры и три поля, а не
 * человекочитаемый формат; `year/month/day` — ровно те части, из которых
 * складывается `YYYY-MM-DD`.
 */
const defaultFormatFactory: DeviceTodayFormatFactory = () =>
  new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

/** Кэш форматтера: он не зависит от мгновения, поэтому создаётся один раз. */
let cachedFormatter: DeviceTodayFormatter | null | undefined;

/** Сбрасывает кэш: нужно тестам, которые подменяют поддержку `formatToParts`. */
export function resetDeviceTodayCacheForTests(): void {
  cachedFormatter = undefined;
}

function formatterFor(factory: DeviceTodayFormatFactory): DeviceTodayFormatter | null {
  if (factory !== defaultFormatFactory) {
    try {
      return factory();
    } catch {
      return null;
    }
  }

  if (cachedFormatter !== undefined) {
    return cachedFormatter;
  }

  try {
    cachedFormatter = factory();
  } catch {
    // Усечённый ICU/Small ICU без `formatToParts` — это «дата недоступна», а не
    // «сегодня не существует»: экран честно скажет об этом.
    cachedFormatter = null;
  }

  return cachedFormatter;
}

/** Значение части по типу; `null` — части нет. */
function partValue(parts: readonly DeviceTodayPart[], type: string): string | null {
  for (const part of parts) {
    if (part.type === type) {
      return part.value;
    }
  }

  return null;
}

/**
 * «Сегодня» по календарю устройства как `YYYY-MM-DD` или `null`.
 *
 * `null` — не ошибка экрана, а честное «дату взять неоткуда»: нет
 * `formatToParts`, форматтер бросил или не отдал одну из трёх частей. Подставить
 * зону серии или вчерашнюю дату вместо неизвестной запрещено (AD-40).
 */
export function deviceToday(options: DeviceTodayOptions = {}): string | null {
  const formatter = formatterFor(options.formatFactory ?? defaultFormatFactory);

  if (formatter === null) {
    return null;
  }

  let parts: readonly DeviceTodayPart[];

  try {
    // Числовой timestamp, а не `Date`: объект даты в пути «мгновение → день» не
    // появляется вовсе.
    parts = formatter.formatToParts((options.now ?? Date.now)());
  } catch {
    return null;
  }

  const year = partValue(parts, 'year');
  const month = partValue(parts, 'month');
  const day = partValue(parts, 'day');

  if (year === null || month === null || day === null) {
    return null;
  }

  return `${year}-${month}-${day}`;
}

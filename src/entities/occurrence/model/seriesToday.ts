/**
 * «Сегодня» в IANA-таймзоне серии (E7-S6, AC4, AC5; AD-14, AD-40).
 *
 * Единственное вычисление даты, которое эпику разрешено: какая дата сейчас в
 * той зоне, в которой сервер материализует серию. Ровно один `Intl.DateTimeFormat`
 * с опциями `timeZone`, `year: 'numeric'`, `month: '2-digit'`, `day: '2-digit'` и
 * `formatToParts` дают три части, из которых складывается `YYYY-MM-DD`;
 * `formatToParts` принимает числовой timestamp, поэтому `Date` в этом модуле не
 * создаётся вообще.
 *
 * Чего здесь нет и почему:
 * - **пересчёта в таймзону устройства.** Это ровно тот баг, ради которого AD-40
 *   существует: в поездке дата «сегодня» уехала бы на день, а даты occurrence
 *   остались серверными. Ни смещения зоны устройства, ни форматирования даты без
 *   явного `timeZone` здесь нет — это проверяется статическим стражем;
 * - **вычисления дат серии.** Функция отвечает на вопрос «какое сегодня число в
 *   зоне серии», а не «какие даты у серии»: второе приходит с сервера (AD-14).
 *
 * Деградация честная. Если рантайм не умеет `timeZone` (усечённый ICU в Hermes
 * бросает на любой зоне), функция отвечает `null`, и подсветки «сегодня» нет;
 * тот же `null` — если конкретная зона серии не разрешается. Подставить зону
 * устройства вместо неизвестной запрещено: «сегодня» по чужой зоне — выдумка.
 */

/**
 * Часть форматирования: `type` — `year`/`month`/`day`, `value` — цифры.
 *
 * Своя структурная форма, а не `Intl.DateTimeFormatPart`: тест подменяет
 * форматтер, и ему не нужно тянуть lib-типы `Intl`.
 */
export interface SeriesTodayPart {
  readonly type: string;
  readonly value: string;
}

/** Минимум `Intl.DateTimeFormat`, который нужен: `formatToParts` от timestamp. */
export interface SeriesTodayFormatter {
  formatToParts(instant: number): readonly SeriesTodayPart[];
}

/**
 * Фабрика форматтера.
 *
 * Инъектируется, потому что ветку «рантайм не умеет `timeZone`» нельзя получить
 * на Node с полным ICU: тест подставляет фабрику, которая бросает на нужной зоне
 * (или на всех), и проверяет возврат `null` без подмены глобального `Intl`.
 */
export type SeriesTodayFormatFactory = (timeZone: string) => SeriesTodayFormatter;

/** Параметры: мгновение и фабрика форматтера — обе точки подменяемы тестом. */
export interface SeriesTodayOptions {
  /** Мгновение в миллисекундах эпохи; по умолчанию — системные часы. */
  readonly now?: () => number;
  /** Фабрика форматтера; по умолчанию — настоящий `Intl.DateTimeFormat`. */
  readonly formatFactory?: SeriesTodayFormatFactory;
}

/**
 * Настоящая фабрика: одно место, где вызывается `Intl.DateTimeFormat`.
 *
 * Локаль `'en-US'` фиксирована намеренно: нужны цифры и поля `year/month/day`, а
 * не человекочитаемый формат. Опции — ровно те три, что называет AC: любые
 * другие (`hour`, `weekday`, `timeZoneName`) добавили бы части, которых модель не
 * ждёт.
 */
const defaultFormatFactory: SeriesTodayFormatFactory = (timeZone) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });

/**
 * Кэш форматтеров по зоне, а не результатов.
 *
 * «Сегодня» зависит от мгновения, поэтому кэшировать строку нельзя — она
 * устареет к полуночи. Форматтер же от мгновения не зависит и создаётся один раз
 * на зону (тот же приём, что у `noteRowFormat.ts`). `null` в кэше — «эта зона не
 * разрешается в этом рантайме»: повторять бросок на каждый кадр незачем.
 *
 * Кэш существует только для настоящего `Intl`: инъектированная фабрика — это уже
 * другая точка, и её результат не должен пережить тест.
 */
const formatters = new Map<string, SeriesTodayFormatter | null>();

/** Сбрасывает кэш: нужно тестам, которые меняют поддержку зон в рантайме. */
export function resetSeriesTodayCacheForTests(): void {
  formatters.clear();
}

/** Форматтер зоны или `null`, если рантайм не умеет `timeZone`/не знает зону. */
function formatterFor(
  timezone: string,
  factory: SeriesTodayFormatFactory,
): SeriesTodayFormatter | null {
  if (factory !== defaultFormatFactory) {
    try {
      return factory(timezone);
    } catch {
      return null;
    }
  }

  const cached = formatters.get(timezone);

  if (cached !== undefined) {
    return cached;
  }

  let formatter: SeriesTodayFormatter | null;

  try {
    formatter = factory(timezone);
  } catch {
    // Усечённый ICU бросает здесь и на `'UTC'`: это «рантайм не умеет зону», а
    // не «зона неверна», и оба случая для календаря означают одно — подсветки
    // нет. Различать их — работа формы расписания (E7-S5), а не подсветки.
    formatter = null;
  }

  formatters.set(timezone, formatter);

  return formatter;
}

/** Значение части по типу; `null` — части нет (формат её не выдал). */
function partValue(
  parts: readonly SeriesTodayPart[],
  type: 'year' | 'month' | 'day',
): string | null {
  for (const part of parts) {
    if (part.type === type) {
      return part.value;
    }
  }

  return null;
}

/**
 * Дата «сегодня» в таймзоне серии как `YYYY-MM-DD` или `null`.
 *
 * `null` — не ошибка экрана, а честное «подсветка недоступна»: рантайм без
 * `timeZone`, неизвестная зона серии, пустая зона или форматтер, который не
 * выдал одну из трёх частей. Список и даты occurrence при этом не меняются
 * (AC5): модель получает `todayAvailable: false` и рисует строки как есть.
 */
export function seriesToday(
  timezone: string,
  options: SeriesTodayOptions = {},
): string | null {
  if (timezone.length === 0) {
    return null;
  }

  const factory = options.formatFactory ?? defaultFormatFactory;
  const formatter = formatterFor(timezone, factory);

  if (formatter === null) {
    return null;
  }

  let parts: readonly SeriesTodayPart[];

  try {
    // Числовой timestamp, а не `Date`: `formatToParts` принимает и его, поэтому
    // в пути «мгновение → дата в зоне» объект `Date` не появляется вовсе.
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

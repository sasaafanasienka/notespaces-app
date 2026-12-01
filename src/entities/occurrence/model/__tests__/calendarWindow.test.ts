/**
 * Окно календаря и «сегодня» устройства (CAP-2, CAP-3; AD-14, AD-40).
 *
 * Доказывается без сети, без таймзоны серии и без подмены глобального `Intl`:
 * - сдвиг идёт по гражданскому календарю: границы месяца, года и 29 февраля
 *   считаются одинаково, а окно из семи дней их пересекает без пропусков;
 * - день недели считается из даты: 1970-01-01 — четверг, и сдвиг на неделю
 *   возвращает тот же индекс;
 * - строка не той формы и несуществующая дата (`2026-02-30`) не превращаются в
 *   «примерно эту» дату, а дают `null`;
 * - «сегодня» зависит от мгновения, а не от кеша: два разных мгновения дают две
 *   разные даты, а рантайм без `formatToParts` — честный `null`;
 * - рост окна (CAP-3) добавляет ровно неделю и возвращает границы добавленного
 *   участка: повторный рост не пересекается с прежним окном и не теряет дни.
 */

import { afterEach, describe, expect, it } from 'vitest';

import {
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
  type DeviceTodayFormatFactory,
  type DeviceTodayFormatter,
  type DeviceTodayPart,
} from '../calendarWindow';

/** Окно для тестов роста: сегодня и шесть следующих. */
const WINDOW = { from: '2026-12-01', to: '2026-12-07' };

/** Мгновение: 2026-12-01T09:00:00Z. */
const INSTANT_MS = Date.UTC(2026, 11, 1, 9, 0, 0);

function fixedFormatter(parts: readonly DeviceTodayPart[]): DeviceTodayFormatter {
  return { formatToParts: () => parts };
}

afterEach(() => {
  resetDeviceTodayCacheForTests();
});

describe('арифметика календарных строк (CAP-2)', () => {
  it('сдвигает на день внутри месяца и через его границу', () => {
    expect(addDays('2026-12-01', 1)).toBe('2026-12-02');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('2026-12-01', 0)).toBe('2026-12-01');
  });

  it('учитывает високосный год', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
  });

  it('не подменяет несуществующую дату и мусор соседней', () => {
    expect(addDays('2026-02-30', 1)).toBeNull();
    expect(addDays('2026-13-01', 1)).toBeNull();
    expect(addDays('2026-1-1', 1)).toBeNull();
    expect(addDays('01.12.2026', 1)).toBeNull();
    expect(addDays('', 1)).toBeNull();
    expect(addDays('2026-12-01', 1.5)).toBeNull();
  });

  it('разбирает только настоящую календарную дату', () => {
    expect(parseCivilDate('2026-12-01')).toEqual({ year: 2026, month: 12, day: 1 });
    expect(parseCivilDate('2028-02-29')).not.toBeNull();
    expect(parseCivilDate('2026-02-29')).toBeNull();
    expect(parseCivilDate('2026-00-10')).toBeNull();
    expect(parseCivilDate('2026-12-00')).toBeNull();
    expect(parseCivilDate('202-12-01')).toBeNull();
  });
});

describe('день недели (CAP-2)', () => {
  it('считает 1970-01-01 четвергом и сохраняет индекс при сдвиге на неделю', () => {
    // 1970-01-01 — четверг, значит 4 при «воскресенье = 0».
    expect(weekdayIndex('1970-01-01')).toBe(4);
    expect(weekdayIndex('2026-12-01')).toBe(weekdayIndex('2026-12-08'));
    expect(weekdayIndex('2026-12-01')).not.toBe(weekdayIndex('2026-12-02'));
  });

  it('мусор даёт `null`, а не «воскресенье»', () => {
    expect(weekdayIndex('2026-02-30')).toBeNull();
    expect(weekdayIndex('сегодня')).toBeNull();
  });
});

describe('окно дней (CAP-2)', () => {
  it('даёт сегодня и шесть следующих подряд', () => {
    expect(CALENDAR_WINDOW_DAYS).toBe(7);

    expect(calendarWindowDays('2026-12-01', CALENDAR_WINDOW_DAYS)).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
    ]);
  });

  it('переходит через месяц и год без пропусков и повторов', () => {
    expect(calendarWindowDays('2026-12-30', CALENDAR_WINDOW_DAYS)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
      '2027-01-05',
    ]);
  });

  it('содержит 29 февраля високосного года', () => {
    expect(calendarWindowDays('2028-02-27', CALENDAR_WINDOW_DAYS)).toContain('2028-02-29');
  });

  it('пустое окно — не дата и не положительное число дней', () => {
    expect(calendarWindowDays('2026-02-30', CALENDAR_WINDOW_DAYS)).toEqual([]);
    expect(calendarWindowDays('2026-12-01', 0)).toEqual([]);
    expect(calendarWindowDays('2026-12-01', 2.5)).toEqual([]);
  });
});

describe('рост окна (CAP-3)', () => {
  it('добавляет неделю сверху и отдаёт границы добавленного участка', () => {
    const growth = growCalendarWindow(WINDOW, 'earlier');

    expect(CALENDAR_WINDOW_GROWTH_DAYS).toBe(7);
    expect(growth).toEqual({
      window: { from: '2026-11-24', to: '2026-12-07' },
      // Участок — ровно семь добавленных дней, а не всё окно: догружать надо
      // только то, чего ещё не спрашивали.
      segment: { from: '2026-11-24', to: '2026-11-30' },
    });
  });

  it('добавляет неделю снизу и отдаёт границы добавленного участка', () => {
    expect(growCalendarWindow(WINDOW, 'later')).toEqual({
      window: { from: '2026-12-01', to: '2026-12-14' },
      segment: { from: '2026-12-08', to: '2026-12-14' },
    });
  });

  it('сохраняет порядок дат и не теряет прежние дни при повторном росте', () => {
    const first = growCalendarWindow(WINDOW, 'earlier');
    const second = first === null ? null : growCalendarWindow(first.window, 'earlier');

    expect(second).not.toBeNull();

    const span = calendarSpanDays(second?.window.from ?? '', second?.window.to ?? '');
    const days = calendarWindowDays(second?.window.from ?? '', span ?? 0);

    // 7 стартовых + 7 + 7: подряд, без повторов и без перестановки.
    expect(days).toHaveLength(21);
    expect(new Set(days).size).toBe(21);
    expect(days[0]).toBe('2026-11-17');
    expect(days[20]).toBe('2026-12-07');
    expect(days).toEqual([...days].sort());
  });

  it('не пересекает участок с уже показанным окном', () => {
    const earlier = growCalendarWindow(WINDOW, 'earlier');
    const later = growCalendarWindow(WINDOW, 'later');

    // Последний день участка «раньше» и первый день участка «позже» — это
    // прежние границы окна, а не повторение уже показанных дней.
    expect(earlier?.segment.to).toBe(addDays(WINDOW.from, -1));
    expect(later?.segment.from).toBe(addDays(WINDOW.to, 1));
    expect(calendarSpanDays(earlier?.segment.from ?? '', earlier?.segment.to ?? '')).toBe(7);
    expect(calendarSpanDays(later?.segment.from ?? '', later?.segment.to ?? '')).toBe(7);
  });

  it('переходит через месяц и год без пропусков и повторов', () => {
    const growth = growCalendarWindow({ from: '2026-12-28', to: '2027-01-03' }, 'earlier');

    expect(growth?.window).toEqual({ from: '2026-12-21', to: '2027-01-03' });
    expect(growth?.segment).toEqual({ from: '2026-12-21', to: '2026-12-27' });
  });

  it('содержит 29 февраля, когда участок переходит через него', () => {
    const growth = growCalendarWindow({ from: '2028-03-01', to: '2028-03-07' }, 'earlier');
    const span = calendarSpanDays(growth?.segment.from ?? '', growth?.segment.to ?? '');

    expect(calendarWindowDays(growth?.segment.from ?? '', span ?? 0)).toContain('2028-02-29');
  });

  it('мусор и перевёрнутое окно не растут', () => {
    expect(growCalendarWindow({ from: '2026-02-30', to: '2026-12-07' }, 'later')).toBeNull();
    expect(growCalendarWindow({ from: '2026-12-07', to: '2026-12-01' }, 'earlier')).toBeNull();
    expect(growCalendarWindow({ from: '', to: '2026-12-07' }, 'later')).toBeNull();
  });
});

describe('длина окна между границами (CAP-3)', () => {
  it('считает дни включительно', () => {
    expect(calendarSpanDays('2026-12-01', '2026-12-07')).toBe(7);
    expect(calendarSpanDays('2026-12-01', '2026-12-01')).toBe(1);
    expect(calendarSpanDays('2026-12-01', '2026-12-14')).toBe(14);
    expect(calendarSpanDays('2026-02-28', '2026-03-01')).toBe(2);
  });

  it('даёт `null` на мусоре и перевёрнутом окне', () => {
    expect(calendarSpanDays('2026-12-07', '2026-12-01')).toBeNull();
    expect(calendarSpanDays('2026-02-30', '2026-03-01')).toBeNull();
    expect(calendarSpanDays('2026-12-01', 'сегодня')).toBeNull();
  });
});

describe('«сегодня» устройства (CAP-2; AD-40)', () => {
  it('складывается из частей форматтера, а не из объекта даты', () => {
    const factory: DeviceTodayFormatFactory = () =>
      fixedFormatter([
        { type: 'month', value: '12' },
        { type: 'literal', value: '/' },
        { type: 'day', value: '01' },
        { type: 'literal', value: '/' },
        { type: 'year', value: '2026' },
      ]);

    expect(deviceToday({ formatFactory: factory })).toBe('2026-12-01');
  });

  it('зависит от мгновения и остаётся календарным днём устройства', () => {
    // Точная дата здесь не утверждается: зона устройства в тесте — та же, что у
    // машины, и «полдень UTC» в UTC+14 уже следующий день. Проверяется форма и то,
    // что сутки спустя день ровно на один больше, — иначе тест падал бы по дороге
    // между зонами, ничего не доказывая.
    const today = deviceToday({ now: () => INSTANT_MS });

    expect(today).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
    expect(deviceToday({ now: () => INSTANT_MS + 86_400_000 })).toBe(
      addDays(today ?? '', 1),
    );
  });

  it('рантайм без `formatToParts` и форматтер без части — `null`', () => {
    const throwing: DeviceTodayFormatFactory = () => {
      throw new RangeError('formatToParts is not supported');
    };

    expect(deviceToday({ formatFactory: throwing })).toBeNull();
    expect(
      deviceToday({
        formatFactory: () => fixedFormatter([{ type: 'year', value: '2026' }]),
      }),
    ).toBeNull();
  });
});

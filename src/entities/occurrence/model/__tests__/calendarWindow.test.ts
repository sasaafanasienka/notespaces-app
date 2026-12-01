/**
 * Окно календаря и «сегодня» устройства (CAP-2; AD-14, AD-40).
 *
 * Доказывается без сети, без таймзоны серии и без подмены глобального `Intl`:
 * - сдвиг идёт по гражданскому календарю: границы месяца, года и 29 февраля
 *   считаются одинаково, а окно из семи дней их пересекает без пропусков;
 * - день недели считается из даты: 1970-01-01 — четверг, и сдвиг на неделю
 *   возвращает тот же индекс;
 * - строка не той формы и несуществующая дата (`2026-02-30`) не превращаются в
 *   «примерно эту» дату, а дают `null`;
 * - «сегодня» зависит от мгновения, а не от кеша: два разных мгновения дают две
 *   разные даты, а рантайм без `formatToParts` — честный `null`.
 */

import { afterEach, describe, expect, it } from 'vitest';

import {
  addDays,
  CALENDAR_WINDOW_DAYS,
  calendarWindowDays,
  deviceToday,
  parseCivilDate,
  resetDeviceTodayCacheForTests,
  weekdayIndex,
  type DeviceTodayFormatFactory,
  type DeviceTodayFormatter,
  type DeviceTodayPart,
} from '../calendarWindow';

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

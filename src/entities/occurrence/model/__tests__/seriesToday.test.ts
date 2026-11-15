/**
 * «Сегодня» в таймзоне серии (E7-S6, AC4, AC5; AD-14, AD-40).
 *
 * Доказывается без сети и без подмены глобального `Intl`:
 * - два разных IANA-пояса при **одном** мгновении дают разные даты, и это не
 *   ошибка: зона серии у них разная;
 * - результат не кешируется между вызовами (зависит от мгновения), а форматтер
 *   создаётся один раз на зону;
 * - рантайм, который бросает и на `'UTC'`, и зона, которую он не знает, дают
 *   `null` — честную деградацию без пересчёта в таймзону устройства.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  resetSeriesTodayCacheForTests,
  seriesToday,
  type SeriesTodayFormatFactory,
  type SeriesTodayFormatter,
  type SeriesTodayPart,
} from '../seriesToday';

/** Мгновение: 22:30 UTC 15 ноября 2026 года. */
const INSTANT_MS = Date.UTC(2026, 10, 15, 22, 30, 0);

/** Части настоящего форматтера для `UTC` и `Pacific/Kiritimati`. */
function realParts(instant: number, timeZone: string): readonly SeriesTodayPart[] {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
}

function throwingFactory(): SeriesTodayFormatFactory {
  return () => {
    throw new RangeError('Invalid time zone specified');
  };
}

/** Форматтер, который отдаёт заранее объявленные части. */
function fixedFormatter(parts: readonly SeriesTodayPart[]): SeriesTodayFormatter {
  return { formatToParts: () => parts };
}

afterEach(() => {
  resetSeriesTodayCacheForTests();
});

describe('seriesToday: зона серии (AC4)', () => {
  it('одно мгновение — разные «сегодня» в Europe/Warsaw и Pacific/Kiritimati', () => {
    const warsaw = seriesToday('Europe/Warsaw', { now: () => INSTANT_MS });
    const kiritimati = seriesToday('Pacific/Kiritimati', { now: () => INSTANT_MS });

    expect(warsaw).toBe('2026-11-15');
    expect(kiritimati).toBe('2026-11-16');
    expect(warsaw).not.toBe(kiritimati);
  });

  it('использует ровно один Intl.DateTimeFormat на зону и formatToParts', () => {
    const parts = vi.fn((instant: number) => realParts(instant, 'Europe/Warsaw'));
    const factory: SeriesTodayFormatFactory = () => ({ formatToParts: parts });

    expect(seriesToday('Europe/Warsaw', { now: () => INSTANT_MS, formatFactory: factory })).toBe(
      '2026-11-15',
    );
    expect(parts).toHaveBeenCalledTimes(1);
    expect(parts).toHaveBeenCalledWith(INSTANT_MS);
  });

  it('не кеширует результат: новое мгновение — новая дата', () => {
    expect(seriesToday('UTC', { now: () => INSTANT_MS })).toBe('2026-11-15');
    expect(seriesToday('UTC', { now: () => INSTANT_MS + 2 * 60 * 60 * 1000 })).toBe(
      '2026-11-16',
    );
  });

  it('складывает YYYY-MM-DD из частей, а не из локали', () => {
    const factory: SeriesTodayFormatFactory = () =>
      fixedFormatter([
        { type: 'month', value: '02' },
        { type: 'literal', value: '/' },
        { type: 'day', value: '03' },
        { type: 'literal', value: '/' },
        { type: 'year', value: '2027' },
      ]);

    expect(seriesToday('UTC', { now: () => INSTANT_MS, formatFactory: factory })).toBe(
      '2027-02-03',
    );
  });
});

describe('seriesToday: честная деградация (AC5)', () => {
  it('рантайм без timeZone (бросает и на UTC) отвечает null', () => {
    expect(
      seriesToday('Pacific/Kiritimati', {
        now: () => INSTANT_MS,
        formatFactory: throwingFactory(),
      }),
    ).toBeNull();
  });

  it('зона серии не разрешается, хотя UTC разрешается — тоже null', () => {
    const factory: SeriesTodayFormatFactory = (timeZone) => {
      if (timeZone !== 'UTC') {
        throw new RangeError('Invalid time zone specified');
      }

      return {
        formatToParts: (instant) => realParts(instant, timeZone),
      };
    };

    expect(seriesToday('Pacific/Kiritimati', { now: () => INSTANT_MS, formatFactory: factory })).toBeNull();
    expect(seriesToday('UTC', { now: () => INSTANT_MS, formatFactory: factory })).toBe(
      '2026-11-15',
    );
  });

  it('пустая зона не даёт даты', () => {
    expect(seriesToday('', { now: () => INSTANT_MS })).toBeNull();
  });

  it('неполные части — null, а не подставленный день', () => {
    const factory: SeriesTodayFormatFactory = () =>
      fixedFormatter([
        { type: 'year', value: '2026' },
        { type: 'month', value: '11' },
      ]);

    expect(seriesToday('UTC', { now: () => INSTANT_MS, formatFactory: factory })).toBeNull();
  });

  it('падение formatToParts на невалидном мгновении — null', () => {
    const factory: SeriesTodayFormatFactory = () => ({
      formatToParts: () => {
        throw new RangeError('Invalid time value');
      },
    });

    expect(seriesToday('UTC', { now: () => Number.NaN, formatFactory: factory })).toBeNull();
  });
});

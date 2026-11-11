import { describe, expect, it } from 'vitest';

import {
  createUlidGenerator,
  ULID_LENGTH,
  type RandomBytesSource,
} from '../ulid';

/**
 * ULID: формат, монотонность, уникальность (AC-задачи E2-S2).
 *
 * Тест не проверяет «случайность» (она недоказуема), а проверяет три свойства,
 * от которых зависит `requestId`: строка нужной длины и алфавита, строго
 * возрастающий порядок внутри одной миллисекунды и отсутствие повторов при
 * массовой генерации. Источник случайности подставлен, часы — тоже, поэтому
 * тест не зависит ни от CSPRNG, ни от системного времени.
 */

const CROCKFORD = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Детерминированный источник: заполняет буфер заданным байтом. */
function constantBytes(value: number): RandomBytesSource {
  return (target) => {
    target.fill(value);
  };
}

describe('ulid', () => {
  it('produces 26 Crockford characters', () => {
    const generate = createUlidGenerator({
      now: () => 1_700_000_000_000,
      randomBytes: constantBytes(0),
    });

    expect(generate()).toMatch(CROCKFORD);
    expect(generate()).toHaveLength(ULID_LENGTH);
  });

  it('encodes the timestamp independently of the random part', () => {
    const generate = createUlidGenerator({
      now: () => 1_700_000_000_000,
      randomBytes: constantBytes(0),
    });
    const value = generate();

    // Независимое кодирование 10 символов времени: 48-битное значение по 5 бит.
    let remaining = 1_700_000_000_000;
    let expected = '';
    for (let index = 0; index < 10; index += 1) {
      expected = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[remaining % 32] + expected;
      remaining = Math.floor(remaining / 32);
    }

    expect(value.slice(0, 10)).toBe(expected);
    expect(value.slice(10)).toBe('0'.repeat(16));
  });

  it('uses the injected random source and fills exactly ten bytes', () => {
    const sizes: number[] = [];
    const generate = createUlidGenerator({
      now: () => 42,
      randomBytes: (target) => {
        sizes.push(target.length);
        target.fill(0);
      },
    });

    generate();

    expect(sizes).toEqual([10]);
  });

  it('is monotonic within the same millisecond', () => {
    const generate = createUlidGenerator({
      now: () => 1_700_000_000_123,
      randomBytes: constantBytes(0),
    });

    const values = Array.from({ length: 500 }, () => generate());

    for (let index = 1; index < values.length; index += 1) {
      expect(
        (values[index] as string) > (values[index - 1] as string),
        `ULID #${index} must sort after #${index - 1}`,
      ).toBe(true);
    }

    // Метка времени не «переехала» вперёд: окно requestId не должно расширяться.
    expect(new Set(values.map((value) => value.slice(0, 10))).size).toBe(1);
  });

  it('generates 10 000 unique ULIDs inside one millisecond', () => {
    const generate = createUlidGenerator({
      now: () => 1_700_000_000_500,
      randomBytes: constantBytes(0),
    });

    const values = new Set(Array.from({ length: 10_000 }, () => generate()));

    expect(values.size).toBe(10_000);
  });

  it('moves to the next millisecond when 80 random bits are exhausted', () => {
    const generate = createUlidGenerator({
      now: () => 1_700_000_000_000,
      randomBytes: constantBytes(0xff),
    });

    const first = generate();
    const second = generate();

    expect(second > first).toBe(true);
    expect(second.slice(0, 10) > first.slice(0, 10)).toBe(true);
  });

  it('uses the random part: different randomness gives different values', () => {
    const first = createUlidGenerator({
      now: () => 7,
      randomBytes: constantBytes(1),
    })();
    const second = createUlidGenerator({
      now: () => 7,
      randomBytes: constantBytes(2),
    })();

    expect(first).not.toBe(second);
    expect(first.slice(0, 10)).toBe(second.slice(0, 10));
  });

  it('rejects a negative or non-finite clock', () => {
    const negative = createUlidGenerator({
      now: () => -1,
      randomBytes: constantBytes(0),
    });

    expect(() => negative()).toThrow(RangeError);

    const infinite = createUlidGenerator({
      now: () => Number.POSITIVE_INFINITY,
      randomBytes: constantBytes(0),
    });

    expect(() => infinite()).toThrow(RangeError);
  });

  it('works without an injected source (runtime default)', () => {
    // В Node `crypto.getRandomValues` есть; проверяется, что путь по умолчанию
    // не падает и даёт валидный ULID.
    const generate = createUlidGenerator({ now: () => 1_700_000_001_000 });

    expect(generate()).toMatch(CROCKFORD);
  });
});

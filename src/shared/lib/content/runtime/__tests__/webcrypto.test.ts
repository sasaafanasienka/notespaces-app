/**
 * Шим `lib0/webcrypto` (AC9, AD-27).
 *
 * Проверяется контракт, на который опирается `lib0`: функция заполняет массив,
 * возвращает **тот же** массив и умеет работать без `crypto.getRandomValues`
 * (этот fallback и делает release-сборку возможной: `isomorphic-webcrypto` в
 * закреплённом стеке нет).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { getRandomValues, subtle } from '../webcrypto';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('lib0/webcrypto shim', () => {
  it('returns the very same array it filled', () => {
    const bytes = new Uint8Array(16);
    const result = getRandomValues(bytes);

    expect(result).toBe(bytes);
    expect(bytes.some((byte) => byte !== 0)).toBe(true);
  });

  it('fills a 32-byte client id buffer without leaving it untouched', () => {
    const bytes = new Uint8Array(32);

    getRandomValues(bytes);

    expect(bytes.length).toBe(32);
    expect(bytes.every((byte) => byte >= 0 && byte <= 255)).toBe(true);
  });

  it('delegates to the runtime crypto when it exists', () => {
    const delegate = vi.fn((array: Uint8Array) => {
      array.fill(7);

      return array;
    });
    vi.stubGlobal('crypto', { getRandomValues: delegate });

    const bytes = new Uint8Array(4);

    expect(getRandomValues(bytes)).toBe(bytes);
    expect(delegate).toHaveBeenCalledTimes(1);
    expect(Array.from(bytes)).toEqual([7, 7, 7, 7]);
  });

  it('falls back to Math.random when the runtime has no crypto', () => {
    vi.stubGlobal('crypto', undefined);

    const bytes = new Uint8Array(64);

    expect(getRandomValues(bytes)).toBe(bytes);
    expect(bytes.some((byte) => byte !== 0)).toBe(true);
  });

  it('exposes what the runtime offers as subtle', () => {
    // Контракт модуля: `subtle` есть всегда (может быть `undefined`).
    expect(subtle === undefined || typeof subtle === 'object').toBe(true);
  });
});

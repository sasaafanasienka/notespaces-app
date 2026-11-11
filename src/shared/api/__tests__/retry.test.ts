import { describe, expect, it } from 'vitest';

import { fullJitterDelayMs, isRetryableStatus, nextDelayMs, shouldRetry } from '../retry';

/**
 * Политика повторов (AC5, AD-38).
 *
 * Все задержки считаются на подставленном генераторе случайности, поэтому
 * числа детерминированы: `random = () => 0.5` даёт ровно половину потолка.
 */

describe('retry policy', () => {
  it('retries only GET, never POST (AC5)', () => {
    expect(shouldRetry('GET', { retryable: true })).toBe(true);
    expect(shouldRetry('POST', { retryable: true })).toBe(false);
    expect(shouldRetry('POST', { retryable: false })).toBe(false);
    expect(shouldRetry('GET', { retryable: false })).toBe(false);
  });

  it('treats 429 and 503 as retryable and everything else as terminal', () => {
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(503)).toBe(true);

    for (const status of [400, 401, 403, 404, 409, 422, 500, 502]) {
      expect(isRetryableStatus(status)).toBe(false);
    }
  });

  it('applies exponential backoff with full jitter (AC5)', () => {
    const base = 100;
    const random = (): number => 0.5;

    expect(fullJitterDelayMs(1, base, random)).toBe(50);
    expect(fullJitterDelayMs(2, base, random)).toBe(100);
    expect(fullJitterDelayMs(3, base, random)).toBe(200);
  });

  it('lets jitter reach zero, which is the point of full jitter (AD-23)', () => {
    expect(fullJitterDelayMs(3, 100, () => 0)).toBe(0);
    expect(fullJitterDelayMs(3, 100, () => 0.999)).toBe(399);
  });

  it('honours Retry-After instead of the computed delay (AC5)', () => {
    expect(
      nextDelayMs({ attempt: 1, baseDelayMs: 100, random: () => 0.5, retryAfterMs: 2000 }),
    ).toBe(2000);

    expect(nextDelayMs({ attempt: 1, baseDelayMs: 100, random: () => 0.5 })).toBe(50);
  });

  it('never returns a negative delay for a malformed Retry-After', () => {
    expect(
      nextDelayMs({ attempt: 1, baseDelayMs: 100, random: () => 0.5, retryAfterMs: -5 }),
    ).toBe(0);
  });
});

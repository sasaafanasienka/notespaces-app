import { describe, expect, it } from 'vitest';

import { REALTIME_BACKOFF_INITIAL_MS, REALTIME_BACKOFF_MAX_MS } from '../../../config/realtime';
import { backoffCeilingMs, fullJitterDelayMs } from '../backoff';

/**
 * Backoff-таблица AC7: `fullJitter(n) = random() * min(30000, 250 * 2^(n-1))`.
 *
 * Тест не «проверяет формулу формулой»: он фиксирует конкретные границы окна
 * для n = 1..20 и обе крайние точки (`random() = 0` и `random() = 1`), а также
 * потолок 30 000 мс. Любое изменение базы, потолка или отсутствие `min` до
 * умножения видно как расхождение в таблице.
 */

const CEILINGS = [
  250, 500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000, 30000, 30000, 30000,
  30000, 30000, 30000, 30000, 30000, 30000,
];

describe('realtime backoff (AC7)', () => {
  it('uses the contract initial delay and ceiling', () => {
    expect(REALTIME_BACKOFF_INITIAL_MS).toBe(250);
    expect(REALTIME_BACKOFF_MAX_MS).toBe(30000);
  });

  it('produces the declared ceilings for attempts 1..20', () => {
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      expect(backoffCeilingMs(attempt)).toBe(CEILINGS[attempt - 1]);
    }
  });

  it('returns 0 for every attempt when random is 0', () => {
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      expect(fullJitterDelayMs(attempt, () => 0)).toBe(0);
    }
  });

  it('returns the ceiling for every attempt when random is 1', () => {
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      expect(fullJitterDelayMs(attempt, () => 1)).toBe(CEILINGS[attempt - 1]);
    }
  });

  it('never exceeds the ceiling and never goes negative', () => {
    const samples = [0, 0.0001, 0.25, 0.5, 0.75, 0.999999];

    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const ceiling = CEILINGS[attempt - 1];
      expect(ceiling).toBeDefined();

      for (const sample of samples) {
        const delay = fullJitterDelayMs(attempt, () => sample);
        expect(delay).toBeGreaterThanOrEqual(0);
        expect(delay).toBeLessThanOrEqual(ceiling ?? 0);
        expect(delay).toBeLessThanOrEqual(REALTIME_BACKOFF_MAX_MS);
        expect(Number.isInteger(delay)).toBe(true);
        expect(delay).toBe(Math.floor(sample * (ceiling ?? 0)));
      }
    }
  });

  it('clamps a misbehaving random source instead of producing NaN or 30001', () => {
    expect(fullJitterDelayMs(1, () => Number.NaN)).toBe(0);
    expect(fullJitterDelayMs(1, () => -1)).toBe(0);
    expect(fullJitterDelayMs(1, () => 2)).toBe(250);
    expect(fullJitterDelayMs(8, () => 2)).toBe(30000);
  });

  it('treats attempts below 1 and non-finite attempts as the first attempt', () => {
    expect(fullJitterDelayMs(0, () => 1)).toBe(250);
    expect(fullJitterDelayMs(-3, () => 1)).toBe(250);
    expect(fullJitterDelayMs(Number.NaN, () => 1)).toBe(250);
    expect(backoffCeilingMs(1.7)).toBe(250);
  });
});

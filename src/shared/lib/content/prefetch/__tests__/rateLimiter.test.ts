/**
 * Token bucket: параллельность частоты и интервал между стартами (E2-S5, AC2).
 *
 * Тест проверяет два свойства, которые требует AC2 и AD-54:
 * - не больше `CONTENT_MAX_REQUESTS_PER_SECOND` (10) стартов в секунду;
 * - не меньше 100 мс между соседними стартами.
 *
 * Часы и пауза инъектируются: `sleep` двигает модельное время, реальных таймеров
 * в тестах нет (AC10, инвариант 3 эпика). Поэтому «10 запросов в секунду»
 * проверяется на любом количестве запросов без ожидания.
 */

import { describe, expect, it } from 'vitest';

import { CONTENT_MAX_REQUESTS_PER_SECOND } from '@/shared/config';

import { createRateLimiter, type RateLimiter } from '../rateLimiter';

/**
 * Модельные часы: `sleep` двигает время, `now` его читает.
 *
 * Так лимитер «ждёт» ровно столько, сколько должен, но тест не спит: время —
 * обычное число. Это единственный способ проверить сто запросов за десять секунд
 * без десяти секунд ожидания.
 */
interface ModelClock {
  readonly limiter: RateLimiter;
  readonly sleepCalls: number[];
  time(): number;
  /** Двигает модельное время без запросов: имитация простоя. */
  advance(ms: number): void;
}

function createClock(ratePerSecond?: number): ModelClock {
  let now = 0;
  const sleepCalls: number[] = [];

  const limiter = createRateLimiter({
    now: () => now,
    ratePerSecond,
    sleep: async (ms: number) => {
      // Модельное время не может стоять на месте: иначе цикл ожидания в лимитере
      // не завершится — это и есть защита от «вечного» ожидания в тесте.
      expect(ms).toBeGreaterThan(0);
      sleepCalls.push(ms);
      now += ms;
    },
  });

  return {
    limiter,
    sleepCalls,
    time: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

/** Стартует `count` запросов подряд и возвращает моменты стартов. */
async function take(limiter: RateLimiter, count: number): Promise<readonly number[]> {
  for (let index = 0; index < count; index += 1) {
    await limiter.acquire();
  }

  return limiter.starts;
}

describe('rate limiter: spacing (AC2)', () => {
  it('keeps at least 100 ms between starts at 10 requests per second', async () => {
    const clock = createClock();
    const starts = await take(clock.limiter, 10);

    expect(CONTENT_MAX_REQUESTS_PER_SECOND).toBe(10);
    expect(starts).toHaveLength(10);

    for (let index = 1; index < starts.length; index += 1) {
      const previous = starts[index - 1] ?? 0;
      const current = starts[index] ?? 0;

      expect(current - previous).toBeGreaterThanOrEqual(1000 / CONTENT_MAX_REQUESTS_PER_SECOND);
    }
  });

  it('never exceeds 10 starts in any one-second slide', async () => {
    const clock = createClock();
    const starts = await take(clock.limiter, 40);

    for (const start of starts) {
      const inWindow = starts.filter(
        (instant) => instant >= start && instant < start + 1000,
      ).length;

      expect(inWindow).toBeLessThanOrEqual(CONTENT_MAX_REQUESTS_PER_SECOND);
    }
  });

  it('allows at most 100 starts in ten seconds of model time', async () => {
    const clock = createClock();
    const starts = await take(clock.limiter, 120);

    const inTenSeconds = starts.filter((instant) => instant < 10_000).length;

    expect(inTenSeconds).toBeLessThanOrEqual(
      CONTENT_MAX_REQUESTS_PER_SECOND * 10,
    );
    // Старты не «растянуты» искусственно: за десять секунд лимит выбран.
    expect(inTenSeconds).toBe(CONTENT_MAX_REQUESTS_PER_SECOND * 10);
  });

  it('starts the first burst immediately', async () => {
    const clock = createClock();

    await clock.limiter.acquire();

    expect(clock.limiter.starts[0]).toBe(0);
    expect(clock.sleepCalls).toEqual([]);
  });
});

describe('rate limiter: refill and reset (AC2)', () => {
  it('does not wait when the bucket has refilled', async () => {
    const clock = createClock();
    await take(clock.limiter, 5);

    // Простой в пять секунд наполняет ведро: следующий запрос не ждёт.
    clock.advance(5_000);
    const waitedBefore = clock.sleepCalls.length;

    await clock.limiter.acquire();

    expect(clock.sleepCalls.length).toBe(waitedBefore);
    expect(clock.limiter.starts).toHaveLength(6);
  });

  it('reports the wait until the next slot', async () => {
    const clock = createClock();
    expect(clock.limiter.msUntilAvailable()).toBe(0);

    await clock.limiter.acquire();

    // Сразу после старта следующий слот — через 100 мс.
    expect(clock.limiter.msUntilAvailable()).toBe(100);
  });

  it('forgets history on reset', async () => {
    const clock = createClock();
    await take(clock.limiter, 3);

    clock.limiter.reset();

    expect(clock.limiter.starts).toEqual([]);
    expect(clock.limiter.msUntilAvailable()).toBe(0);
  });

  it('stops waiting when the signal is already aborted', async () => {
    const clock = createClock();
    const controller = new AbortController();
    controller.abort();

    const granted = await clock.limiter.acquire(controller.signal);

    expect(granted).toBe(false);
    expect(clock.limiter.starts).toEqual([]);
  });

  it('reports a wait, not a grant, when aborted during the wait', async () => {
    let now = 0;
    const controller = new AbortController();
    const limiter = createRateLimiter({
      now: () => now,
      sleep: async (ms: number) => {
        now += ms;
        // Отмена приходит «во время» ожидания слота.
        controller.abort();
      },
    });

    expect(await limiter.acquire()).toBe(true);
    expect(await limiter.acquire(controller.signal)).toBe(false);
    expect(limiter.starts).toHaveLength(1);
  });
});

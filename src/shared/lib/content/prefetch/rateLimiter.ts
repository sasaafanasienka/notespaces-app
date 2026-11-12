/**
 * Token bucket для запросов контента (E2-S5, AC2; AD-54).
 *
 * Зачем. Сервер держит per-user лимит 30 burst / 10 rps и отвечает `429` при
 * выходе за него; клиент обязан укладываться в refill, а не узнавать о лимите из
 * ошибок. Плюс AD-54 требует не больше 10 запросов в секунду и ≥100 мс между
 * стартами — это два свойства одного ведра, поэтому они живут в одном модуле.
 *
 * Почему часы инъектируются. Тест частоты обязан быть детерминированным: реальные
 * таймеры в тестах запрещены (AC10, инвариант 3 эпика), а «10 запросов в
 * секунду» проверяется на модельном времени. Часы приходят функцией `now`,
 * пауза — функцией `sleep`; в приложении это `Date.now` и `setTimeout`.
 *
 * Почему `acquire` возвращает `boolean`, а не бросает. Отмена — это не ошибка
 * лимитера: он не начал запрос, и вызывающему (очереди) нужно просто прекратить
 * планирование. Исключение здесь означало бы, что каждая отмена проходит через
 * обработчик ошибок загрузки, где её пришлось бы отличать от настоящего отказа.
 */

import { CONTENT_MAX_REQUESTS_PER_SECOND } from '../../../config';

/** Реальная пауза; в тестах подменяется функцией, двигающей модельные часы. */
export type RateLimiterSleep = (ms: number) => Promise<void>;

function defaultSleep(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Зависимости лимитера: всё, что нужно подменить в тесте. */
export interface RateLimiterOptions {
  /** Часы, мс. Обязательны: без них лимитер не детерминирован. */
  readonly now: () => number;
  /** Запросов в секунду; по умолчанию `CONTENT_MAX_REQUESTS_PER_SECOND` (10). */
  readonly ratePerSecond?: number;
  /** Размер burst-окна; по умолчанию равен `ratePerSecond` (AD-54: 30 на сервере). */
  readonly burst?: number;
  /** Пауза между попытками; по умолчанию — реальный `setTimeout`. */
  readonly sleep?: RateLimiterSleep;
}

/** Лимитер: ждёт слот и помнит, когда стартовали запросы (диагностика). */
export interface RateLimiter {
  /**
   * Ждёт свободный слот и занимает его.
   *
   * `true` — слот занят, запрос можно начинать; `false` — отменили, пока ждали.
   * Второй вызов не начинается раньше чем через `1000 / ratePerSecond` мс после
   * предыдущего старта (AC2: ≥100 мс между стартами).
   */
  acquire(signal?: AbortSignal): Promise<boolean>;
  /** Сколько мс до ближайшего разрешённого старта; `0` — можно сейчас. */
  msUntilAvailable(): number;
  /** Моменты стартов на модельных часах: из них считается фактическая частота. */
  readonly starts: readonly number[];
  /** Забывает историю стартов и наполняет ведро заново (новая область/сессия). */
  reset(): void;
}

/**
 * Создаёт ведро с инъектируемыми часами (AC2).
 *
 * Ведро стартует полным (`burst` токенов): первая пачка запросов не ждёт, но
 * каждый следующий старт всё равно отстоит на `minIntervalMs` — поэтому «10
 * запросов в секунду» выполняется и на первом залпе, а не только в среднем.
 */
export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const ratePerSecond = options.ratePerSecond ?? CONTENT_MAX_REQUESTS_PER_SECOND;
  const burst = options.burst ?? ratePerSecond;
  const sleep = options.sleep ?? defaultSleep;
  const minIntervalMs = 1000 / ratePerSecond;

  let tokens = burst;
  let lastRefillAt: number | null = null;
  let lastStartAt: number | null = null;
  const starts: number[] = [];

  function refill(): void {
    const timestamp = options.now();

    if (lastRefillAt === null) {
      lastRefillAt = timestamp;

      return;
    }

    const elapsed = Math.max(0, timestamp - lastRefillAt);
    tokens = Math.min(burst, tokens + (elapsed / 1000) * ratePerSecond);
    lastRefillAt = timestamp;
  }

  function msUntilAvailable(): number {
    refill();

    let wait = 0;

    if (tokens < 1) {
      wait = Math.ceil(((1 - tokens) * 1000) / ratePerSecond);
    }

    if (lastStartAt !== null) {
      // Второе свойство AC2 — интервал между стартами. Оно нужно даже при полном
      // ведре: иначе десять запросов ушли бы одной пачкой в одну миллисекунду.
      wait = Math.max(wait, Math.ceil(lastStartAt + minIntervalMs - options.now()));
    }

    return Math.max(0, wait);
  }

  return {
    async acquire(signal?: AbortSignal): Promise<boolean> {
      for (;;) {
        if (signal?.aborted === true) {
          return false;
        }

        const wait = msUntilAvailable();

        if (wait <= 0) {
          refill();
          tokens = Math.max(0, tokens - 1);
          lastStartAt = options.now();
          starts.push(lastStartAt);

          return true;
        }

        await sleep(wait);
      }
    },

    msUntilAvailable,

    get starts(): readonly number[] {
      return starts;
    },

    reset(): void {
      tokens = burst;
      lastRefillAt = null;
      lastStartAt = null;
      starts.length = 0;
    },
  };
}

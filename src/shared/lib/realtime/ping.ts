/**
 * `PING`/`PONG` и таймаут молчания (E3-S3, AC4).
 *
 * Контракт даёт только формат кадра (frameType 3 + непрозрачные байты, сервер
 * обязан вернуть их как есть) и не задаёт интервал — это клиентское решение.
 * Здесь два числа из `shared/config/realtime.ts`: `PING` каждые 25 с, ожидание
 * `PONG` 10 с. Пока предыдущий `PING` не подтверждён, новый не уходит: иначе на
 * плохой сети движок завалил бы сервер кадрами и не смог отличить «медленно» от
 * «умерло».
 *
 * Контроллер работает только по инъектированному планировщику: реальных
 * таймеров в тестах нет (инвариант 5 эпика), а движку нужен ровно один источник
 * таймеров на всё — backoff, ping и таймаут. Поэтому интерфейс `RealtimeTimers`
 * объявлен здесь (это единственный модуль, который планирует повторяющуюся
 * работу) и используется движком же.
 *
 * `activeTimers` нужен тестам-стражам: после закрытия сокета/ухода в background
 * не должно оставаться ни одного запланированного вызова.
 */

import {
  REALTIME_PING_INTERVAL_MS,
  REALTIME_PING_PAYLOAD_BYTES,
  REALTIME_PING_TIMEOUT_MS,
} from '../../config/realtime';
import { encodePing } from '../../../protocol/ping';

/**
 * Планировщик движка.
 *
 * `unknown` в типе идентификатора — чтобы инъекция не зависела от того, что
 * вернёт `setTimeout` в конкретном рантайме (в RN это число, в Node — объект, в
 * тесте — что угодно). Реализация по умолчанию приводит тип сама.
 */
export interface RealtimeTimers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Планировщик по умолчанию — глобальный `setTimeout`. */
export const DEFAULT_REALTIME_TIMERS: RealtimeTimers = {
  setTimeout(handler, ms) {
    return setTimeout(handler, ms);
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export interface PingControllerOptions {
  readonly timers: RealtimeTimers;
  /** Инъектированный `random` для payload; значения `[0, 1)`. */
  readonly random: () => number;
  /** Отправка готового кадра; `false` — сокет не `OPEN`, кадр не ушёл. */
  readonly send: (frame: Uint8Array) => boolean;
  /** `PONG` не пришёл за таймаут: движок закрывает сокет как `ping-timeout`. */
  readonly onTimeout: () => void;
  /**
   * Вызывается на каждом тике расписания **до** отправки `PING`.
   *
   * Нужен движку для продления присутствия: `y-protocols` снимает чужое
   * состояние через `outdatedTimeout` (30 с), а тик `PING` — 25 с, поэтому
   * продление едет на уже существующем таймере, без второго интервала. Тик
   * вызывается и при неподтверждённом `PING`: присутствие от этого не зависит.
   */
  readonly onTick?: () => void;
  readonly intervalMs?: number;
  readonly timeoutMs?: number;
  readonly payloadBytes?: number;
}

export interface PingController {
  /** Запускает расписание; вызывается только после успешного `open`. */
  start(): void;
  /** Гасит ожидание, если payload совпал; `true` — `PONG` был ожидаемым. */
  handlePong(payload: Uint8Array): boolean;
  /** Снимает оба таймера (закрытие сокета, background, смена `epoch`). */
  stop(): void;
  /** Payload неподтверждённого `PING`; `null` — ожидания нет. */
  readonly pending: Uint8Array | null;
  /** Сколько вызовов ещё запланировано (0 или 1 — интервал, 0 или 1 — таймаут). */
  readonly activeTimers: number;
}

/**
 * Создаёт контроллер `PING`/`PONG`.
 *
 * Один `PING` в полёте: `pending` не `null` — тик пропускается. Таймаут
 * сообщает наружу через `onTimeout`; сам контроллер ничего не закрывает, потому
 * что закрытие сокета — решение движка (и оно попадает в таблицу кодов).
 */
export function createPingController(options: PingControllerOptions): PingController {
  const timers = options.timers;
  const intervalMs = options.intervalMs ?? REALTIME_PING_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? REALTIME_PING_TIMEOUT_MS;
  const payloadBytes = options.payloadBytes ?? REALTIME_PING_PAYLOAD_BYTES;

  let started = false;
  let intervalHandle: unknown = null;
  let timeoutHandle: unknown = null;
  let pending: Uint8Array | null = null;

  const clearIntervalHandle = (): void => {
    if (intervalHandle === null) return;
    timers.clearTimeout(intervalHandle);
    intervalHandle = null;
  };

  const clearTimeoutHandle = (): void => {
    if (timeoutHandle === null) return;
    timers.clearTimeout(timeoutHandle);
    timeoutHandle = null;
  };

  const schedule = (): void => {
    if (!started) return;
    intervalHandle = timers.setTimeout(() => {
      intervalHandle = null;
      tick();
      schedule();
    }, intervalMs);
  };

  const tick = (): void => {
    if (!started) return;

    // Продление присутствия — до `PING` и до проверки outstanding-ожидания:
    // это работа с эфемерным состоянием, а не часть рукопожатия `PING`/`PONG`.
    options.onTick?.();

    // Один outstanding: пока `PONG` не пришёл, новый `PING` не уходит (AC4).
    if (pending !== null) return;

    const payload = randomPayload(options.random, payloadBytes);
    if (!options.send(encodePing(payload))) {
      // Сокет не `OPEN` (или `send` бросил): кадр не ушёл, ожидания нет.
      return;
    }

    pending = payload;
    timeoutHandle = timers.setTimeout(() => {
      timeoutHandle = null;
      if (!started || pending === null) return;
      pending = null;
      options.onTimeout();
    }, timeoutMs);
  };

  return {
    start() {
      if (started) return;
      started = true;
      schedule();
    },

    handlePong(payload) {
      if (pending === null) return false;
      if (!sameBytes(pending, payload)) return false;

      pending = null;
      clearTimeoutHandle();
      return true;
    },

    stop() {
      started = false;
      pending = null;
      clearIntervalHandle();
      clearTimeoutHandle();
    },

    get pending() {
      return pending;
    },

    get activeTimers() {
      return (intervalHandle === null ? 0 : 1) + (timeoutHandle === null ? 0 : 1);
    },
  };
}

/** `payloadBytes` случайных байт из инъектированного `random` (AC4). */
export function randomPayload(random: () => number, size: number): Uint8Array {
  const payload = new Uint8Array(size);
  for (let index = 0; index < size; index += 1) {
    const value = random();
    const clamped = Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.999999) : 0;
    payload[index] = Math.floor(clamped * 256);
  }
  return payload;
}

/** Сравнение непрозрачных payload по байтам; длина — часть сравнения. */
export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

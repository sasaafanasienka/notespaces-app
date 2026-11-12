import { describe, expect, it, vi } from 'vitest';

import { REALTIME_PING_INTERVAL_MS, REALTIME_PING_TIMEOUT_MS } from '../../../config/realtime';
import { decodeClientFrame } from '../../../../protocol/frames';
import { encodePong } from '../../../../protocol/ping';
import { createPingController, randomPayload, sameBytes } from '../ping';
import { FakeTimers } from './harness';

/**
 * PING/PONG AC4 на инъектированном планировщике.
 *
 * Реальных таймеров нет: `FakeTimers` двигает тест, поэтому проверяются именно
 * правила — интервал 25 с, один `PING` в полёте, таймаут 10 с, отсутствие
 * кадров при закрытом сокете и снятие таймеров при `stop()`.
 */

function createHarness(
  options: {
    sendOk?: boolean;
    random?: () => number;
    intervalMs?: number;
    timeoutMs?: number;
  } = {},
): {
  readonly timers: FakeTimers;
  readonly sent: Uint8Array[];
  readonly timeouts: { count: number };
  readonly controller: ReturnType<typeof createPingController>;
} {
  const timers = new FakeTimers();
  const sent: Uint8Array[] = [];
  const timeouts = { count: 0 };

  const controller = createPingController({
    timers,
    random: options.random ?? (() => 0.5),
    intervalMs: options.intervalMs,
    timeoutMs: options.timeoutMs,
    send: (frame) => {
      if (options.sendOk === false) return false;
      sent.push(frame);
      return true;
    },
    onTimeout: () => {
      timeouts.count += 1;
    },
  });

  return { timers, sent, timeouts, controller };
}

/** Payload отправленного PING-кадра. */
function pingPayload(frame: Uint8Array): Uint8Array {
  const decoded = decodeClientFrame(frame);
  if (decoded.frameType !== 'PING') throw new Error('expected PING frame');
  return decoded.payload;
}

function sortNumbers(values: number[]): number[] {
  return [...values].sort((left, right) => left - right);
}

describe('realtime ping/pong (AC4)', () => {
  it('uses the configured interval, timeout and payload size', () => {
    expect(REALTIME_PING_INTERVAL_MS).toBe(25000);
    expect(REALTIME_PING_TIMEOUT_MS).toBe(10000);
    expect(randomPayload(() => 0, 8)).toHaveLength(8);
  });

  it('sends the first PING only after the interval elapses', () => {
    const { timers, sent, controller } = createHarness();
    controller.start();

    expect(timers.delays).toEqual([REALTIME_PING_INTERVAL_MS]);
    expect(sent).toHaveLength(0);

    timers.runNext();
    expect(sent).toHaveLength(1);
    expect(pingPayload(sent[0] as Uint8Array)).toHaveLength(8);
  });

  it('keeps one PING outstanding until PONG arrives', () => {
    // Интервал короче таймаута — единственная конфигурация, в которой «тик при
    // неподтверждённом PING» вообще достижим: с боевыми 25 с/10 с таймаут
    // всегда срабатывает первым, и правило остаётся страховкой.
    const { timers, sent, controller } = createHarness({ intervalMs: 5000, timeoutMs: 10000 });
    controller.start();
    timers.runDelay(5000);

    const payload = pingPayload(sent[0] as Uint8Array);
    expect(controller.pending).toEqual(payload);

    // Интервал тикнул снова, но PONG ещё не пришёл: новых PING нет.
    timers.runDelay(5000);
    expect(sent).toHaveLength(1);

    // Полный кадр PONG — не payload: движок передаёт уже разобранные байты.
    expect(controller.handlePong(encodePong(payload))).toBe(false);
    expect(controller.handlePong(payload)).toBe(true);
    expect(controller.pending).toBeNull();

    // После подтверждения следующий интервал снова шлёт PING.
    timers.runDelay(5000);
    expect(sent).toHaveLength(2);
  });

  it('ignores a PONG with different bytes', () => {
    const { timers, sent, controller } = createHarness();
    controller.start();
    timers.runNext();

    expect(controller.handlePong(new Uint8Array([1, 2, 3]))).toBe(false);
    expect(controller.pending).not.toBeNull();
    expect(controller.handlePong(new Uint8Array(9))).toBe(false);
    expect(controller.pending).not.toBeNull();
    void sent;
  });

  it('times out when PONG never comes and reports it once', () => {
    const { timers, timeouts, controller } = createHarness();
    controller.start();
    timers.runNext();

    expect(timeouts.count).toBe(0);
    expect(sortNumbers(timers.delays)).toEqual([REALTIME_PING_TIMEOUT_MS, REALTIME_PING_INTERVAL_MS]);

    // Таймаут 10 с — самый ранний: интервал ещё не наступил.
    timers.runNext();
    expect(timeouts.count).toBe(1);
    expect(controller.pending).toBeNull();
  });

  it('clears the pending timeout when PONG arrives', () => {
    const { timers, sent, timeouts, controller } = createHarness();
    controller.start();
    timers.runNext();

    const payload = pingPayload(sent[0] as Uint8Array);
    controller.handlePong(payload);

    // Остался только интервал: таймаут снят, а не «погашен» самим PONG.
    expect(timers.delays).toEqual([25000]);
    timers.runNext();
    expect(timeouts.count).toBe(0);
  });

  it('never sends a PING when the socket is not OPEN', () => {
    const { timers, sent, controller } = createHarness({ sendOk: false });
    controller.start();
    timers.runNext();

    expect(sent).toHaveLength(0);
    expect(controller.pending).toBeNull();
    // Таймаут не планируется: ждать нечего.
    expect(timers.delays).toEqual([25000]);
  });

  it('stops all timers and drops the pending payload', () => {
    const { timers, controller } = createHarness();
    controller.start();
    timers.runNext();

    expect(timers.size).toBe(2);
    controller.stop();
    expect(timers.size).toBe(0);
    expect(controller.pending).toBeNull();
    expect(controller.activeTimers).toBe(0);
    expect(timers.runNext()).toBeNull();
  });

  it('is idempotent on start and stop', () => {
    const { timers, controller } = createHarness();
    controller.start();
    controller.start();
    expect(timers.size).toBe(1);

    controller.stop();
    controller.stop();
    expect(timers.size).toBe(0);
  });

  it('builds the payload from the injected random source', () => {
    expect(randomPayload(() => 0, 4)).toEqual(new Uint8Array([0, 0, 0, 0]));
    expect(randomPayload(() => 0.5, 2)).toEqual(new Uint8Array([128, 128]));
    expect(randomPayload(() => 0.999999, 1)).toEqual(new Uint8Array([255]));
    expect(randomPayload(() => Number.NaN, 1)).toEqual(new Uint8Array([0]));
    expect(sameBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(sameBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2, 3]))).toBe(false);
  });

  it('does not leave vitest fake timers behind', () => {
    // Страж от случайного `setInterval` внутри модуля: реальные таймеры не
    // создаются вовсе, поэтому счётчик глобальных таймеров остаётся нулевым.
    vi.useFakeTimers();
    try {
      const { controller, timers } = createHarness();
      controller.start();
      timers.runNext();
      controller.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

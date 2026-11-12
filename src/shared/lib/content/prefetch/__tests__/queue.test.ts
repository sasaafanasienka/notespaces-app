/**
 * Очередь prefetch: параллельность, частота, бюджет, отмена и пауза
 * (E2-S5, AC2–AC7).
 *
 * Все тесты работают на подставленных часах и ручном загрузчике: ни сети, ни
 * реальных таймеров (AC10, инвариант 3 эпика). «Запрос в полёте» — это промис,
 * который тест завершает сам, поэтому максимум параллельности и порядок стартов
 * видны без ожидания.
 */

import { describe, expect, it } from 'vitest';

import {
  CONTENT_MAX_CONCURRENT,
  CONTENT_MAX_CONCURRENT_HARD_CAP,
  CONTENT_MAX_REQUESTS_PER_SECOND,
} from '@/shared/config';

import type { AppStateLike } from '../appState';
import { createPrefetchDiagnostics } from '../diagnostics';
import {
  createPrefetchQueue,
  resolveConcurrency,
  type PrefetchLoadResult,
  type PrefetchQueue,
  type PrefetchTarget,
} from '../queue';
import { createRateLimiter, type RateLimiterSleep } from '../rateLimiter';
import { createSessionBudget, type SessionBudget } from '../sessionBudget';

const FLUSH_TICKS = 40;

/** Прокручивает микрозадачи: промисы очереди завершаются без реального времени. */
async function flush(): Promise<void> {
  for (let index = 0; index < FLUSH_TICKS; index += 1) {
    await Promise.resolve();
  }
}

function target(id: string, generation = 1): PrefetchTarget {
  return { noteId: id, noteGeneration: generation, noteType: 'TEXT' };
}

function targets(count: number): PrefetchTarget[] {
  return Array.from({ length: count }, (_, index) => target(`note-${index + 1}`));
}

/** Ручной загрузчик: тест сам решает, когда и чем ответит каждый запрос. */
interface ManualLoader {
  readonly load: (target: PrefetchTarget, signal: AbortSignal) => Promise<PrefetchLoadResult>;
  readonly calls: readonly string[];
  readonly inFlight: readonly string[];
  resolve(noteId: string, result?: PrefetchLoadResult): void;
  fail(noteId: string, error: unknown): void;
}

function createManualLoader(): ManualLoader {
  const calls: string[] = [];
  const inflight = new Map<
    string,
    {
      readonly resolve: (result: PrefetchLoadResult) => void;
      readonly reject: (error: unknown) => void;
    }
  >();

  return {
    calls,

    get inFlight(): readonly string[] {
      return Array.from(inflight.keys());
    },

    load(request, signal) {
      const { noteId } = request;
      calls.push(noteId);

      return new Promise<PrefetchLoadResult>((resolve, reject) => {
        inflight.set(noteId, { resolve, reject });
        // Отмена области/паузы — это отказ промиса, как у настоящего транспорта.
        signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    },

    resolve(noteId: string, result: PrefetchLoadResult = { kind: 'applied', bytes: 10, title: null }): void {
      inflight.get(noteId)?.resolve(result);
      inflight.delete(noteId);
    },

    fail(noteId: string, error: unknown): void {
      inflight.get(noteId)?.reject(error);
      inflight.delete(noteId);
    },
  };
}

/** Модельные часы для лимитера: пауза двигает время, тест не спит. */
function modelClock(): { now: () => number; sleep: RateLimiterSleep; time: () => number } {
  let now = 0;

  return {
    now: () => now,
    sleep: async (ms: number) => {
      now += ms;
    },
    time: () => now,
  };
}

/** Поддельный `AppState` с ручной доставкой событий (AC7). */
function createAppState(initial: string): {
  readonly adapter: AppStateLike;
  emit(state: string): void;
} {
  const listeners = new Set<(state: string) => void>();
  let current = initial;

  return {
    adapter: {
      get currentState(): string | null {
        return current;
      },
      addEventListener(_type, listener) {
        listeners.add(listener);

        return {
          remove: () => {
            listeners.delete(listener);
          },
        };
      },
    },
    emit(state: string): void {
      current = state;

      for (const listener of Array.from(listeners)) {
        listener(state);
      }
    },
  };
}

interface Harness {
  readonly queue: PrefetchQueue;
  readonly diagnostics: ReturnType<typeof createPrefetchDiagnostics>;
  readonly budget: SessionBudget;
  readonly loader: ManualLoader;
  dispose(): void;
}

function createHarness(
  options: {
    readonly concurrency?: number;
    readonly budgetBytes?: number;
    readonly appState?: AppStateLike;
    readonly rateLimiter?: ReturnType<typeof createRateLimiter>;
    readonly loader?: ManualLoader;
    readonly clock?: ReturnType<typeof modelClock>;
  } = {},
): Harness {
  const loader = options.loader ?? createManualLoader();
  const diagnostics = createPrefetchDiagnostics();
  const budget = createSessionBudget({ budgetBytes: options.budgetBytes });
  const clock = options.clock ?? modelClock();
  const rateLimiter =
    options.rateLimiter ?? createRateLimiter({ now: clock.now, sleep: clock.sleep });

  const queue = createPrefetchQueue({
    load: loader.load,
    rateLimiter,
    budget,
    diagnostics,
    appState: options.appState,
    concurrency: options.concurrency,
  });

  return {
    queue,
    diagnostics,
    budget,
    loader,
    dispose: () => queue.dispose(),
  };
}

describe('prefetch queue: concurrency (AC2)', () => {
  it('starts no more than CONTENT_MAX_CONCURRENT requests', async () => {
    const harness = createHarness();
    harness.queue.setWindow(targets(5));
    await flush();

    expect(CONTENT_MAX_CONCURRENT).toBe(2);
    expect(harness.loader.calls).toHaveLength(2);
    expect(harness.queue.getSnapshot().inFlight).toHaveLength(2);
    expect(harness.diagnostics.getSnapshot().inFlight).toBe(2);

    harness.dispose();
  });

  it('does not start the third request until the first finishes', async () => {
    const harness = createHarness();
    harness.queue.setWindow(targets(5));
    await flush();

    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);

    harness.loader.resolve('note-1');
    await flush();

    // Третий стартовал только после завершения первого, а не после обоих.
    expect(harness.loader.calls).toEqual(['note-1', 'note-2', 'note-3']);
    expect(harness.queue.getSnapshot().inFlight).toEqual(['note-2', 'note-3']);

    harness.dispose();
  });

  it('respects the hard cap when a higher concurrency is requested', async () => {
    expect(resolveConcurrency(10)).toBe(CONTENT_MAX_CONCURRENT_HARD_CAP);
    expect(resolveConcurrency(0)).toBe(1);
    expect(resolveConcurrency(undefined)).toBe(CONTENT_MAX_CONCURRENT);

    const harness = createHarness({ concurrency: 10 });
    harness.queue.setWindow(targets(8));
    await flush();

    expect(CONTENT_MAX_CONCURRENT_HARD_CAP).toBe(4);
    expect(harness.loader.calls).toHaveLength(CONTENT_MAX_CONCURRENT_HARD_CAP);
    expect(harness.diagnostics.getSnapshot().maxInFlight).toBe(
      CONTENT_MAX_CONCURRENT_HARD_CAP,
    );

    harness.dispose();
  });

  it('keeps the window order', async () => {
    const harness = createHarness({ concurrency: 2 });
    harness.queue.setWindow([target('c'), target('a'), target('b')]);
    await flush();

    expect(harness.loader.calls).toEqual(['c', 'a']);

    harness.dispose();
  });

  it('never starts a second request for the same note', async () => {
    const harness = createHarness();
    harness.queue.setWindow(targets(2));
    await flush();

    // Новое окно с теми же строками плюс третья: первые две уже в полёте.
    harness.queue.setWindow(targets(3));
    await flush();

    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);

    harness.loader.resolve('note-1');
    harness.loader.resolve('note-2');
    await flush();

    expect(harness.loader.calls).toEqual(['note-1', 'note-2', 'note-3']);

    harness.dispose();
  });

  it('drops entries that left the window before starting', async () => {
    const harness = createHarness({ concurrency: 2 });
    harness.queue.setWindow(targets(4));
    await flush();

    // Скролл ушёл: в окне осталась одна строка из четырёх.
    harness.queue.setWindow([target('note-1')]);
    harness.loader.resolve('note-1');
    harness.loader.resolve('note-2');
    await flush();

    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);
    expect(harness.queue.getSnapshot().pending).toEqual([]);

    harness.dispose();
  });
});

describe('prefetch queue: rate (AC2)', () => {
  it('keeps at most 10 starts per second and at least 100 ms between them', async () => {
    const clock = modelClock();
    const diagnostics = createPrefetchDiagnostics();
    const budget = createSessionBudget();
    const rateLimiter = createRateLimiter({ now: clock.now, sleep: clock.sleep });
    const starts: number[] = [];

    const queue = createPrefetchQueue({
      load: async () => {
        starts.push(clock.time());

        return { kind: 'applied', bytes: 1, title: null };
      },
      rateLimiter,
      budget,
      diagnostics,
      concurrency: 4,
    });

    queue.setWindow(targets(30));
    await queue.drain();
    await flush();

    expect(starts).toHaveLength(30);

    for (let index = 1; index < starts.length; index += 1) {
      expect((starts[index] ?? 0) - (starts[index - 1] ?? 0)).toBeGreaterThanOrEqual(
        1000 / CONTENT_MAX_REQUESTS_PER_SECOND,
      );
    }

    for (const start of starts) {
      const inWindow = starts.filter(
        (instant) => instant >= start && instant < start + 1000,
      ).length;

      expect(inWindow).toBeLessThanOrEqual(CONTENT_MAX_REQUESTS_PER_SECOND);
    }

    // Тридцать запросов — три секунды модельного времени, а не instant-залп.
    expect(clock.time()).toBe(2_900);
    expect(diagnostics.getSnapshot().applied).toBe(30);

    queue.dispose();
  });
});

describe('prefetch queue: budget (AC3)', () => {
  it('stops starting requests when the session budget is spent', async () => {
    const harness = createHarness({ budgetBytes: 100, concurrency: 1 });
    harness.queue.setWindow(targets(5));
    await flush();

    harness.loader.resolve('note-1', { kind: 'applied', bytes: 60, title: null });
    await flush();

    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);

    harness.loader.resolve('note-2', { kind: 'applied', bytes: 60, title: null });
    await flush();

    // 120 байт при пределе 100: обе заметки применены, третий запрос не начат.
    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);
    expect(harness.queue.getSnapshot().stoppedReason).toBe('budget');
    expect(harness.budget.canStart()).toBe(false);

    await harness.queue.drain();
    expect(harness.loader.calls).toHaveLength(2);

    harness.dispose();
  });

  it('does not spend budget bytes on 304 and keeps working', async () => {
    const harness = createHarness({ budgetBytes: 100, concurrency: 1 });
    harness.queue.setWindow(targets(2));
    await flush();

    harness.loader.resolve('note-1', { kind: 'not-modified' });
    await flush();

    expect(harness.diagnostics.getSnapshot().notModified).toBe(1);
    expect(harness.budget.getSnapshot().spentBytes).toBe(0);
    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);

    harness.dispose();
  });
});

describe('prefetch queue: availability (AC4)', () => {
  it('marks an oversized note unavailable and continues with the next', async () => {
    const harness = createHarness({ concurrency: 1 });
    harness.queue.setWindow(targets(3));
    await flush();

    harness.loader.resolve('note-1', { kind: 'rejected', reason: 'CONTENT_TOO_LARGE' });
    await flush();

    expect(harness.diagnostics.getSnapshot().rejected).toBe(1);
    expect(harness.queue.getSnapshot().completed).toContain('note-1');
    // Очередь не встала: следующая заметка уже загружается.
    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);

    harness.dispose();
  });

  it('does not retry a note whose content is unavailable', async () => {
    const harness = createHarness({ concurrency: 1 });
    harness.queue.setWindow(targets(2));
    await flush();

    harness.loader.resolve('note-1', { kind: 'unavailable', reason: 'NOT_FOUND' });
    harness.loader.resolve('note-2', { kind: 'applied', bytes: 5, title: null });
    await flush();

    // Повторное окно с теми же id не порождает новых запросов внутри области.
    harness.queue.setWindow(targets(2));
    await flush();

    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);
    expect(harness.diagnostics.getSnapshot().unavailable).toBe(1);

    harness.dispose();
  });

  it('keeps a failed note for the next pass instead of completing it', async () => {
    const harness = createHarness({ concurrency: 1 });
    harness.queue.setWindow(targets(1));
    await flush();

    harness.loader.fail('note-1', new Error('network down'));
    await flush();

    expect(harness.diagnostics.getSnapshot().failed).toBe(1);
    expect(harness.queue.getSnapshot().completed).toEqual([]);

    harness.queue.setWindow(targets(1));
    await flush();

    expect(harness.loader.calls).toEqual(['note-1', 'note-1']);

    harness.dispose();
  });
});

describe('prefetch queue: cancel (AC6)', () => {
  it('aborts in-flight requests and applies nothing after cancel', async () => {
    const harness = createHarness();
    harness.queue.setWindow(targets(4));
    await flush();

    expect(harness.loader.inFlight).toEqual(['note-1', 'note-2']);

    harness.queue.cancel();
    await flush();

    const snapshot = harness.diagnostics.getSnapshot();

    expect(snapshot.applied).toBe(0);
    expect(snapshot.aborted).toBe(2);
    expect(snapshot.inFlight).toBe(0);
    expect(harness.queue.getSnapshot()).toMatchObject({
      cancelled: true,
      pending: [],
      inFlight: [],
      stoppedReason: 'cancelled',
    });

    // После отмены область мертва: новое окно ничего не запускает.
    harness.queue.setWindow(targets(4));
    await flush();
    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);

    harness.dispose();
  });

  it('resolves drain after cancel even with requests in flight', async () => {
    const harness = createHarness();
    harness.queue.setWindow(targets(4));
    await flush();

    const drained = harness.queue.drain();
    harness.queue.cancel();

    await expect(drained).resolves.toBeUndefined();

    harness.dispose();
  });
});

describe('prefetch queue: AppState pause (AC7)', () => {
  it('pauses on background, aborts in-flight and resumes on active', async () => {
    const appState = createAppState('active');
    const harness = createHarness({ appState: appState.adapter });
    harness.queue.setWindow(targets(3));
    await flush();

    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);

    appState.emit('background');
    await flush();

    expect(harness.queue.getSnapshot().paused).toBe(true);
    expect(harness.diagnostics.getSnapshot().aborted).toBe(2);
    // Ни одна заметка не завершена: в фоне ответы не применяются.
    expect(harness.queue.getSnapshot().completed).toEqual([]);

    appState.emit('active');
    await flush();

    // Возврат в active возобновляет очередь с тем же окном: обе заметки снова
    // в полёте (и третья ждёт своей очереди).
    expect(harness.queue.getSnapshot().paused).toBe(false);
    expect(harness.loader.calls).toEqual([
      'note-1',
      'note-2',
      'note-1',
      'note-2',
    ]);

    harness.dispose();
  });

  it('treats inactive as a pause as well', async () => {
    const appState = createAppState('inactive');
    const harness = createHarness({ appState: appState.adapter });
    harness.queue.setWindow(targets(2));
    await flush();

    expect(harness.queue.getSnapshot().paused).toBe(true);
    expect(harness.loader.calls).toEqual([]);

    appState.emit('active');
    await flush();

    expect(harness.loader.calls).toEqual(['note-1', 'note-2']);

    harness.dispose();
  });
});

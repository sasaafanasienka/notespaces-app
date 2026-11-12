/**
 * Очередь prefetch: параллельность, частота, бюджет, отмена и пауза
 * (E2-S5, AC2–AC7; AD-54).
 *
 * Что делает очередь и чего не делает. Она получает окно id (AC1), вызывает
 * загрузчик контента по одному запросу на заметку, соблюдает лимиты (2
 * параллельных, потолок 4, ≤10 запросов/с), останавливается по бюджету сессии и
 * умеет две вещи, которых нет у простого `Promise.all`: **отмену области** (уход
 * с экрана, AC6) и **паузу** (`AppState`, AC7). Контент она не применяет: это
 * делает загрузчик (`loadNoteContent`, E2-S4), очередь решает только «когда» и
 * «сколько».
 *
 * Почему «одна заметка — один запрос». Два одновременных запроса одной заметки
 * — это два одинаковых `If-None-Match`, два токена лимита и две записи снапшота,
 * которые могут прийти в разном порядке. Поэтому заметка живёт в одном из трёх
 * состояний (ожидает, в полёте, завершена) и перейти в «в полёте» может только из
 * «ожидает».
 *
 * Почему отмена — `AbortSignal`, а не флаг. Ответ, пришедший после ухода с
 * экрана, не должен ни применяться, ни писать снапшот: проверять флаг между
 * `await`-ами пришлось бы в каждом потребителе, а транспорт уже умеет
 * прерываться. Сигнал области пробрасывается в загрузчик, поэтому отмена
 * происходит до применения, а не после.
 *
 * Почему пауза тоже прерывает. AD-54 требует паузу в background, а не «доиграть
 * начатое»: система может убить процесс, и ответ всё равно потеряется. Пауза
 * отличается от отмены тем, что область остаётся живой: прерванные заметки
 * возвращаются в начало очереди и стартуют снова на `active`.
 */

import { ApiError } from '../../../api';
import {
  CONTENT_MAX_CONCURRENT,
  CONTENT_MAX_CONCURRENT_HARD_CAP,
} from '../../../config';
import { ContentError } from '../bootstrap';
import {
  markContentUnavailable,
  type NoteContentUnavailableReason,
} from '../state';
import { createPrefetchDiagnostics, type PrefetchDiagnostics } from './diagnostics';
import { isAppStatePaused, type AppStateLike } from './appState';
import type { RateLimiter } from './rateLimiter';
import type { SessionBudget } from './sessionBudget';

/**
 * Заметка, которую разрешено префетчить.
 *
 * `generation` и `noteType` нужны загрузчику (`loadNoteContent`) и отметке
 * недоступности: без generation нельзя записать снапшот и нельзя отличить
 * «контент устарел» от «контент недоступен» (AD-35).
 */
export interface PrefetchTarget {
  readonly noteId: string;
  readonly noteGeneration: number;
  /** `notes.type` из проекции: сверяется с `meta.noteType` документа (AD-4). */
  readonly noteType: string;
}

/** Исход одной загрузки, приведённый к тому, что важно очереди. */
export type PrefetchLoadResult =
  | { readonly kind: 'applied'; readonly bytes: number; readonly title: string | null }
  | { readonly kind: 'not-modified' }
  | { readonly kind: 'unavailable'; readonly reason: NoteContentUnavailableReason }
  | { readonly kind: 'rejected'; readonly reason: NoteContentUnavailableReason }
  | { readonly kind: 'failed' };

/** Загрузчик контента: подменяется тестом, в приложении — `loadNoteContent`. */
export type PrefetchLoader = (
  target: PrefetchTarget,
  signal: AbortSignal,
) => Promise<PrefetchLoadResult>;

/** Зависимости очереди. */
export interface PrefetchQueueOptions {
  readonly load: PrefetchLoader;
  readonly rateLimiter: RateLimiter;
  readonly budget: SessionBudget;
  /** Счётчики; по умолчанию — свои, у приложения — процессные (AC8). */
  readonly diagnostics?: PrefetchDiagnostics;
  /** Источник паузы; без него очередь работает до отмены (AC7). */
  readonly appState?: AppStateLike;
  /** Параллельность; по умолчанию `CONTENT_MAX_CONCURRENT` (2), потолок — 4. */
  readonly concurrency?: number;
  /**
   * Бюджет устройства исчерпан, кандидатов на вытеснение нет (E2-S6, AC6).
   *
   * Очередь не начинает новых запросов, пока флаг поднят: качать контент,
   * который заведомо не поместится, — значит растить объём и тратить лимит
   * запросов впустую. Флаг снимает foreground, а не очередь (AD-55).
   */
  readonly isBudgetExhausted?: () => boolean;
  /** Пачка началась: первый запрос ушёл в полёт (E2-S6, AC2). */
  readonly onActive?: () => void;
  /** Пачка завершилась: очередь опустела (E2-S6, AC2, AC5). */
  readonly onIdle?: () => void;
  /** Возврат в foreground: сброс флагов бюджета устройства (E2-S6, AC6). */
  readonly onResume?: () => void;
}

/** Снимок очереди: то, что нужно тесту и диагностике. */
export interface PrefetchQueueSnapshot {
  readonly windowSize: number;
  readonly pending: readonly string[];
  readonly inFlight: readonly string[];
  readonly completed: readonly string[];
  readonly paused: boolean;
  readonly cancelled: boolean;
  readonly stoppedReason: 'budget' | 'cancelled' | null;
}

/** Очередь prefetch окна (AC2–AC7). */
export interface PrefetchQueue {
  /**
   * Заменяет окно.
   *
   * Элементы, выпавшие из окна, отбрасываются **до старта** (AC2): очередь не
   * начинает то, что перестало быть нужным, пока ждала слот лимитера. Уже
   * начатые запросы не отменяются — их ответ применяется, потому что контент
   * всё равно нужен при возврате к этой части списка.
   */
  setWindow(targets: readonly PrefetchTarget[]): void;
  /** Пауза/возобновление; обычно приходит от `AppState` (AC7). */
  setPaused(paused: boolean): void;
  /**
   * Прерывает область: in-flight запросы отменяются, очередь очищается (AC6).
   *
   * После отмены очередь непригодна к работе — повторный вход с экрана создаёт
   * новую область и новую очередь (AC6).
   */
  cancel(): void;
  /** Отписывается от `AppState` и отменяет область. */
  dispose(): void;
  getSnapshot(): PrefetchQueueSnapshot;
  /** Ждёт, пока очередь опустеет или остановится: для тестов и замеров. */
  drain(): Promise<void>;
}

/** Запись «запрос в полёте». */
interface InFlightRequest {
  readonly target: PrefetchTarget;
  readonly controller: AbortController;
  /** Отписка от сигнала области. */
  readonly detach: () => void;
}

/**
 * Прижимает параллельность к допустимому диапазону (AC2).
 *
 * Потолок — не рекомендация: попытка поднять параллельность выше
 * `CONTENT_MAX_CONCURRENT_HARD_CAP` (4) даёт 4, а не просимое число. Меньше
 * единицы опуститься нельзя: очередь с нулём параллельных запросов не двигалась
 * бы вовсе.
 */
export function resolveConcurrency(requested: number | undefined): number {
  const value = requested ?? CONTENT_MAX_CONCURRENT;

  if (!Number.isFinite(value)) {
    return CONTENT_MAX_CONCURRENT;
  }

  return Math.min(CONTENT_MAX_CONCURRENT_HARD_CAP, Math.max(1, Math.trunc(value)));
}

/**
 * Приводит отказ загрузчика к исходу очереди (AC4).
 *
 * Крупный ответ (`CONTENT_TOO_LARGE`) — терминальный для этой заметки в этой
 * сессии: сервер отдаст тот же размер и в следующий раз, поэтому заметка
 * помечается недоступной, а очередь идёт дальше (AC4). Сетевой отказ остаётся
 * `failed`: следующий проход окна может его повторить, и это уже retry E2-S1.
 */
export function toPrefetchFailureResult(error: unknown, signal: AbortSignal): PrefetchLoadResult {
  if (signal.aborted || (error instanceof ApiError && error.kind === 'aborted')) {
    return { kind: 'failed' };
  }

  if (error instanceof ContentError) {
    return {
      kind: 'rejected',
      reason: error.code === 'CONTENT_TOO_LARGE' ? 'CONTENT_TOO_LARGE' : 'INVALID_CONTENT_BODY',
    };
  }

  return { kind: 'failed' };
}

/** Создаёт очередь окна (AC2–AC7). */
export function createPrefetchQueue(options: PrefetchQueueOptions): PrefetchQueue {
  const concurrency = resolveConcurrency(options.concurrency);
  const diagnostics = options.diagnostics ?? createPrefetchDiagnostics();
  const scope = new AbortController();

  let windowSize = 0;
  /** Желаемое окно в порядке списка: по нему восстанавливается порядок очереди. */
  let desired: readonly string[] = [];
  let pending: PrefetchTarget[] = [];
  let paused = false;
  let cancelled = false;
  let stoppedReason: 'budget' | 'cancelled' | null = null;

  const requests = new Map<string, InFlightRequest>();
  const reserved = new Set<string>();
  const completed = new Set<string>();
  const idleWaiters = new Set<() => void>();

  let pumping = false;
  /** Пачка началась и ещё не завершилась: guard вытеснения (E2-S6, AC2). */
  let batchActive = false;

  function isIdle(): boolean {
    return (
      // Пока идёт проход очереди, она не «пуста», даже если между двумя
      // запросами в этот момент нет ни одного в полёте: следующий уже взят из
      // `pending` и ждёт слота лимитера. Без этого условия пачка объявлялась бы
      // завершённой в середине (E2-S6, AC2), и вытеснение срабатывало бы тогда,
      // когда байты ещё поступают.
      !pumping &&
      requests.size === 0 &&
      reserved.size === 0 &&
      (pending.length === 0 || paused || cancelled || stoppedReason !== null)
    );
  }

  /**
   * Отмечает начало пачки и её конец (E2-S6, AC2).
   *
   * «Пачка» — это не «один запрос», а «очередь работает»: guard вытеснения
   * поднят от первого запроса до момента, когда очередь опустела. Иначе
   * вытеснение могло бы сработать между двумя запросами пачки, когда байты ещё
   * поступают.
   */
  function markActive(): void {
    if (batchActive || cancelled) {
      return;
    }

    batchActive = true;
    options.onActive?.();
  }

  function markIdle(): void {
    if (!batchActive) {
      return;
    }

    batchActive = false;

    // Прерванная пачка — не завершённая: в фоне байты ещё не все, а после
    // отмены считать нечего. Проход по бюджету запускается только по концу
    // настоящей пачки (E2-S6, AC2), иначе он сработал бы на паузе и объявил
    // бюджет исчерпанным раньше, чем foreground успел снять запрет (AC6).
    if (paused || cancelled) {
      return;
    }

    options.onIdle?.();
  }

  function checkIdle(): void {
    if (!isIdle()) {
      return;
    }

    markIdle();

    for (const resolve of Array.from(idleWaiters)) {
      resolve();
    }

    idleWaiters.clear();
  }

  /** Возвращает заметку в очередь, не создавая дубль (пауза, AC7). */
  function requeue(target: PrefetchTarget): void {
    if (cancelled || !desired.includes(target.noteId)) {
      return;
    }

    if (requests.has(target.noteId) || completed.has(target.noteId)) {
      return;
    }

    if (pending.some((item) => item.noteId === target.noteId)) {
      return;
    }

    // Порядок окна важнее порядка завершения: заметка, прерванная паузой,
    // возвращается на своё место, а не в конец очереди — иначе после `active`
    // prefetch начинал бы с середины окна.
    pending = [...pending, target].sort(
      (left, right) => desired.indexOf(left.noteId) - desired.indexOf(right.noteId),
    );
  }

  /**
   * Пробрасывает отмену области в запрос.
   *
   * `once` не используется: часть реализаций `AbortSignal` в Hermes не
   * поддерживает опции, а лишний вызов `abort()` безвреден.
   */
  function linkAbort(parent: AbortSignal, child: AbortController): () => void {
    if (parent.aborted) {
      child.abort();

      return () => undefined;
    }

    const onAbort = (): void => {
      child.abort();
    };

    parent.addEventListener('abort', onAbort);

    return () => {
      parent.removeEventListener('abort', onAbort);
    };
  }

  async function settle(target: PrefetchTarget, result: PrefetchLoadResult): Promise<void> {
    switch (result.kind) {
      case 'applied': {
        completed.add(target.noteId);
        options.budget.record(result.bytes);
        diagnostics.outcome('applied', result.bytes);
        diagnostics.session(
          options.budget.getSnapshot().spentBytes,
          options.budget.getSnapshot().budgetBytes,
        );
        break;
      }
      case 'not-modified': {
        // `304` расходует токен лимита, но не байты бюджета: тело не читалось
        // (AD-54, AC5).
        completed.add(target.noteId);
        options.budget.record(0);
        diagnostics.outcome('not-modified');
        diagnostics.session(
          options.budget.getSnapshot().spentBytes,
          options.budget.getSnapshot().budgetBytes,
        );
        break;
      }
      case 'unavailable': {
        completed.add(target.noteId);
        diagnostics.outcome('unavailable');
        break;
      }
      case 'rejected': {
        // Снапшот не пишется (его и не было), заметка помечается недоступной:
        // иначе та же слишком крупная заметка вернулась бы в окно навсегда.
        completed.add(target.noteId);
        markContentUnavailable(target.noteId, target.noteGeneration, result.reason);
        diagnostics.outcome('rejected');
        break;
      }
      case 'failed': {
        diagnostics.outcome('failed');
        break;
      }
    }
  }

  function start(target: PrefetchTarget): void {
    markActive();

    const controller = new AbortController();
    const detach = linkAbort(scope.signal, controller);

    // Заметку возвращаем в очередь только после удаления записи о запросе:
    // `requeue` не ставит в очередь то, что считается «в полёте».
    let requeueAfterAbort = false;

    requests.set(target.noteId, { target, controller, detach });
    diagnostics.requestStarted();

    void options
      .load(target, controller.signal)
      .then(
        async (result) => {
          if (controller.signal.aborted && result.kind !== 'failed') {
            // Область отменили, пока ответ уже был в пути: применять его нельзя
            // (AC6). Загрузчик обязан был бросить, но если он вернул результат
            // раньше отмены, очередь всё равно его не учитывает.
            requeueAfterAbort = true;

            return;
          }

          await settle(target, result);
        },
        async (error: unknown) => {
          const failure = toPrefetchFailureResult(error, controller.signal);

          if (failure.kind === 'rejected') {
            await settle(target, failure);

            return;
          }

          if (controller.signal.aborted) {
            diagnostics.outcome('aborted');
            requeueAfterAbort = true;

            return;
          }

          await settle(target, failure);
        },
      )
      .finally(() => {
        const entry = requests.get(target.noteId);

        if (entry !== undefined) {
          entry.detach();
          requests.delete(target.noteId);
        }

        if (requeueAfterAbort) {
          requeue(target);
        }

        diagnostics.requestFinished();
        void pump();
        checkIdle();
      });
  }

  async function pump(): Promise<void> {
    if (pumping) {
      return;
    }

    pumping = true;

    try {
      while (!cancelled && !paused && requests.size < concurrency && pending.length > 0) {
        if (options.isBudgetExhausted?.() === true) {
          // Бюджет устройства исчерпан, а вытеснять некого (E2-S6, AC6): качать
          // дальше — значит растить объём, который всё равно не удержится, и
          // тратить лимит запросов. Остановка снимается foreground'ом.
          stoppedReason = 'budget';
          diagnostics.stopped('budget');
          break;
        }

        if (!options.budget.canStart()) {
          // Бюджет сессии исчерпан: новые запросы не начинаются, уже скачанное
          // остаётся (AC3).
          stoppedReason = 'budget';
          diagnostics.stopped('budget');
          break;
        }

        const target = pending.shift();

        if (target === undefined) {
          break;
        }

        if (completed.has(target.noteId) || requests.has(target.noteId)) {
          continue;
        }

        if (reserved.has(target.noteId)) {
          continue;
        }

        reserved.add(target.noteId);

        let granted = false;
        try {
          granted = await options.rateLimiter.acquire(scope.signal);
        } finally {
          // Только снять резерв: `checkIdle` здесь вызывать нельзя — в этот
          // момент запрос ещё не начат (он стартует строкой ниже), и очередь
          // выглядела бы пустой в середине пачки (E2-S6, AC2). Проход очереди
          // сам вызовет `checkIdle` в своём `finally`.
          reserved.delete(target.noteId);
        }

        if (!granted) {
          // Отмену могла вызвать пауза или уход с экрана: заметку не теряем, её
          // вернут в очередь обработчик паузы или новая область.
          requeue(target);
          break;
        }

        if (cancelled) {
          return;
        }

        if (paused) {
          requeue(target);
          break;
        }

        if (!desired.includes(target.noteId) || completed.has(target.noteId)) {
          // Строка выпала из окна, пока ждали слот лимитера (AC2).
          continue;
        }

        start(target);
      }
    } finally {
      pumping = false;
      checkIdle();
    }
  }

  function setPaused(next: boolean): void {
    if (cancelled || paused === next) {
      return;
    }

    paused = next;
    diagnostics.pausedChanged(next);

    if (next) {
      // Пауза прерывает in-flight (AC7): держать запрос в фоне бессмысленно.
      for (const entry of Array.from(requests.values())) {
        entry.controller.abort();
      }

      return;
    }

    // Возврат в foreground снимает запрет «бюджет исчерпан» (E2-S6, AC6): окно
    // могло смениться, и вечный запрет на запросы был бы дефектом.
    options.onResume?.();

    stoppedReason = null;
    diagnostics.stopped(null);
    void pump();
  }

  function cancel(): void {
    if (cancelled) {
      return;
    }

    cancelled = true;
    stoppedReason = 'cancelled';
    pending = [];
    desired = [];
    reserved.clear();

    for (const entry of Array.from(requests.values())) {
      entry.controller.abort();
    }

    scope.abort();
    diagnostics.stopped('cancelled');
    checkIdle();
  }

  // Пауза по `AppState` (AC7): подписка живёт столько же, сколько очередь.
  const stopListening =
    options.appState?.addEventListener('change', (state) => {
      setPaused(isAppStatePaused(state));
    }) ?? null;

  if (options.appState !== undefined) {
    setPaused(isAppStatePaused(options.appState.currentState));
  }

  return {
    setWindow(targets: readonly PrefetchTarget[]): void {
      if (cancelled) {
        return;
      }

      const next: PrefetchTarget[] = [];
      const seen = new Set<string>();

      for (const target of targets) {
        if (seen.has(target.noteId)) {
          continue;
        }

        seen.add(target.noteId);
        next.push(target);
      }

      desired = next.map((target) => target.noteId);
      windowSize = next.length;
      diagnostics.windowChanged(windowSize);

      pending = next.filter(
        (target) =>
          !completed.has(target.noteId) &&
          !requests.has(target.noteId) &&
          !reserved.has(target.noteId),
      );

      // Бюджет мог быть сброшен вызывающим (возврат в `AUTHENTICATED` после
      // `DEGRADED`, AC3): тогда остановка снимается и очередь продолжает работу.
      // Тот же сброс нужен после `budgetExhausted` (E2-S6, AC6): флаг снимает
      // foreground, а окно выставляет его повторно при следующем превышении.
      if (
        stoppedReason === 'budget' &&
        options.budget.canStart() &&
        options.isBudgetExhausted?.() !== true
      ) {
        stoppedReason = null;
        diagnostics.stopped(null);
      }

      void pump();
    },

    setPaused,

    cancel,

    dispose(): void {
      stopListening?.remove?.();
      cancel();
    },

    getSnapshot(): PrefetchQueueSnapshot {
      return {
        windowSize,
        pending: pending.map((target) => target.noteId),
        inFlight: Array.from(requests.keys()),
        completed: Array.from(completed),
        paused,
        cancelled,
        stoppedReason,
      };
    },

    drain(): Promise<void> {
      if (isIdle()) {
        return Promise.resolve();
      }

      return new Promise<void>((resolve) => {
        idleWaiters.add(resolve);
      });
    },
  };
}

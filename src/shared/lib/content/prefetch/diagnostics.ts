/**
 * Счётчики prefetch для диагностики и замеров (E2-S5, AC8).
 *
 * Зачем. AC8 требует чисел, полученных прогоном, а не оценённых, и на устройстве
 * те же счётчики должны быть видны в debug-маршруте `/dev-content`. Считать их
 * «по месту» в экране нельзя: экран не импортирует движок (AD-50), а движок не
 * должен знать, что кто-то хочет их показать. Поэтому счётчики — отдельный
 * объект, в который пишет очередь и из которого читает диагностика.
 *
 * Чего здесь нет: ни байтов контента, ни `noteId`, ни токенов (AD-39). Только
 * агрегаты: сколько запросов, сколько из них `304`, сколько применено, сколько
 * байт скачано, какой был максимум параллельности, где остановились.
 */

/** Снимок счётчиков: стабильный объект для UI и тестов (AC8). */
export interface PrefetchDiagnosticsSnapshot {
  /** Сколько запросов контента стартовало (включая `304`). */
  readonly requests: number;
  /** Из них `304`: тело не читалось, контент не применялся (AC5). */
  readonly notModified: number;
  /** Из них `200`, применённых к снапшоту. */
  readonly applied: number;
  /** `404`/`409` и guard'ы схемы/generation: заметка помечена недоступной. */
  readonly unavailable: number;
  /** Ответ отвергнут контентным слоем (крупнее лимита, битое тело). */
  readonly rejected: number;
  /** Отказ сети/контракта после ретраев. */
  readonly failed: number;
  /** Запрос прерван отменой области или паузой. */
  readonly aborted: number;
  /** Скачано байт `update` за сессию (не base64). */
  readonly downloadedBytes: number;
  /** Запросов в полёте сейчас. */
  readonly inFlight: number;
  /** Максимум одновременных запросов за сессию (AC2: не больше 2). */
  readonly maxInFlight: number;
  /** Размер текущего окна, id (AC1). */
  readonly windowSize: number;
  /** Очередь на паузе (AC7). */
  readonly paused: boolean;
  /** Почему очередь остановилась; `null` — работает или доработала окно. */
  readonly stoppedReason: 'budget' | 'cancelled' | null;
  /** Скачано байт по счётчику бюджета сессии (AC3). */
  readonly sessionBytes: number;
  /** Предел бюджета сессии, байт (AC3). */
  readonly sessionBudgetBytes: number;
  /**
   * Занято контентом на устройстве, байт (E2-S6, AC1).
   *
   * Это бюджет устройства (`CONTENT_BUDGET_BYTES`, 64 MiB), а не сессии: число
   * приходит из учёта по `length(state)` и обновляется там, где вытеснение
   * принимает решение. Панель не считает его сама — экран не читает базу (AD-50).
   */
  readonly contentBytes: number;
  /** Число строк снапшота: сколько заметок держат контент (AC9). */
  readonly snapshotRows: number;
  /** Предел бюджета устройства, байт (AD-55). */
  readonly contentBudgetBytes: number;
  /** Сколько заметок вытеснило последнее вытеснение; `null` — его ещё не было. */
  readonly lastEvictedNotes: number | null;
  /** Бюджет исчерпан, кандидатов нет: prefetch стоит до foreground (AC6). */
  readonly budgetExhausted: boolean;
}

/** Писатель счётчиков: методы вызывает только очередь и хук. */
export interface PrefetchDiagnostics {
  getSnapshot(): PrefetchDiagnosticsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Запрос стартовал: счётчик и параллельность. */
  requestStarted(): void;
  /** Запрос завершился любым исходом: параллельность уменьшается. */
  requestFinished(): void;
  /** Исход запроса; `bytes` учитывается только для применённого контента. */
  outcome(kind: 'not-modified' | 'applied' | 'unavailable' | 'rejected' | 'failed' | 'aborted', bytes?: number): void;
  /** Размер окна изменился. */
  windowChanged(size: number): void;
  /** Пауза/возобновление. */
  pausedChanged(paused: boolean): void;
  /** Остановка очереди: бюджет или отмена. */
  stopped(reason: 'budget' | 'cancelled' | null): void;
  /** Зеркало бюджета сессии для снимка. */
  session(spentBytes: number, budgetBytes: number): void;
  /** Зеркало бюджета устройства и последнего вытеснения (E2-S6, AC9). */
  contentBudget(snapshot: ContentBudgetDiagnostics): void;
  /** Полный сброс: новая область (монтаж экрана) или logout. */
  reset(): void;
}

function emptySnapshot(): PrefetchDiagnosticsSnapshot {
  return {
    requests: 0,
    notModified: 0,
    applied: 0,
    unavailable: 0,
    rejected: 0,
    failed: 0,
    aborted: 0,
    downloadedBytes: 0,
    inFlight: 0,
    maxInFlight: 0,
    windowSize: 0,
    paused: false,
    stoppedReason: null,
    sessionBytes: 0,
    sessionBudgetBytes: 0,
    contentBytes: 0,
    snapshotRows: 0,
    contentBudgetBytes: 0,
    lastEvictedNotes: null,
    budgetExhausted: false,
  };
}

/**
 * Зеркало бюджета устройства для снимка (E2-S6, AC9).
 *
 * Отдельный тип, а не параметры по месту: вытеснение публикует все числа одним
 * присваиванием, иначе панель могла бы показать байты одного прохода вместе с
 * результатом другого.
 */
export interface ContentBudgetDiagnostics {
  readonly bytes: number;
  readonly snapshotRows: number;
  readonly budgetBytes: number;
  readonly evictedNotes: number | null;
  readonly exhausted: boolean;
}

/** Создаёт независимый набор счётчиков (у тестов — свой, у приложения — общий). */
export function createPrefetchDiagnostics(): PrefetchDiagnostics {
  const listeners = new Set<() => void>();
  let snapshot: PrefetchDiagnosticsSnapshot = emptySnapshot();

  function emit(next: PrefetchDiagnosticsSnapshot): void {
    snapshot = next;

    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  return {
    getSnapshot: () => snapshot,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    requestStarted(): void {
      const inFlight = snapshot.inFlight + 1;

      emit({
        ...snapshot,
        requests: snapshot.requests + 1,
        inFlight,
        maxInFlight: Math.max(snapshot.maxInFlight, inFlight),
      });
    },

    requestFinished(): void {
      emit({ ...snapshot, inFlight: Math.max(0, snapshot.inFlight - 1) });
    },

    outcome(kind, bytes = 0): void {
      const downloadedBytes =
        kind === 'applied' && Number.isFinite(bytes) && bytes > 0
          ? snapshot.downloadedBytes + bytes
          : snapshot.downloadedBytes;

      emit({
        ...snapshot,
        downloadedBytes,
        notModified: snapshot.notModified + (kind === 'not-modified' ? 1 : 0),
        applied: snapshot.applied + (kind === 'applied' ? 1 : 0),
        unavailable: snapshot.unavailable + (kind === 'unavailable' ? 1 : 0),
        rejected: snapshot.rejected + (kind === 'rejected' ? 1 : 0),
        failed: snapshot.failed + (kind === 'failed' ? 1 : 0),
        aborted: snapshot.aborted + (kind === 'aborted' ? 1 : 0),
      });
    },

    windowChanged(size: number): void {
      emit({ ...snapshot, windowSize: size });
    },

    pausedChanged(paused: boolean): void {
      emit({ ...snapshot, paused });
    },

    stopped(reason: 'budget' | 'cancelled' | null): void {
      emit({ ...snapshot, stoppedReason: reason });
    },

    session(spentBytes: number, budgetBytes: number): void {
      emit({ ...snapshot, sessionBytes: spentBytes, sessionBudgetBytes: budgetBytes });
    },

    contentBudget(next: ContentBudgetDiagnostics): void {
      emit({
        ...snapshot,
        contentBytes: next.bytes,
        snapshotRows: next.snapshotRows,
        contentBudgetBytes: next.budgetBytes,
        lastEvictedNotes: next.evictedNotes ?? snapshot.lastEvictedNotes,
        budgetExhausted: next.exhausted,
      });
    },

    reset(): void {
      emit(emptySnapshot());
    },
  };
}

/**
 * Счётчики процесса — то, что читает `/dev-content` (AC8).
 *
 * Один экземпляр на процесс, как открытие базы и писатель заголовка: диагностика
 * должна показывать то, что реально произошло с приложением, а не с одним
 * экраном.
 */
const processDiagnostics = createPrefetchDiagnostics();

/** Счётчики процесса для debug-маршрута и тестов (AC8). */
export function getContentDiagnostics(): PrefetchDiagnostics {
  return processDiagnostics;
}

/** Сбрасывает счётчики процесса (logout/новая сессия, тесты). */
export function resetContentDiagnostics(): void {
  processDiagnostics.reset();
}

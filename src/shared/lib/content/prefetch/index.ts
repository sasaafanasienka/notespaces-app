/**
 * Публичная поверхность prefetch внутри движка контента (E2-S5; AD-54).
 *
 * Наружу (через `shared/lib/content`) уходят только окно, очередь, лимитер,
 * бюджет сессии, адаптер `AppState` и счётчики. Внутренние детали — как очередь
 * хранит ожидание, как считает `pending` — остаются здесь: у них нет потребителя
 * вне движка, а второй способ запустить запрос контента означал бы второго
 * владельца порядка и лимитов (AD-54).
 */

export {
  isAppStatePaused,
  type AppStateChangeListener,
  type AppStateLike,
} from './appState';
export {
  createPrefetchDiagnostics,
  getContentDiagnostics,
  resetContentDiagnostics,
  type PrefetchDiagnostics,
  type PrefetchDiagnosticsSnapshot,
} from './diagnostics';
export {
  createPrefetchQueue,
  resolveConcurrency,
  toPrefetchFailureResult,
  type PrefetchLoadResult,
  type PrefetchLoader,
  type PrefetchQueue,
  type PrefetchQueueOptions,
  type PrefetchQueueSnapshot,
  type PrefetchTarget,
} from './queue';
export {
  createRateLimiter,
  type RateLimiter,
  type RateLimiterOptions,
  type RateLimiterSleep,
} from './rateLimiter';
export {
  createSessionBudget,
  getSessionBudget,
  setSessionBudget,
  type SessionBudget,
  type SessionBudgetOptions,
  type SessionBudgetSnapshot,
} from './sessionBudget';
export {
  computePrefetchWindow,
  type PrefetchWindowInput,
  type PrefetchWindowRow,
} from './window';

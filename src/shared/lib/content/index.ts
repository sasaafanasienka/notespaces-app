/**
 * Публичный API контентного слоя (AD-50).
 *
 * Наружу уходит ровно то, что нужно читающему слою и wipe сессии:
 * - `loadNoteContent` — скачать, применить, сохранить снапшот, пересчитать
 *   заголовок;
 * - `readNoteContentState` — состояние контента строки без сети (`loaded` /
 *   `missing` / `unavailable`, AC7);
 * - `resetContentAvailability` — забыть отметки недоступности при полном wipe
 *   (AD-37);
 * - `ContentError` — типизированный отказ контентного слоя (AD-38).
 *
 * Чего здесь нет и почему: кодек, схема документа, репозиторий снапшота и
 * писатель заголовка — внутренние детали движка. Если бы `entities` могла звать
 * `writeSnapshot` или `decodeBase64` напрямую, у контента появился бы второй
 * владелец, а вместе с ним — второй способ обойти guard'ы generation/schema
 * (AD-35, AD-43). Окно prefetch (E2-S5) и бюджет (E2-S6) добавляются сюда же,
 * а не отдельными срезами (AD-54, AD-55).
 */

export {
  ContentError,
  fetchNoteContent,
  loadNoteContent,
  type ContentErrorCode,
  type FetchNoteContentInput,
  type LoadNoteContentInput,
  type LoadNoteContentOptions,
  type NoteContentClient,
  type NoteContentFetchResult,
  type NoteContentLoadResult,
} from './bootstrap';
export {
  clearContentUnavailable,
  markContentUnavailable,
  readContentUnavailableReason,
  readNoteContentState,
  resetContentAvailability,
  resolveContentState,
  type NoteContentState,
  type NoteContentUnavailableReason,
} from './state';
export {
  computePrefetchWindow,
  createPrefetchQueue,
  createPrefetchDiagnostics,
  createRateLimiter,
  createSessionBudget,
  getSessionBudget,
  setSessionBudget,
  getContentDiagnostics,
  isAppStatePaused,
  resetContentDiagnostics,
  resolveConcurrency,
  type AppStateLike,
  type PrefetchDiagnostics,
  type PrefetchDiagnosticsSnapshot,
  type PrefetchLoadResult,
  type PrefetchLoader,
  type PrefetchQueue,
  type PrefetchQueueOptions,
  type PrefetchQueueSnapshot,
  type PrefetchTarget,
  type PrefetchWindowInput,
  type PrefetchWindowRow,
  type RateLimiter,
  type RateLimiterOptions,
  type SessionBudget,
  type SessionBudgetOptions,
  type SessionBudgetSnapshot,
} from './prefetch';
export {
  setTitleWriter,
  subscribeTitleWrites,
  type TitleWriteListener,
  type TitleWriter,
} from './title/titleWriter';

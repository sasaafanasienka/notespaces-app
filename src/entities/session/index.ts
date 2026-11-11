/**
 * Публичный API среза `entities/session` (AD-50, AC11).
 *
 * Наружу — только чтение состояния и действия над сессией. Движок
 * (`shared/lib/session`) остаётся внутренним: `pages` видят состояние через
 * этот срез, а не через `shared/lib` (Steiger `local/pages-no-shared-lib`).
 */

export { sessionActions, useSession, useSessionBootstrap, useSessionStatus } from './model/useSession';
export type { SessionState, SessionView } from './model/types';
export { SessionNotice } from './ui/SessionNotice';

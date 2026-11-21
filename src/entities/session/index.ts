/**
 * Публичный API среза `entities/session` (AD-50, AC11).
 *
 * Наружу — только чтение состояния и действия над сессией. Движок
 * (`shared/lib/session`) остаётся внутренним: `pages` видят состояние через
 * этот срез, а не через `shared/lib` (Steiger `local/pages-no-shared-lib`).
 *
 * `sessionAuth` (E2-S3) — та же граница для сетевых движков: им нужен токен,
 * single-flight refresh и поколение, но не снимок состояния. Страница
 * передаёт этот объект в `usePersonalWorkspace` аргументом, поэтому
 * `entities/workspace` не импортирует `entities/session` (AD-50).
 */

export { sessionActions, useSession, useSessionBootstrap, useSessionStatus } from './model/useSession';
export { sessionAuth } from './model/sessionAuth';
export type { SessionAuth, SessionState, SessionView } from './model/types';
export { SessionNotice } from './ui/SessionNotice';

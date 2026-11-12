/**
 * Публичный API среза `entities/workspace` (E2-S3, AC5; AD-50).
 *
 * Наружу — только чтение активного workspace и его типы. Движок проекции
 * (`shared/lib/sync`) остаётся внутренним: страница не имеет права импортировать
 * `shared/lib` (Steiger `local/pages-no-shared-lib`), а второй точки чтения
 * workspace в приложении быть не должно (AD-41).
 *
 * `useActiveWorkspace` — реальный потребитель среза: `src/pages/notes-list`
 * берёт из него `workspaceId` и `revision`, а состояние сессии и доступ к токену
 * передаёт аргументами (композиция на слое выше, AD-50).
 */

export {
  createInitialActiveWorkspaceView,
  isProjectionEnabled,
  PROJECTION_ENABLED_SESSION_STATE,
  shouldResetProjection,
  toActiveWorkspaceView,
} from './model/activeWorkspaceState';
export type { ToActiveWorkspaceViewInput } from './model/activeWorkspaceState';
export { getProjectionRefresher, resetProjectionRefresher } from './model/projection';
export { useActiveWorkspace } from './model/useActiveWorkspace';
export type {
  ActiveWorkspaceAuth,
  ActiveWorkspaceResult,
  ActiveWorkspaceStatus,
  ActiveWorkspaceView,
  UseActiveWorkspaceOptions,
} from './model/types';

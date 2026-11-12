/**
 * Публичный API движка проекции (E2-S3, AD-50).
 *
 * Наружу — только то, что нужно читающему слою: функции резолва и выгрузки,
 * фабрика движка и её типы. Внутренние предохранители (`assertSameEpoch`,
 * разбор отказов) остаются внутри: подписаться на них снаружи нельзя, иначе
 * `entities/workspace` начнёт зависеть от устройства движка, а не от его
 * контракта.
 *
 * Сессии здесь нет и быть не может: `shared/lib/sync` не импортирует
 * `shared/lib/session` (кросс-импорт между срезами одного слоя запрещён), а
 * получает поколение и разрешение на запуск аргументами.
 */

export {
  createProjectionRefresher,
  INITIAL_PROJECTION_SNAPSHOT,
  PROJECTION_MAX_PAGES,
  resolvePersonalWorkspace,
  selectPersonalWorkspace,
  toNoteInput,
  WORKSPACE_ERROR_CODES,
  WorkspaceResolutionError,
  type AppStateChangeListener,
  type AppStateLike,
  type ProjectionClient,
  type ProjectionPhase,
  type ProjectionRefreshInput,
  type ProjectionRefresher,
  type ProjectionRefresherOptions,
  type ProjectionSnapshot,
  type WorkspaceErrorCode,
  type WorkspaceSource,
} from './projection';

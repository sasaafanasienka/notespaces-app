/**
 * Публичный API движка синхронизации (E2-S3, E6-S3; AD-50).
 *
 * Наружу — только то, что нужно читающему и отправляющему слою: функции резолва
 * и выгрузки проекции, фабрика движка проекции, движок push (`runPush`,
 * `createPushRunner`) и их типы. Внутренние предохранители (`assertSameEpoch`,
 * разбор отказов) остаются внутри: подписаться на них снаружи нельзя, иначе
 * `entities/workspace` начнёт зависеть от устройства движка, а не от его
 * контракта.
 *
 * Сессии здесь нет и быть не может: `shared/lib/sync` не импортирует
 * `shared/lib/session` (кросс-импорт между срезами одного слоя запрещён), а
 * получает поколение и разрешение на запуск аргументами. Поэтому же push не
 * знает о realtime и Yjs — порядок шагов выстраивает оркестратор (S7).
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

export {
  createPushRunner,
  PUSH_ERROR_CODES,
  PushError,
  runPush,
  type PushClient,
  type PushCommandEvent,
  type PushErrorCode,
  type PushOutcome,
  type PushPorts,
  type PushRunResult,
  type PushRunner,
} from './push';

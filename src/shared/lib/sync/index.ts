/**
 * Публичный API движка синхронизации (E2-S3, E6-S3, E6-S4; AD-50).
 *
 * Наружу — только то, что нужно читающему и отправляющему слою: функции резолва
 * и выгрузки проекции, фабрика движка проекции, движок push (`runPush`,
 * `createPushRunner`) и pull (`pullPages`, `createPullRunner`) вместе с их
 * состояниями и типами. Внутренние предохранители (`assertSameEpoch`, разбор
 * отказов, SQL `sync_state`) остаются внутри: подписаться на них снаружи нельзя,
 * иначе `entities/workspace` начнёт зависеть от устройства движка, а не от его
 * контракта.
 *
 * Сессии здесь нет и быть не может: `shared/lib/sync` не импортирует
 * `shared/lib/session` (кросс-импорт между срезами одного слоя запрещён), а
 * получает поколение, личность и разрешение на запуск аргументами. Pull не знает
 * о Yjs и о порядке шагов сессии; единственная точка, которая зовёт realtime, —
 * барьер авторизации (`purge.ts`), потому что шаг 2 AD-32 требует закрыть сокеты
 * workspace до первого `DELETE`, а реестр сокетов принадлежит realtime.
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

export {
  applyNoteUpsert,
  applyPageInTransaction,
  applyTombstoneChange,
  CHANGES_ERROR_CODES,
  ChangesError,
  classifyChange,
  classifyPage,
  type ChangeClass,
  type ChangesErrorCode,
  type PageApplyInput,
  type PageApplyResult,
  type PagePlan,
} from './changes';

export {
  EMPTY_SYNC_STATE,
  readSyncState,
  resetCursorInTransaction,
  SYNC_STATE_ERROR_CODES,
  SyncStateError,
  writeSyncStateInTransaction,
  type SyncState,
  type SyncStateErrorCode,
  type SyncStateWrite,
} from './state';

export {
  applyAccessRevoked,
  applyAccessRevokedInTransaction,
  deleteAccessRevocationsInTransaction,
  PURGE_STEPS,
  readAccessRevocations,
  type AccessRevocation,
  type AccessRevokedInput,
  type AccessRevokedOutcome,
  type PurgeCounts,
  type PurgeStep,
} from './purge';

export {
  createPullRunner,
  PULL_ERROR_CODES,
  PULL_MAX_PAGES,
  PULL_MAX_SNAPSHOT_RESTARTS,
  PullError,
  pullPages,
  type PullClient,
  type PullErrorCode,
  type PullPageEvent,
  type PullPorts,
  type PullRunResult,
  type PullRunner,
} from './pull';

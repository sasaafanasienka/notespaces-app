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
 * Сессии здесь долго не было, потому что `shared/lib/sync` не импортирует
 * `shared/lib/session` (кросс-импорт между срезами одного слоя запрещён) и
 * получает поколение, личность и разрешение на запуск аргументами. С E6-S7
 * сессия живёт здесь же — как движок (`session.ts`), который собирается
 * портами: push/pull приходят раннерами, база — драйвером, тикеты, обмен DV и
 * компакция — портами. Движок по-прежнему не знает о Yjs и о том, как выдан
 * тикет; realtime зовёт только барьер авторизации (`purge.ts`, шаг 2 AD-32) и
 * предикат `AppState` для триггеров (`triggers.ts`) — оба без сокетов и без
 * состояния движка.
 */

/*
 * Жизненный цикл заметки (E6-S8; AD-19, AD-24, AD-28, AD-46).
 *
 * Наружу — ровно три команды, чтение намерения обратно для списка, две локальные
 * операции AD-46 и типизация `409`/`410`. Ни `payload_json`, ни SQL, ни `Y.Doc`
 * здесь нет: `entities/note` получает строки списка и флаги, а не очередь.
 */
export {
  applyRejectedNoteCommands,
  classifyNoteCommandFailure,
  continueLegacyDraftNote,
  createNote,
  CREATED_NOTE_GENERATION,
  CREATED_NOTE_TYPE,
  deleteNote,
  listDrafts,
  listPendingDeleteIds,
  purgeNote,
  purgeNoteInTransaction,
  readDraftNote,
  restoreNote,
  type CreateNoteInput,
  type CreateNoteResult,
  type DeleteNoteInput,
  type DraftNoteView,
  type NoteCommandFailureKind,
  type NoteDraft,
  type RestoreNoteInput,
} from './notes';

/*
 * Копия локальной версии при конфликте (E11-S7, AD-58).
 */
export {
  createDraftCopy,
  type CreateDraftCopyInput,
  type CreateDraftCopyResult,
} from './draftCopy';

/*
 * Команды расписания (E7-S3; AD-21, AD-29, AD-49). Наружу — постановка,
 * удаление и чтение намерения для экрана; ни SQL, ни `payload_json`, ни проекции
 * здесь нет: `schedules` по-прежнему пишет только подтверждение сервера.
 */
export {
  assertScheduleValue,
  deleteSchedule,
  putSchedule,
  readScheduleIntent,
  RECURRENCE_FREQUENCIES,
  RECURRENCE_WEEKDAYS,
  SCHEDULE_DATE_PATTERN,
  SCHEDULE_ERROR_CODES,
  SCHEDULE_VALUE_LIMITS,
  ScheduleError,
  type DeleteScheduleInput,
  type PutScheduleInput,
  type ScheduleCommandOptions,
  type ScheduleErrorCode,
  type ScheduleIntent,
} from './schedules';

/*
 * Команды occurrence (E7-S4; AD-20, AD-21, AD-29, AD-31, AD-49). Наружу —
 * постановка/пропуск/отметка и чтение намерения для экрана; ни Yjs, ни SQL, ни
 * `payload_json` здесь нет: `occurrences` пишет только подтверждение сервера, а
 * документ читает контентный слой.
 */
export {
  OccurrenceError,
  OCCURRENCE_ERROR_CODES,
  occurrenceProblemCode,
  patchOccurrence,
  readOccurrenceIntent,
  setOccurrenceStatus,
  toggleOccurrenceItem,
  type OccurrenceCommandOptions,
  type OccurrenceErrorCode,
  type OccurrenceIntent,
  type OccurrenceStatus,
  type PatchOccurrenceInput,
  type SetOccurrenceStatusInput,
  type ToggleOccurrenceItemInput,
} from './occurrences';

export {
  createSyncSession,
  failureCodeOf,
  SYNC_MAX_RESTARTS,
  SYNC_SESSION_ERROR_CODES,
  SYNC_SESSION_PHASES,
  SYNC_SESSION_STATES,
  SYNC_SKIP_REASONS,
  SYNC_TRIGGER_REASONS,
  SyncSessionError,
  type SyncDurableStateVector,
  type SyncExchangeStep,
  type SyncPhase,
  type SyncRunCounters,
  type SyncRunResult,
  type SyncSession,
  type SyncSessionErrorCode,
  type SyncSessionPorts,
  type SyncSessionSnapshot,
  type SyncSessionState,
  type SyncSkipReason,
  type SyncTicketFailure,
  type SyncTicketStep,
  type SyncTriggerReason,
} from './session';

export {
  createSyncTriggers,
  LOCAL_COMMIT_KINDS,
  notifyLocalCommit,
  resetLocalCommitListeners,
  subscribeLocalCommit,
  type LocalCommitKind,
  type SyncTriggerOutcome,
  type SyncTriggerSnapshot,
  type SyncTriggers,
  type SyncTriggersPorts,
} from './triggers';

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
  clearActiveEditContext,
  getActiveEditContext,
  resetActiveEditContexts,
  setActiveEditContext,
  subscribeActiveEditContexts,
} from './editContexts';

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
  applyOccurrenceTombstone,
  applyOccurrenceUpsert,
  applyOccurrenceUpsertsInTransaction,
  applyPageInTransaction,
  applyScheduleTombstone,
  applyScheduleUpsert,
  applyTombstoneChange,
  CHANGES_ERROR_CODES,
  ChangesError,
  classifyChange,
  classifyPage,
  type ChangeClass,
  type ChangesErrorCode,
  type OccurrenceWindowApplyInput,
  type OccurrenceWindowApplyResult,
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
  resolveInvalidateVolume,
  type AccessRevocation,
  type AccessRevokedInput,
  type AccessRevokedOutcome,
  type PurgeCounts,
  type PurgeStep,
  type PurgeVolume,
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

/*
 * Конфликты metadata (E6-S6). Наружу — чтение сохранённого конфликта, проверка
 * «можно ли разрешить» и одна резолюция новой командой; типы состояния нужны
 * `entities/note`, чтобы экран получал публичный снимок, а не строки outbox.
 */
export {
  canResolveConflict,
  CONFLICT_RESOLUTION_BLOCKED_REASONS,
  formatProblemCode,
  listConflictedEntities,
  parseMetadataConflict,
  readConflict,
  readEntitySyncStates,
  resolveWithCurrentVersion,
  SYNC_CONFLICT_ERROR_CODES,
  SyncConflictError,
  type ConflictResolution,
  type ConflictResolutionBlockedReason,
  type ConflictResolutionGate,
  type ConflictResolvedEvent,
  type EntitySyncConflict,
  type EntitySyncPending,
  type EntitySyncState,
  type EntitySyncUnsaved,
  type ReadEntitySyncStatesOptions,
  type ResolveConflictOptions,
  type SyncConflictErrorCode,
} from './conflicts';

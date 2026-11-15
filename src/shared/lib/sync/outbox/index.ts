/**
 * Публичный API среза `outbox` (E6-S2, AD-29, AD-50).
 *
 * Наружу уходят ровно два вида сущностей: словарь очереди (`types.ts`) и пять
 * операций над ней — постановка, коалесценция, батч, чтение и переходы
 * состояний. Ни одного SQL-текста в этом файле нет: потребитель (S3, S6, S8)
 * вызывает операции и не собирает запросы сам, иначе «единственные `UPDATE
 * outbox`» перестали бы быть правдой в тот же день, когда появился бы второй
 * потребитель.
 *
 * Почему срез не вливается в `shared/lib/sync/index.ts`. Там публичный API
 * движка проекции; очередь намерения — отдельный движок со своей схемой и своими
 * инвариантами. Слить их значило бы дать `entities/*` доступ к SQL очереди через
 * уже существующий импорт проекции, а AD-50 держит границу «экран знает только
 * публичные API сущностей».
 */

export {
  canonicalJson,
} from './canonicalJson';

export {
  assertDerivedColumns,
  bumpAttempts,
  insertCommand,
  insertCommandInTransaction,
  listByEntity,
  listByStates,
  listUnfinished,
  markApplied,
  markInFlight,
  markParked,
  markPending,
  markPendingBatch,
  markRejected,
  markResolved,
  markResolvedInTransaction,
  readCommand,
  readCommandInTransaction,
  recoverInFlight,
  rejectWithDependents,
  replaceUnsentForEntityInTransaction,
  type RejectCascadeResult,
} from './repository';

export {
  assertCommandAllowed,
  buildOutboxCommand,
  enqueueCommand,
  toSyncCommand,
} from './enqueue';

export {
  coalesceCommand,
  cancelUnsentScheduleIntent,
  type CoalesceResult,
} from './coalesce';

export {
  nextBatch,
  SYNC_PUSH_BATCH_LIMIT,
} from './batch';

export {
  commandBranch,
  commandBranchOfType,
  commandTypesInBranch,
  COMMAND_BRANCHES,
  COMMAND_BRANCH_VALUES,
  deriveEntityId,
  isScheduleCommandType,
  OUTBOX_ERROR_CODES,
  OUTBOX_STATE,
  OUTBOX_STATES,
  OutboxError,
  SCHEDULE_COMMAND_TYPES,
  SUPPORTED_OUTBOX_TYPES,
  TERMINAL_OUTBOX_STATES,
  type CommandBranch,
  type CreateNoteCommand,
  type CreateNoteEnqueueInput,
  type DeleteNoteCommand,
  type DeleteNoteEnqueueInput,
  type DeleteScheduleCommand,
  type DeleteScheduleEnqueueInput,
  type EnqueueCommandInput,
  type OutboxBatch,
  type OutboxCommand,
  type OutboxCommandIdSource,
  type OutboxErrorCode,
  type OutboxState,
  type OutboxSyncCommand,
  type OccurrenceMutableFields,
  type PatchOccurrenceCommand,
  type PatchOccurrenceEnqueueInput,
  type PutScheduleCommand,
  type PutScheduleEnqueueInput,
  type PutScheduleValue,
  type RestoreNoteCommand,
  type RestoreNoteEnqueueInput,
  type ScheduleCommandType,
  type SupportedOutboxType,
} from './types';

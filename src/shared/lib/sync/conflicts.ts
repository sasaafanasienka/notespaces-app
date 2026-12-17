/**
 * Конфликты metadata: чтение, проверка и резолюция новой командой (E6-S6; AD-8,
 * AD-29, AD-31, AD-38).
 *
 * Что здесь есть. Чтение сохранённого `MetadataConflict` **как есть** (без
 * переименований и нормализации), проверка «можно ли разрешить» и одна операция
 * резолюции: `PARKED → RESOLVED`, удаление неотправленных строк сущности и
 * вставка **новой** команды против `currentVersion` — всё в одной эксклюзивной
 * транзакции.
 *
 * Чего здесь нет и почему:
 * - **правки `payload_json`.** Резолюция выражает намерение заново: новые байты и
 *   новый ULID (AD-29). Изменение `baseVersion` в сохранённой строке сделало бы
 *   ретрай другой командой под тем же `commandId`.
 * - **автоматики.** Ни last-write-wins, ни «взять remote», ни таймера: резолюция
 *   существует только как явное действие пользователя (AD-8, AD-31). Поэтому
 *   единственный вход — `resolveWithCurrentVersion` по `commandId`.
 * - **своего SQL.** Все чтения и записи идут через публичный API среза `outbox`:
 *   «единственные `UPDATE outbox`» остаются правдой и здесь. Проверяется сканом в
 *   `conflicts.test.ts`, а не обещанием.
 * - **второй колонки под `problem`.** Код отказа `REJECTED` приходит из результата
 *   прогона push (`PushOutcome.code`) картой `commandId → code`; в базе его нет, и
 *   выдумывать его из `detail` запрещено (AD-38). Неизвестное значение
 *   нормализуется в `UNSUPPORTED`, а не в «ближайший похожий код».
 */

import {
  isProblemCode,
  type MetadataConflict,
  type ProblemCodeValue,
} from '../../api';
import { createUlid } from '../core/ulid';
import { readOccurrence, type SqlDriver } from '../storage';
import { notifyLocalCommit } from './localCommits';
import {
  assertCommandAllowed,
  buildOutboxCommand,
  commandBranchOfType,
  insertCommandInTransaction,
  listByStates,
  markResolvedInTransaction,
  OUTBOX_ERROR_CODES,
  OUTBOX_STATE,
  OutboxError,
  readCommandInTransaction,
  replaceUnsentForEntityInTransaction,
  type EnqueueCommandInput,
  type OutboxCommand,
  type OutboxState,
  type SupportedOutboxType,
} from './outbox';
import { assertNoteFence } from './outbox/enqueue';
import { parseOccurrenceCommand } from './outbox/occurrencePayload';
import { parseScheduleCommand } from './outbox/schedulePayload';

/** Коды типизированных отказов конфликтного среза (AD-38). */
export const SYNC_CONFLICT_ERROR_CODES = {
  /** `conflict_json` не соответствует `MetadataConflict` контракта. */
  invalidConflict: 'CONFLICT_INVALID',
  /** Строка не в `PARKED`: разрешать нечего. */
  notParked: 'CONFLICT_NOT_PARKED',
  /** Резолюция этого конфликта не предусмотрена (например, `CREATE_NOTE`). */
  resolutionBlocked: 'CONFLICT_RESOLUTION_BLOCKED',
} as const;

/** Код типизированного отказа конфликтного среза. */
export type SyncConflictErrorCode =
  (typeof SYNC_CONFLICT_ERROR_CODES)[keyof typeof SYNC_CONFLICT_ERROR_CODES];

/**
 * Типизированный отказ конфликтного среза.
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан различать «конфликт
 * испорчен» (`CONFLICT_INVALID`), «строку уже разрешили» (`CONFLICT_NOT_PARKED`) и
 * «резолюция не предусмотрена» (`CONFLICT_RESOLUTION_BLOCKED`), не разбирая
 * сообщение. В сообщении — имя поля или тип, но никогда значения `base`/`local`/
 * `remote` (AD-39).
 */
export class SyncConflictError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: SyncConflictErrorCode;

  constructor(code: SyncConflictErrorCode, message: string) {
    super(message);
    this.name = 'SyncConflictError';
    this.code = code;
  }
}

/** Причины, по которым резолюция не предлагается (AC4, AC6). */
export const CONFLICT_RESOLUTION_BLOCKED_REASONS = [
  /** `CREATE_NOTE`: идентификатор уже существует на сервере. */
  'CREATE_NOTE',
  /** Строка не `PARKED`: конфликта больше нет. */
  'NOT_PARKED',
  /** Сохранённый конфликт не разбирается — повторять «поверх версии» нечего. */
  'INVALID_CONFLICT',
] as const;

/** Причина недоступности резолюции. */
export type ConflictResolutionBlockedReason =
  (typeof CONFLICT_RESOLUTION_BLOCKED_REASONS)[number];

/** Можно ли разрешить конфликт: либо «да», либо причина отказа. */
export type ConflictResolutionGate =
  | { readonly resolvable: true }
  | {
      readonly resolvable: false;
      readonly reason: ConflictResolutionBlockedReason;
    };

/** Значение поля конфликта ровно в том виде, в каком его прислал сервер. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Разбирает `conflict_json` в `MetadataConflict` контракта (AC1).
 *
 * Проверяется ровно то, что обещает контракт: `entityId` — непустая строка,
 * `currentVersion` — целое ≥ 1, `fields` — непустой массив объектов с `path`,
 * `base`, `local` и `remote`. Ни одно поле не переименовывается, не
 * нормализуется и не отбрасывается: возвращается разобранный объект, а не его
 * пересборка. Неизвестные лишние поля сохраняются (AD-38) — конфликт это ответ
 * сервера, а не наша структура.
 */
export function parseMetadataConflict(conflictJson: string): MetadataConflict {
  let parsed: unknown;

  try {
    parsed = JSON.parse(conflictJson);
  } catch {
    throw new SyncConflictError(
      SYNC_CONFLICT_ERROR_CODES.invalidConflict,
      'conflict_json is not valid JSON',
    );
  }

  if (!isRecord(parsed)) {
    throw new SyncConflictError(
      SYNC_CONFLICT_ERROR_CODES.invalidConflict,
      'conflict_json is not a JSON object',
    );
  }

  const entityId = parsed['entityId'];

  if (typeof entityId !== 'string' || entityId === '') {
    throw new SyncConflictError(
      SYNC_CONFLICT_ERROR_CODES.invalidConflict,
      'conflict_json has no entityId',
    );
  }

  const currentVersion = parsed['currentVersion'];

  if (
    typeof currentVersion !== 'number' ||
    !Number.isInteger(currentVersion) ||
    currentVersion < 1
  ) {
    throw new SyncConflictError(
      SYNC_CONFLICT_ERROR_CODES.invalidConflict,
      'conflict_json currentVersion is not an integer >= 1',
    );
  }

  const fields = parsed['fields'];

  if (!Array.isArray(fields) || fields.length === 0) {
    throw new SyncConflictError(
      SYNC_CONFLICT_ERROR_CODES.invalidConflict,
      'conflict_json fields is not a non-empty array',
    );
  }

  for (const field of fields) {
    if (!isRecord(field) || typeof field['path'] !== 'string') {
      throw new SyncConflictError(
        SYNC_CONFLICT_ERROR_CODES.invalidConflict,
        'conflict_json has a field without path',
      );
    }

    for (const key of ['base', 'local', 'remote'] as const) {
      if (!(key in field)) {
        throw new SyncConflictError(
          SYNC_CONFLICT_ERROR_CODES.invalidConflict,
          `conflict_json has a field without ${key}`,
        );
      }
    }
  }

  return parsed as unknown as MetadataConflict;
}

/**
 * Конфликт сохранённой строки; `null` — строка не паркована (AC1, AC2).
 *
 * `entityId` внутри конфликта сверяется с `entity_id` строки: расхождение значит,
 * что строка испорчена прямым SQL или чужой миграцией, и отправлять по ней
 * резолюцию нельзя.
 */
export function readConflict(command: OutboxCommand): MetadataConflict | null {
  if (command.state !== OUTBOX_STATE.parked || command.conflictJson === null) {
    return null;
  }

  const conflict = parseMetadataConflict(command.conflictJson);

  if (conflict.entityId !== command.entityId) {
    throw new SyncConflictError(
      SYNC_CONFLICT_ERROR_CODES.invalidConflict,
      'conflict_json entityId does not match the command entity',
    );
  }

  return conflict;
}

/**
 * Решает, предлагать ли резолюцию (AC4, AC6).
 *
 * `CREATE_NOTE` не разрешается: у него нет `baseVersion`, а идентификатор уже
 * занят на сервере — повтор «поверх текущей версии» выразить нечем, и смена
 * идентификатора в E6 вне объёма. Это названное ограничение, а не dead-end:
 * причина уходит на экран.
 */
export function canResolveConflict(
  command: OutboxCommand,
  conflict: MetadataConflict | null,
): ConflictResolutionGate {
  if (command.type === 'CREATE_NOTE') {
    return { resolvable: false, reason: 'CREATE_NOTE' };
  }

  if (command.state !== OUTBOX_STATE.parked) {
    return { resolvable: false, reason: 'NOT_PARKED' };
  }

  if (conflict === null) {
    return { resolvable: false, reason: 'INVALID_CONFLICT' };
  }

  return { resolvable: true };
}

/**
 * Намерение резолюции: та же команда и та же сущность, но против `currentVersion`.
 *
 * Для расписания «прежнее намерение» — это сохранённое значение `schedule`
 * (`PUT_SCHEDULE`) либо сам факт удаления (`DELETE_SCHEDULE`): байты берутся из
 * сохранённой строки, а не собираются заново из состояния экрана. `baseSchedule`
 * не подменяется ответом сервера: резолюция выражает то же намерение против
 * версии, а не «принять remote» (AD-8, AD-31). Для occurrence «прежнее намерение»
 * — это сохранённые `base` и `changes` (E7-S4, AC3): карта overlay не
 * пересобирается из проекции, иначе резолюция стала бы новой правкой. Заметки в
 * команде occurrence нет (контракт её не объявляет): fence проверяется отдельно, по
 * проекции. Испорченный payload — типизированный отказ: резолюция без намерения
 * создала бы команду, которой пользователь не делал.
 */
function toResolutionInput(
  command: OutboxCommand,
  baseVersion: number,
): EnqueueCommandInput {
  // Исчерпывающий разбор: новый тип команды обязан появиться здесь явно, а не
  // провалиться в «резолюции нет» (правило движка проверяется сканом в
  // `changes.test.ts`, а отсутствие ветки-перехватчика — в `conflicts.test.ts`).
  switch (command.type) {
    case 'DELETE_NOTE':
      return { type: 'DELETE_NOTE', noteId: command.entityId, baseVersion };
    case 'RESTORE_NOTE':
      return { type: 'RESTORE_NOTE', noteId: command.entityId, baseVersion };
    case 'PUT_SCHEDULE': {
      const intent = readScheduleIntentPayload(command);

      return {
        type: 'PUT_SCHEDULE',
        noteId: command.entityId,
        noteBaseVersion: baseVersion,
        baseSchedule: intent.baseSchedule,
        schedule: intent.schedule,
      };
    }
    case 'DELETE_SCHEDULE':
      return {
        type: 'DELETE_SCHEDULE',
        noteId: command.entityId,
        noteBaseVersion: baseVersion,
      };
    case 'PATCH_OCCURRENCE': {
      const intent = readOccurrenceIntentPayload(command);

      return {
        type: 'PATCH_OCCURRENCE',
        occurrenceId: command.entityId,
        baseVersion,
        base: intent.base,
        changes: intent.changes,
      };
    }
    case 'CREATE_NOTE':
      throw new SyncConflictError(
        SYNC_CONFLICT_ERROR_CODES.resolutionBlocked,
        'CREATE_NOTE cannot be resolved against a version',
      );
  }
}

/**
 * Прежнее намерение расписания из сохранённой строки (E7-S3, AC5).
 *
 * Разбор — тот же, что у очереди (`parseScheduleCommand`): второго чтения
 * `payload_json` нет. Строка не `PUT_SCHEDULE` или испорчена — `CONFLICT_INVALID`:
 * строить резолюцию из догадки запрещено (AD-38).
 */
function readScheduleIntentPayload(
  command: OutboxCommand,
): Extract<ReturnType<typeof parseScheduleCommand>, { readonly kind: 'put' }> {
  let parsed: ReturnType<typeof parseScheduleCommand>;

  try {
    parsed = parseScheduleCommand(command.payloadJson);
  } catch (error) {
    if (error instanceof OutboxError && error.code === OUTBOX_ERROR_CODES.invalidCommand) {
      throw new SyncConflictError(
        SYNC_CONFLICT_ERROR_CODES.invalidConflict,
        'stored schedule command is not readable',
      );
    }

    throw error;
  }

  if (parsed === null || parsed.kind !== 'put') {
    throw new SyncConflictError(
      SYNC_CONFLICT_ERROR_CODES.invalidConflict,
      'stored command is not a PUT_SCHEDULE intent',
    );
  }

  return parsed;
}

/**
 * Прежнее намерение occurrence из сохранённой строки (E7-S4, AC3).
 *
 * Разбор — тот же, что у движка (`parseOccurrenceCommand`): второго чтения
 * `payload_json` нет. Строка не `PATCH_OCCURRENCE` или испорчена —
 * `CONFLICT_INVALID`: строить резолюцию из догадки запрещено (AD-38).
 */
function readOccurrenceIntentPayload(
  command: OutboxCommand,
): NonNullable<ReturnType<typeof parseOccurrenceCommand>> {
  let parsed: ReturnType<typeof parseOccurrenceCommand>;

  try {
    parsed = parseOccurrenceCommand(command.payloadJson);
  } catch (error) {
    if (error instanceof OutboxError && error.code === OUTBOX_ERROR_CODES.invalidCommand) {
      throw new SyncConflictError(
        SYNC_CONFLICT_ERROR_CODES.invalidConflict,
        'stored occurrence command is not readable',
      );
    }

    throw error;
  }

  if (parsed === null) {
    throw new SyncConflictError(
      SYNC_CONFLICT_ERROR_CODES.invalidConflict,
      'stored command is not a PATCH_OCCURRENCE intent',
    );
  }

  return parsed;
}

/** Наблюдаемость резолюции: идентификатор, версия, число полей, тип (AD-39). */
export interface ConflictResolvedEvent {
  readonly entityId: string;
  readonly currentVersion: number;
  readonly fieldCount: number;
  readonly type: SupportedOutboxType;
  /** Сколько неотправленных строк сущности заменено новой командой. */
  readonly replaced: number;
}

/** Параметры резолюции: источник `commandId` и наблюдаемость. */
export interface ResolveConflictOptions {
  /** Новый ULID; инъектируется тестам, чтобы ожидания были побайтовыми. */
  readonly createCommandId?: () => string;
  /** Событие резолюции: только идентификаторы, версия и счётчики (AD-39). */
  readonly onResolved?: (event: ConflictResolvedEvent) => void;
}

/** Итог резолюции: новая команда, конфликт и число заменённых строк. */
export interface ConflictResolution {
  readonly command: OutboxCommand;
  readonly conflict: MetadataConflict;
  readonly replaced: number;
}

/**
 * Разрешает конфликт новой командой против `currentVersion` (AC4, AD-31).
 *
 * Одна эксклюзивная транзакция, порядок внутри неё — часть AC:
 * 1. строка читается в транзакции и обязана быть `PARKED` с разбираемым
 *    конфликтом; иначе — типизированный отказ и ничего не меняется;
 * 2. fence проверяется **до** любой записи (E6-S5): резолюция вставляет команду в
 *    очередь, и обходить запрет отозванного доступа ей нельзя;
 * 3. строка становится `RESOLVED`, неотправленные (`PENDING`/`attempts = 0`) строки
 *    сущности удаляются как заменённые;
 * 4. вставляется новая команда: новый `commandId`, новые байты, `baseVersion` =
 *    `currentVersion`, `PENDING`, `attempts = 0`.
 *
 * Падение любого шага откатывает всё: «парковка снята, а новой команды нет» —
 * состояние, в котором ветка сущности отправилась бы без намерения.
 */
export async function resolveWithCurrentVersion(
  driver: SqlDriver,
  commandId: string,
  options: ResolveConflictOptions = {},
): Promise<ConflictResolution> {
  const createCommandId = options.createCommandId;

  const resolved = await driver.withExclusiveTransaction(async (tx) => {
    const command = await readCommandInTransaction(tx, commandId);

    if (command === null) {
      throw new SyncConflictError(
        SYNC_CONFLICT_ERROR_CODES.notParked,
        'conflict command does not exist',
      );
    }

    const conflict = readConflict(command);
    const gate = canResolveConflict(command, conflict);

    if (!gate.resolvable) {
      throw new SyncConflictError(
        SYNC_CONFLICT_ERROR_CODES.resolutionBlocked,
        `resolution is blocked: ${gate.reason}`,
      );
    }

    if (conflict === null) {
      // Недостижимо: `canResolveConflict` уже ответил «нельзя». Проверка нужна
      // только сужению типа.
      throw new SyncConflictError(
        SYNC_CONFLICT_ERROR_CODES.invalidConflict,
        'conflict is missing',
      );
    }

    // Новый идентификатор — снаружи транзакции не читается, поэтому генератор
    // вызывается здесь, внутри неё.
    const input = toResolutionInput(command, conflict.currentVersion);
    assertCommandAllowed(input);

    // У `PATCH_OCCURRENCE` в payload нет заметки (контракт её не объявляет),
    // поэтому область fence берётся из проекции в этой же транзакции: иначе
    // резолюция вставила бы команду в отозванный workspace (AD-32, E6-S5).
    if (input.type === 'PATCH_OCCURRENCE') {
      const occurrence = await readOccurrence(tx, input.occurrenceId);

      if (occurrence !== null) {
        assertNoteFence(occurrence.noteId);
      }
    }

    const row = buildOutboxCommand(input, (createCommandId ?? createUlid)());
    const marked = await markResolvedInTransaction(tx, commandId);

    if (!marked) {
      throw new SyncConflictError(
        SYNC_CONFLICT_ERROR_CODES.notParked,
        'conflict command is not parkable any more',
      );
    }

    const replaced = await replaceUnsentForEntityInTransaction(
      tx,
      command.entityId,
      commandBranchOfType(command.type),
    );

    await insertCommandInTransaction(tx, row);

    return {
      command: {
        commandId: row.commandId,
        entityId: row.entityId,
        type: row.type,
        payloadJson: row.payloadJson,
        state: row.state,
        attempts: row.attempts,
        conflictJson: row.conflictJson,
      },
      conflict,
      replaced,
    } satisfies ConflictResolution;
  });

  options.onResolved?.({
    entityId: resolved.command.entityId,
    currentVersion: resolved.conflict.currentVersion,
    fieldCount: resolved.conflict.fields.length,
    type: resolved.command.type,
    replaced: resolved.replaced,
  });

  // Резолюция — локальный коммит (E6-S7, AC3): в очереди появилась новая
  // команда, и её должен отправить ближайший прогон, а не «когда-нибудь».
  notifyLocalCommit('outbox');

  return resolved;
}

/** Значения `Problem.code`, которые понимает сборка; всё остальное — `UNSUPPORTED`. */
export function formatProblemCode(value: unknown): ProblemCodeValue {
  return typeof value === 'string' && isProblemCode(value) ? value : 'UNSUPPORTED';
}

/** Опции чтения состояния для экрана. */
export interface ReadEntitySyncStatesOptions {
  /**
   * Код отказа `REJECTED` по `commandId`, из результата прогона push (AD-39).
   *
   * Долговечной колонки под `problem` нет (S3), поэтому карта живёт столько же,
   * сколько результат прогона: после рестарта состояние остаётся «не сохранено»
   * без кода, а не с выдуманным.
   */
  readonly problemCodes?: ReadonlyMap<string, ProblemCodeValue>;
}

/** Состояние сущности с сохранённым конфликтом (AC1, AC4, AC6). */
export interface EntitySyncConflict {
  readonly kind: 'conflict';
  readonly entityId: string;
  readonly commandId: string;
  readonly type: SupportedOutboxType;
  /** `null` — сохранённый конфликт не разбирается; резолюция тогда недоступна. */
  readonly conflict: MetadataConflict | null;
  readonly resolution: ConflictResolutionGate;
}

/** Состояние сущности с терминальным отказом: «не сохранено» (AC5). */
export interface EntitySyncUnsaved {
  readonly kind: 'unsaved';
  readonly entityId: string;
  readonly commandId: string;
  readonly type: SupportedOutboxType;
  /** `problem.code`; `null` — код этого прогона неизвестен (после рестарта). */
  readonly code: ProblemCodeValue | null;
}

/** Сущность с командой в очереди: ничего не сломано, но и не отправлено. */
export interface EntitySyncPending {
  readonly kind: 'pending';
  readonly entityId: string;
  readonly commandId: string;
  readonly type: SupportedOutboxType;
}

/** Публичное состояние синхронизации одной сущности (не строка outbox). */
export type EntitySyncState = EntitySyncConflict | EntitySyncUnsaved | EntitySyncPending;

/**
 * Состояния, которые видит экран: всё, что ещё не `APPLIED`/`RESOLVED`.
 *
 * `REJECTED` включён намеренно: «не сохранено» — терминальный факт, который обязан
 * быть виден и после рестарта (AC5). `APPLIED`/`RESOLVED` экрану не нужны: это
 * прошлое, а не состояние.
 */
const ENTITY_SYNC_STATES: readonly OutboxState[] = [
  OUTBOX_STATE.pending,
  OUTBOX_STATE.inFlight,
  OUTBOX_STATE.parked,
  OUTBOX_STATE.rejected,
  OUTBOX_STATE.legacyUnsent,
];

/** Разбирает конфликт строки, не бросая: испорченный виден как причина отказа. */
function readConflictState(command: OutboxCommand): EntitySyncConflict {
  let conflict: MetadataConflict | null = null;

  try {
    conflict = readConflict(command);
  } catch {
    // Типизированный отказ уже назван в `conflict === null` и в причине ниже:
    // экран обязан показать «конфликт не разобран», а не упасть на весь список.
    conflict = null;
  }

  return {
    kind: 'conflict',
    entityId: command.entityId,
    commandId: command.commandId,
    type: command.type,
    conflict,
    resolution: canResolveConflict(command, conflict),
  };
}

/**
 * Снимок состояний по сущностям (AC5, AC6, AC7).
 *
 * Правило старшинства — часть контракта экрана:
 * 1. `PARKED` — конфликт: он требует решения;
 * 2. иначе `REJECTED` — «не сохранено»: зависимые команды той же сущности уже
 *    `REJECTED` (S3), и показывать их «в очереди» было бы враньём;
 * 3. иначе `PENDING`/`IN_FLIGHT` — команда в очереди, проблем нет.
 */
export async function readEntitySyncStates(
  driver: SqlDriver,
  options: ReadEntitySyncStatesOptions = {},
): Promise<ReadonlyMap<string, EntitySyncState>> {
  const rows = await listByStates(driver, ENTITY_SYNC_STATES);
  const order: string[] = [];
  const seen = new Set<string>();
  const parked = new Map<string, OutboxCommand>();
  const rejected = new Map<string, OutboxCommand>();
  const pending = new Map<string, OutboxCommand>();

  for (const row of rows) {
    if (!seen.has(row.entityId)) {
      seen.add(row.entityId);
      order.push(row.entityId);
    }

    const bucket =
      row.state === OUTBOX_STATE.parked
        ? parked
        : row.state === OUTBOX_STATE.rejected || row.state === OUTBOX_STATE.legacyUnsent
          ? rejected
          : pending;

    if (!bucket.has(row.entityId)) {
      bucket.set(row.entityId, row);
    }
  }

  const states = new Map<string, EntitySyncState>();

  for (const entityId of order) {
    const parkedRow = parked.get(entityId);

    if (parkedRow !== undefined) {
      states.set(entityId, readConflictState(parkedRow));
      continue;
    }

    const rejectedRow = rejected.get(entityId);

    if (rejectedRow !== undefined) {
      const code = options.problemCodes?.get(rejectedRow.commandId);

      states.set(entityId, {
        kind: 'unsaved',
        entityId,
        commandId: rejectedRow.commandId,
        type: rejectedRow.type,
        code: code === undefined ? null : formatProblemCode(code),
      });
      continue;
    }

    const pendingRow = pending.get(entityId);

    if (pendingRow !== undefined) {
      states.set(entityId, {
        kind: 'pending',
        entityId,
        commandId: pendingRow.commandId,
        type: pendingRow.type,
      });
    }
  }

  return states;
}

/**
 * Запаркованные сущности в порядке вставки (AC1, AC6).
 *
 * Используется диагностикой и тестами; экран читает `readEntitySyncStates`, чтобы
 * у него был один снимок, а не два источника правды.
 */
export async function listConflictedEntities(
  driver: SqlDriver,
): Promise<readonly EntitySyncConflict[]> {
  const states = await readEntitySyncStates(driver);
  const conflicts: EntitySyncConflict[] = [];

  for (const state of states.values()) {
    if (state.kind === 'conflict') {
      conflicts.push(state);
    }
  }

  return conflicts;
}

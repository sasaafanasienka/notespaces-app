/**
 * Жизненный цикл заметки на клиенте: создание, удаление, восстановление и
 * черновик из outbox (E6-S8; AD-19, AD-24, AD-28, AD-46, AD-54, AD-55).
 *
 * Стори не вводит новых правил синхронизации — она показывает уже доказанное.
 * Поэтому здесь нет ни сети, ни тикетов, ни сокетов, ни таймеров: только три
 * команды, которые ставятся в outbox, чтение намерения обратно для списка и две
 * локальные операции, разрешённые AD-46 (очистка по серверному сигналу и по
 * явному «удалить навсегда»).
 *
 * Почему отдельный модуль, а не методы репозитория заметок. `outbox` — движок
 * со своими инвариантами (AD-29), а `storage` не может импортировать `sync`:
 * `sync` уже импортирует `storage`, и обратный импорт дал бы цикл. Поэтому
 * `listDrafts` живёт здесь: чтение черновика — это чтение очереди намерения, а
 * не проекции подтверждённого (AD-24).
 *
 * Чего здесь нет и почему:
 * - **своего retention-окна.** `purgeAfter` приходит изменением `TOMBSTONE` и
 *   только показывается; таймера, порога и фоновой задачи нет (AD-46).
 * - **второго пути создания.** Создание всегда `CREATE_NOTE` в outbox, отдельного
 *   онлайн-пути нет (AD-48).
 * - **правки payload.** Команды собираются один раз через `buildOutboxCommand`
 *   (AD-29); `DELETE_NOTE`/`RESTORE_NOTE` после постановки не пересобираются.
 * - **автоматического повтора после `409`.** Конфликт metadata разрешается новой
 *   командой пользователя (AD-31); здесь только типизация ответа.
 */

import { createUlid } from '../core/ulid';
import {
  readNoteSnapshotMeta,
  writeInitialSnapshotInTransaction,
} from '../content';
import {
  applyPurgeInTransaction,
  type SqlDriver,
} from '../storage';
import { notifyLocalCommit } from './localCommits';
import {
  assertCommandAllowed,
  buildOutboxCommand,
  enqueueCommand,
  insertCommandInTransaction,
  insertCommand,
  listByEntity,
  listByStates,
  OUTBOX_STATE,
  readCommand,
  type OutboxCommand,
  type OutboxState,
  type SupportedOutboxType,
} from './outbox';
import type { PushOutcome } from './push';

/** Поколение офлайн-созданной заметки: сервер выдаёт первое (AC1). */
export const CREATED_NOTE_GENERATION = 1;

/** Тип офлайн-созданной заметки: чек-лист-редактор вне объёма (AD-28). */
export const CREATED_NOTE_TYPE = 'TEXT';

/**
 * Состояния `CREATE_NOTE`, при которых черновик ещё живёт (AC1, AC2).
 *
 * `REJECTED` сюда входит: сервер отказал, но текст пользователя никуда не делся,
 * и спрятать его значило бы потерять намерение на глазах (S6 показывает «не
 * сохранено»). `RESOLVED` не входит: это состояние резолюции, а не создания.
 */
const DRAFT_STATES: readonly OutboxState[] = [
  OUTBOX_STATE.pending,
  OUTBOX_STATE.inFlight,
  OUTBOX_STATE.applied,
  OUTBOX_STATE.parked,
  OUTBOX_STATE.rejected,
  // E11-S7: старая офлайн-созданная заметка 1.1.0 остаётся локальным
  // черновиком; продолжение идёт через новый `CREATE_NOTE` и барьер S6.
  OUTBOX_STATE.legacyUnsent,
];

/**
 * Состояния `DELETE_NOTE`, при которых заметка скрыта из обычного списка (AC3).
 *
 * `PARKED`/`REJECTED` не скрывают: намерение не исполнено, и строка должна
 * остаться видимой с пометкой конфликта/отказа (AD-31).
 */
const HIDDEN_DELETE_STATES: readonly OutboxState[] = [
  OUTBOX_STATE.pending,
  OUTBOX_STATE.inFlight,
  OUTBOX_STATE.applied,
];

/** Состояния, при которых команда уже принята и второй такой же не нужен. */
const SETTLED_OR_IN_FLIGHT_STATES: readonly OutboxState[] = [
  OUTBOX_STATE.pending,
  OUTBOX_STATE.inFlight,
  OUTBOX_STATE.applied,
];

/** Черновик в том виде, в каком его показывает список (AC1). */
export interface NoteDraft {
  /** Идентификатор заметки из `CREATE_NOTE.note.id`. */
  readonly noteId: string;
  /** Workspace намерения: список показывает только черновики своего workspace. */
  readonly workspaceId: string;
  /** Тип из `CreateNoteRequest` — плейсхолдер строки (AD-47). */
  readonly noteType: string;
  /** `yjs_snapshot.last_used_at`: дата создания без колонки времени в outbox (AR1). */
  readonly createdAtMs: number;
  /** Поколение документа; у созданной заметки 1 (AC1). */
  readonly generation: number;
}

/** Что вернуло создание: идентификаторы и размер записанного состояния. */
export interface CreateNoteResult {
  /** Идентификатор заметки — стабилен при повторном нажатии (AC1). */
  readonly noteId: string;
  /** `commandId` поставленной команды. */
  readonly commandId: string;
  /** `length(state)` первичного снапшота, байт. */
  readonly stateBytes: number;
}

/** Вход создания: workspace, необязательный id и часы. */
export interface CreateNoteInput {
  /** Workspace намерения: он же `CreateNoteCommand.workspaceId`. */
  readonly workspaceId: string;
  /**
   * Заранее известный идентификатор.
   *
   * Нужен тестам и повторному нажатию: создание идемпотентно по `noteId`, поэтому
   * второй вызов с тем же id возвращает уже существующий черновик, а не второй.
   */
  readonly noteId?: string;
  /** Часы для `last_used_at`; в тестах фиксированы. */
  readonly now?: () => number;
}

/** Вход удаления: заметка и версия, против которой удаляем. */
export interface DeleteNoteInput {
  /** Заметка, которую пользователь убирает в корзину. */
  readonly noteId: string;
  /**
   * `baseVersion` команды.
   *
   * По умолчанию — текущая версия строки из проекции: экран передаёт её же, а
   * умолчание не даёт выставить версию «на глаз».
   */
  readonly baseVersion?: number;
}

/** Вход восстановления: заметка; версия всегда берётся из проекции. */
export interface RestoreNoteInput {
  /** Заметка из корзины. */
  readonly noteId: string;
}

/** Чтение строки проекции, нужное жизненному циклу. */
interface NoteVersionRow {
  readonly version: number;
  readonly lifecycle: string;
}

async function readNoteRow(
  driver: SqlDriver,
  noteId: string,
): Promise<NoteVersionRow | undefined> {
  const rows = await driver.getAll<NoteVersionRow>(
    'SELECT version, lifecycle FROM notes WHERE id = ?',
    [noteId],
  );

  return rows[0];
}

/** Первая команда нужного типа в состоянии, при котором вторая не нужна. */
async function findSettledCommand(
  driver: SqlDriver,
  entityId: string,
  type: SupportedOutboxType,
): Promise<OutboxCommand | null> {
  const commands = await listByEntity(driver, entityId);

  for (const command of commands) {
    if (command.type !== type) continue;
    if (!SETTLED_OR_IN_FLIGHT_STATES.includes(command.state)) continue;

    return command;
  }

  return null;
}

/**
 * Создаёт заметку офлайн: документ v1, снапшот и `CREATE_NOTE` одной транзакцией
 * (AC1; AD-24, AD-28).
 *
 * В `notes` строки **нет**: проекция — подтверждённое, а черновик — намерение.
 * Строка появится из `NOTE_UPSERT` после того, как сервер подтвердит команду.
 *
 * Транзакция одна и эксклюзивная (AD-25): «команда без документа» и «документ без
 * команды» — два полу-состояния, которых после падения не бывает.
 *
 * Повтор с тем же `noteId` возвращает уже существующий черновик: палец на кнопке
 * не создаёт вторую заметку (AC1).
 */
export async function createNote(
  driver: SqlDriver,
  input: CreateNoteInput,
): Promise<CreateNoteResult> {
  const noteId = input.noteId ?? createUlid();
  const now = input.now ?? (() => Date.now());
  const existing = await findDraftCommand(driver, noteId);

  if (existing !== null) {
    return {
      noteId,
      commandId: existing.commandId,
      stateBytes: 0,
    };
  }

  const note = {
    id: noteId,
    type: CREATED_NOTE_TYPE,
    contentSchemaVersion: 1,
  } as const;

  assertCommandAllowed({ type: 'CREATE_NOTE', workspaceId: input.workspaceId, note });

  const commandId = createUlid();
  const row = buildOutboxCommand(
    { type: 'CREATE_NOTE', workspaceId: input.workspaceId, note },
    commandId,
  );

  const result = await driver.withExclusiveTransaction(async (tx) => {
    const snapshot = await writeInitialSnapshotInTransaction(tx, {
      noteId,
      generation: CREATED_NOTE_GENERATION,
      noteType: CREATED_NOTE_TYPE,
      lastUsedAt: now(),
    });

    await insertCommandInTransaction(tx, row);

    return snapshot;
  });

  // Событие после коммита: прогон, прочитавший очередь до записи, увидел бы
  // пустой outbox, и следующий триггер стал бы единственным шансом (S7).
  notifyLocalCommit('outbox');

  return { noteId, commandId, stateBytes: result.stateBytes };
}

/** Черновик по `noteId`, если команда создания ещё жива (AC1). */
async function findDraftCommand(
  driver: SqlDriver,
  noteId: string,
): Promise<OutboxCommand | null> {
  const commands = await listByEntity(driver, noteId);

  for (const command of commands) {
    if (command.type !== 'CREATE_NOTE') continue;
    if (!DRAFT_STATES.includes(command.state)) continue;

    return command;
  }

  return null;
}

/**
 * Убирает заметку в корзину: `DELETE_NOTE` с `baseVersion` из проекции (AC3).
 *
 * Пока команда `PENDING`/`IN_FLIGHT`/`APPLIED`, строка не показывается в обычном
 * списке: намерение уже выражено, но корзиной она станет только по `TOMBSTONE`
 * из pull. Повторное нажатие второй команды не создаёт.
 *
 * `null` — удалять нечего: строки нет или она уже не `READY` (например,
 * `TOMBSTONED`). Это не ошибка: двойное нажатие и гонка с pull — штатные.
 */
export async function deleteNote(
  driver: SqlDriver,
  input: DeleteNoteInput,
): Promise<OutboxCommand | null> {
  const row = await readNoteRow(driver, input.noteId);

  if (row === undefined || row.lifecycle !== 'READY') {
    return null;
  }

  const settled = await findSettledCommand(driver, input.noteId, 'DELETE_NOTE');

  if (settled !== null) {
    return settled;
  }

  return enqueueCommand(driver, {
    type: 'DELETE_NOTE',
    noteId: input.noteId,
    baseVersion: input.baseVersion ?? row.version,
  });
}

/**
 * Возвращает заметку из корзины: `RESTORE_NOTE` с текущей `baseVersion` (AC4).
 *
 * Версия читается из проекции, а не принимается от экрана: после `TOMBSTONE`
 * версия заметки выросла, и «та же, что была» гарантированно устарела.
 *
 * `null` — восстанавливать нечего: строка не `TOMBSTONED` (уже `READY`, `PURGING`
 * или `PURGED`). `PURGED` не восстанавливается (AD-46), и это тот же `null`, а не
 * ошибка: экран не предлагает действие, которое невозможно.
 */
export async function restoreNote(
  driver: SqlDriver,
  input: RestoreNoteInput,
): Promise<OutboxCommand | null> {
  const row = await readNoteRow(driver, input.noteId);

  if (row === undefined || row.lifecycle !== 'TOMBSTONED') {
    return null;
  }

  const settled = await findSettledCommand(driver, input.noteId, 'RESTORE_NOTE');

  if (settled !== null) {
    return settled;
  }

  return enqueueCommand(driver, {
    type: 'RESTORE_NOTE',
    noteId: input.noteId,
    baseVersion: row.version,
  });
}

/**
 * Черновики workspace из outbox (AC1; AD-24).
 *
 * Черновик — `CREATE_NOTE`, для которого ещё нет строки `notes`: как только
 * `NOTE_UPSERT` её создал, запись исчезает из списка сама, без отдельной
 * «дедупликации по id» (она была бы вторым источником истины).
 *
 * Дата берётся из `yjs_snapshot.last_used_at` — единственного места, где момент
 * создания существует (в outbox колонки времени нет, AR1). Документа при этом не
 * читается: нужны метаданные, а не байты (AD-55).
 */
export async function listDrafts(
  driver: SqlDriver,
  workspaceId: string,
): Promise<readonly NoteDraft[]> {
  const commands = await listByStates(driver, DRAFT_STATES);
  const candidates: { command: OutboxCommand; payload: CreatePayload }[] = [];

  for (const command of commands) {
    if (command.type !== 'CREATE_NOTE') continue;

    const payload = parseCreatePayload(command.payloadJson);

    if (payload === null || payload.workspaceId !== workspaceId) continue;

    candidates.push({ command, payload });
  }

  if (candidates.length === 0) return [];

  // Черновик исчезает ровно тогда, когда `NOTE_UPSERT` создал строку проекции
  // (AC1, AC2): это и есть дедупликация по id, без второго источника истины.
  const confirmed = await driver.getAll<{ id: string; lifecycle: string }>(
    `SELECT id, lifecycle FROM notes WHERE id IN (${candidates.map(() => '?').join(', ')})`,
    candidates.map(({ payload }) => payload.noteId),
  );
  // E11-S6: `CREATING` ещё скрыт от других и для создателя остаётся его
  // черновиком до первой сохранённой версии; `READY`/`TOMBSTONED` уже не черновик.
  const confirmedIds = new Set(
    confirmed.filter((row) => row.lifecycle !== 'CREATING').map((row) => row.id),
  );

  const drafts: NoteDraft[] = [];
  const seenDrafts = new Set<string>();

  for (const { payload } of candidates) {
    if (confirmedIds.has(payload.noteId)) continue;
    // Старая команда 1.1.0 и новый `CREATE_NOTE` продолжения живут рядом:
    // черновик показывается один раз на заметку.
    if (seenDrafts.has(payload.noteId)) continue;
    seenDrafts.add(payload.noteId);

    const meta = await readNoteSnapshotMeta(
      driver,
      payload.noteId,
      CREATED_NOTE_GENERATION,
    );

    // Команда без снапшота невозможна по построению (одна транзакция). Если такое
    // всё же встретилось, черновик без документа не показывается: он обещал бы
    // открытие, которого не будет.
    if (meta === null) continue;

    drafts.push({
      noteId: payload.noteId,
      workspaceId: payload.workspaceId,
      noteType: payload.noteType,
      createdAtMs: meta.lastUsedAt,
      generation: CREATED_NOTE_GENERATION,
    });
  }

  // Новые сверху: список подтверждённого идёт по `updated_at DESC`, и черновик
  // без даты встал бы в самый низ, где его никто не ищет.
  return drafts.sort(
    (left, right) => right.createdAtMs - left.createdAtMs || left.noteId.localeCompare(right.noteId),
  );
}

/** Разобранный `CREATE_NOTE` в объёме, который нужен списку черновиков. */
interface CreatePayload {
  readonly noteId: string;
  readonly workspaceId: string;
  readonly noteType: string;
}

/**
 * Разбирает `payload_json` ровно на три поля.
 *
 * Неизвестная форма — `null`, а не догадка: строка очереди могла быть испорчена
 * или прийти из будущей версии, и показывать её как черновик запрещено (AD-38).
 * Текст ошибки при этом не печатается: в payload нет ничего, что можно логировать.
 */
function parseCreatePayload(payloadJson: string): CreatePayload | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== 'object') return null;

  const command = parsed as {
    readonly type?: unknown;
    readonly workspaceId?: unknown;
    readonly note?: { readonly id?: unknown; readonly type?: unknown };
  };

  if (command.type !== 'CREATE_NOTE') return null;
  if (typeof command.workspaceId !== 'string' || command.workspaceId.length === 0) return null;
  if (command.note === undefined) return null;
  if (typeof command.note.id !== 'string' || command.note.id.length === 0) return null;
  if (typeof command.note.type !== 'string' || command.note.type.length === 0) return null;

  return {
    noteId: command.note.id,
    workspaceId: command.workspaceId,
    noteType: command.note.type,
  };
}

/**
 * Заметки, скрытые из обычного списка, пока их удаление не завершено (AC3).
 *
 * Скрытие — не «корзина»: корзина начинается с `TOMBSTONE`. Здесь ровно три
 * состояния, перечисленные в AC; `PARKED`/`REJECTED` возвращают строку в список,
 * потому что удаление не состоялось.
 */
export async function listPendingDeleteIds(
  driver: SqlDriver,
  workspaceId: string,
): Promise<readonly string[]> {
  const commands = await listByStates(driver, HIDDEN_DELETE_STATES);
  const noteIds: string[] = [];
  const seen = new Set<string>();

  for (const command of commands) {
    if (command.type !== 'DELETE_NOTE') continue;
    if (seen.has(command.entityId)) continue;

    // Принадлежность workspace и текущий lifecycle проверяются по проекции: у
    // `DELETE_NOTE` в payload только `noteId` и `baseVersion`, а скрывать чужую
    // строку нельзя. `TOMBSTONED`/`PURGING` не скрываются — их уже нет в списке
    // `READY`, и вычитать их из `count READY` значило бы врать в подписи «Всего».
    const row = await driver.getAll<{ id: string }>(
      "SELECT id FROM notes WHERE id = ? AND workspace_id = ? AND lifecycle = 'READY'",
      [command.entityId, workspaceId],
    );

    if (row.length === 0) continue;

    seen.add(command.entityId);
    noteIds.push(command.entityId);
  }

  return noteIds;
}

/**
 * Черновик глазами открытия заметки (AC2): строки `notes` нет, команда есть.
 *
 * Возвращает только то, что нужно `useOpenNote`: тип, поколение и флаг
 * `draft`. `draft` — единственный признак, по которому контроллер не
 * запрашивает тикет и не открывает сокет до `READY` (AD-28).
 */
export interface DraftNoteView {
  readonly noteId: string;
  readonly noteType: string;
  readonly generation: number;
  readonly draft: true;
}

export async function readDraftNote(
  driver: SqlDriver,
  noteId: string,
): Promise<DraftNoteView | null> {
  const rows = await driver.getAll<{ id: string; lifecycle: string }>(
    'SELECT id, lifecycle FROM notes WHERE id = ?',
    [noteId],
  );

  if (rows.length > 0 && rows[0]?.lifecycle !== 'CREATING') {
    return null;
  }

  const command = await findDraftCommand(driver, noteId);

  if (command === null) {
    return null;
  }

  const payload = parseCreatePayload(command.payloadJson);

  if (payload === null) {
    return null;
  }

  return {
    noteId: payload.noteId,
    noteType: payload.noteType,
    generation: CREATED_NOTE_GENERATION,
    draft: true,
  };
}

/**
 * Продолжение локального черновика новой заметки из 1.1.0 (E11-S7, AC4).
 *
 * Старая команда `CREATE_NOTE` остаётся durable в терминальном
 * `LEGACY_UNSENT`. Явное продолжение пользователем создаёт новый обычный
 * `CREATE_NOTE` с тем же id/workspace/типом: заметка проходит барьер первой
 * версии S6, а старые данные не отправляются как v2-запись. Идемпотентно: если
 * активная команда уже есть, вторая не создаётся.
 */
export async function continueLegacyDraftNote(
  driver: SqlDriver,
  noteId: string,
): Promise<boolean> {
  const commands = await listByEntity(driver, noteId);
  const legacy = commands.find(
    (command) =>
      command.type === 'CREATE_NOTE' && command.state === OUTBOX_STATE.legacyUnsent,
  );

  if (legacy === undefined) return false;

  const hasActive = commands.some(
    (command) =>
      command.type === 'CREATE_NOTE' &&
      (command.state === OUTBOX_STATE.pending ||
        command.state === OUTBOX_STATE.inFlight ||
        command.state === OUTBOX_STATE.applied),
  );

  if (hasActive) return false;

  const payload = parseCreatePayload(legacy.payloadJson);

  if (payload === null) return false;

  const row = buildOutboxCommand(
    {
      type: 'CREATE_NOTE',
      workspaceId: payload.workspaceId,
      note: {
        id: payload.noteId,
        type: payload.noteType === 'CHECKLIST' ? 'CHECKLIST' : 'TEXT',
        contentSchemaVersion: 1,
      },
    },
    createUlid(),
  );

  await insertCommand(driver, row);
  notifyLocalCommit('outbox');

  return true;
}

/**
 * Очищает контент заметки, оставляя идентификатор и флаг (AC5; AD-46).
 *
 * Вызывается только по серверному сигналу (`PURGING`, `410`) или по явному
 * «удалить навсегда». Своей транзакции не открывает наружу: публичная обёртка
 * делает одну эксклюзивную транзакцию.
 */
export async function purgeNote(
  driver: SqlDriver,
  noteId: string,
  now: () => number = () => Date.now(),
): Promise<boolean> {
  return driver.withExclusiveTransaction(async (tx) =>
    purgeNoteInTransaction(tx, noteId, now),
  );
}

/** То же, но в уже открытой транзакции страницы pull (AC5). */
export async function purgeNoteInTransaction(
  tx: SqlDriver,
  noteId: string,
  now: () => number = () => Date.now(),
): Promise<boolean> {
  return applyPurgeInTransaction(tx, noteId, new Date(now()).toISOString());
}

/** Вид типизированного ответа на команду заметки (AC4). */
export type NoteCommandFailureKind = 'conflict' | 'gone' | 'busy' | 'unsupported';

/**
 * Читает `409`/`410` из кода проблемы (AC4; AD-38).
 *
 * `CONFLICT`/`METADATA_CONFLICT` — версия разошлась: строка обновляется из pull, а
 * действие повторяет пользователь. `GONE` — сервер очистил заметку: локальная
 * очистка с маркером `PURGED`. Всё остальное — `unsupported`, без догадки.
 */
export function classifyNoteCommandFailure(code: string | null): NoteCommandFailureKind {
  if (code === 'CONFLICT' || code === 'METADATA_CONFLICT') return 'conflict';
  if (code === 'GONE') return 'gone';
  // E11-S6: удаление заметки с активным lease — терминальный типизированный
  // отказ, а не общая ошибка и не успех.
  if (code === 'NOTE_BUSY') return 'busy';

  return 'unsupported';
}

/**
 * Исполняет `410` из результатов push (AC4).
 *
 * Очистка — следствие ответа сервера, а не нажатия, поэтому она выполняется сразу
 * после push (до pull) в композиционном корне. `commandId` есть в результате, а
 * `entityId` — в сохранённой строке очереди, поэтому строка читается по id;
 * второй команды и второго цикла здесь нет.
 *
 * Возвращает число очищенных заметок: это счётчик для замера, а не payload.
 */
export async function applyRejectedNoteCommands(
  driver: SqlDriver,
  results: readonly PushOutcome[],
  now: () => number = () => Date.now(),
): Promise<number> {
  let purged = 0;

  for (const result of results) {
    if (result.status !== 'REJECTED') continue;
    if (classifyNoteCommandFailure(result.code ?? null) !== 'gone') continue;
    if (result.type !== 'DELETE_NOTE' && result.type !== 'RESTORE_NOTE') continue;

    const command = await readCommand(driver, result.commandId);

    if (command === null) continue;

    if (await purgeNote(driver, command.entityId, now)) {
      purged += 1;
    }
  }

  return purged;
}

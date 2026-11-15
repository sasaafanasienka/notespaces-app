/**
 * Постановка команды в очередь (AC2, AD-29).
 *
 * Здесь команда собирается **один раз**: из входа строится полный `SyncCommand`
 * контракта 1.1.0, сериализуется каноническим JSON и больше не пересобирается.
 * В `payload_json` попадает именно этот объект целиком — `commandId`, `type` и
 * поля команды; `command_id`, `type` и `entity_id` в колонках выводятся из него и
 * сверяются с ним до вставки. Поэтому «поправить payload» позже нечем: правкой
 * колонки команда разошлась бы с собственным доказательством, и это
 * типизированный отказ (`OUTBOX_ENTITY_MISMATCH`), а не «поправим колонку».
 *
 * Почему `commandId` генерируется здесь, а не принимается от вызывающего.
 * Изменение сущности после постановки в очередь — **новая** команда с новым ULID
 * (AD-29). Если бы идентификатор приходил снаружи, вызывающий мог бы переиспользовать
 * его для изменившегося намерения, и сервер ответил бы `COMMAND_ID_REUSED`.
 * Генератор инъектируется только тестам — чтобы ожидания были побайтовыми.
 *
 * Почему вход — шесть отдельных структур, а не `SyncCommand`. Принять на входе
 * весь `SyncCommand` значило бы пообещать поддержку любого будущего типа: у
 * команды без потребителя нет ни локального смысла, ни ветки. Такие команды
 * отвергаются типизированно как `Unsupported` (AD-38), а не «принимаются на
 * будущее».
 */

import { createUlid } from '../../core/ulid';
import { isNoteFenced, isWorkspaceFenced } from '../../content';
import { notifyLocalCommit } from '../localCommits';
import type { SqlDriver } from '../../storage';
import {
  assertDerivedColumns,
  insertCommand,
  type InsertCommandInput,
} from './repository';
import { canonicalJson } from './canonicalJson';
import {
  deriveEntityId,
  OUTBOX_ERROR_CODES,
  OUTBOX_STATE,
  OutboxError,
  type EnqueueCommandInput,
  type OutboxCommand,
  type OutboxCommandIdSource,
  type SupportedOutboxCommand,
} from './types';

/**
 * Собирает полный `SyncCommand` из входа постановки.
 *
 * Все поля берутся ровно теми, что объявлены контрактом: `CREATE_NOTE` —
 * `workspaceId` и полный `CreateNoteRequest`, `DELETE_NOTE`/`RESTORE_NOTE` —
 * `noteId` и `baseVersion`, `PUT_SCHEDULE` — `noteId`, `noteBaseVersion`,
 * `baseSchedule` и `schedule`, `DELETE_SCHEDULE` — `noteId` и `noteBaseVersion`,
 * `PATCH_OCCURRENCE` — `occurrenceId`, `baseVersion`, `base` и `changes`.
 * Ничего не добавляется и не нормализуется: payload существует в одном виде — том,
 * что записан. `baseSchedule` не подменяется текущим состоянием сервера и не
 * «улучшается» позже (AD-29): правки payload не существует. `noteId` входа
 * `PATCH_OCCURRENCE` в payload не попадает: контракт поля заметки у этой команды
 * не объявляет (`additionalProperties: false`), а область fence — не данные.
 */
export function toSyncCommand(
  input: EnqueueCommandInput,
  commandId: string,
): SupportedOutboxCommand {
  switch (input.type) {
    case 'CREATE_NOTE':
      return {
        commandId,
        type: 'CREATE_NOTE',
        workspaceId: input.workspaceId,
        note: input.note,
      };
    case 'DELETE_NOTE':
      return {
        commandId,
        type: 'DELETE_NOTE',
        noteId: input.noteId,
        baseVersion: input.baseVersion,
      };
    case 'RESTORE_NOTE':
      return {
        commandId,
        type: 'RESTORE_NOTE',
        noteId: input.noteId,
        baseVersion: input.baseVersion,
      };
    case 'PUT_SCHEDULE':
      return {
        commandId,
        type: 'PUT_SCHEDULE',
        noteId: input.noteId,
        noteBaseVersion: input.noteBaseVersion,
        baseSchedule: input.baseSchedule,
        schedule: input.schedule,
      };
    case 'DELETE_SCHEDULE':
      return {
        commandId,
        type: 'DELETE_SCHEDULE',
        noteId: input.noteId,
        noteBaseVersion: input.noteBaseVersion,
      };
    case 'PATCH_OCCURRENCE':
      // `noteId` входа здесь не участвует: у команды контракта такого поля нет,
      // и «добавить его для удобства» значило бы отправить серверу документ,
      // который он отвергнет по `additionalProperties: false`.
      return {
        commandId,
        type: 'PATCH_OCCURRENCE',
        occurrenceId: input.occurrenceId,
        baseVersion: input.baseVersion,
        base: input.base,
        changes: input.changes,
      };
    default:
      // Исчерпывающая проверка: новый вид команды обязан появиться здесь, а не
      // провалиться в «ничего не поставили и не сказали».
      return assertNever(input);
  }
}

/** Отказ на неизвестном входе: типизированный `Unsupported`, а не молчание (AD-38). */
function assertNever(value: never): never {
  void value;

  throw new OutboxError(
    OUTBOX_ERROR_CODES.unsupportedCommand,
    'Unsupported sync command type',
  );
}

/**
 * Строит строку очереди без обращения к базе (AC2).
 *
 * Порядок шагов — это и есть инвариант: сначала канонический JSON (ровно одна
 * сериализация), затем `entity_id` из той же команды, затем сверка колонок с
 * уже готовой строкой. Ни один шаг не пересобирает payload, поэтому то, что
 * проверено, — то и будет записано.
 */
export function buildOutboxCommand(
  input: EnqueueCommandInput,
  commandId: string,
): InsertCommandInput {
  const command = toSyncCommand(input, commandId);
  const payloadJson = canonicalJson(command);
  const entityId = deriveEntityId(command);

  const row: InsertCommandInput = {
    commandId,
    entityId,
    type: command.type,
    payloadJson,
    // Постановка всегда даёт неотправленную команду: `attempts = 0` — это и есть
    // признак «ни разу не отправлялась», по которому разрешена коалесценция (AC4).
    state: OUTBOX_STATE.pending,
    attempts: 0,
    conflictJson: null,
  };

  assertDerivedColumns(row);

  return row;
}

/**
 * Проверяет fence до постановки команды (E6-S5, AC2; E7-S3, AC7; E7-S4).
 *
 * `CREATE_NOTE` — по workspace из payload: черновик ещё не имеет строки
 * проекции, поэтому «заметка отозвана» для него не проверяется, а workspace —
 * проверяется. Остальные команды заметки — по `noteId`: и
 * `DELETE_NOTE`/`RESTORE_NOTE`, и `PUT_SCHEDULE`/`DELETE_SCHEDULE` адресованы
 * заметке (AD-21), и её принадлежность отозванному workspace уже зафиксирована
 * набором fence'а.
 *
 * `PATCH_OCCURRENCE` адресован occurrence, а не заметке (AD-49), и области fence
 * в payload нет. Заметку-владельца знает тот, кто прочитал проекцию: движок и
 * резолюция передают её в `noteId` входа. Если её нет — проверять нечем, и это
 * названо здесь, а не спрятано: «нет id» не значит «доступ есть», поэтому такая
 * постановка всё равно проходит через fence там, где заметка известна
 * (`patchOccurrence`/`resolveWithCurrentVersion` проверяют её до записи).
 *
 * Экспортируется, потому что коалесценция — тоже вставка команды в очередь, а
 * снятие неотправленного намерения — тоже запись в неё: без этой проверки замена и
 * отмена на отозванной сущности обошли бы запрет, который держит обычная
 * постановка.
 */
export function assertCommandAllowed(input: EnqueueCommandInput): void {
  const revoked =
    input.type === 'CREATE_NOTE'
      ? isWorkspaceFenced(input.workspaceId)
      : input.type === 'PATCH_OCCURRENCE'
        ? input.noteId !== undefined && isNoteFenced(input.noteId)
        : isNoteFenced(input.noteId);

  if (!revoked) {
    return;
  }

  throw new OutboxError(
    OUTBOX_ERROR_CODES.accessRevoked,
    input.type === 'CREATE_NOTE'
      ? 'workspace of the command has revoked access'
      : 'entity of the command has revoked access',
  );
}

/**
 * Проверяет fence заметки без сборки команды (E7-S3, AC4).
 *
 * Отмена неотправленного расписания не строит новую команду, но пишет в очередь
 * (удаляет строку), поэтому тот же запрет обязан действовать и здесь: на
 * отозванной заметке не появляется и не исчезает намерение.
 */
export function assertNoteFence(noteId: string): void {
  if (!isNoteFenced(noteId)) {
    return;
  }

  throw new OutboxError(
    OUTBOX_ERROR_CODES.accessRevoked,
    'entity of the command has revoked access',
  );
}

/**
 * Ставит команду в очередь и возвращает сохранённую строку (AC2).
 *
 * `state = PENDING`, `attempts = 0`, `conflict_json = NULL` — состояние «ещё не
 * отправлялась». `commandId` по умолчанию — общий монотонный ULID процесса.
 *
 * Fence проверяется **до** сборки строки и до `INSERT`: отозванный доступ не
 * должен оставить в очереди команду, которую нельзя отправить (E6-S5, AC2).
 */
export async function enqueueCommand(
  driver: SqlDriver,
  input: EnqueueCommandInput,
  options: OutboxCommandIdSource = {},
): Promise<OutboxCommand> {
  assertCommandAllowed(input);

  const createCommandId = options.createCommandId ?? createUlid;
  const row = buildOutboxCommand(input, createCommandId());

  await insertCommand(driver, row);

  // Локальный коммит (E6-S7, AC3): строка уже в базе, значит сессии есть что
  // отправить. Событие зовётся после записи, а не до неё, — иначе прогон прочитал
  // бы пустую очередь и следующий триггер стал бы единственным шансом.
  notifyLocalCommit('outbox');

  return {
    commandId: row.commandId,
    entityId: row.entityId,
    type: row.type,
    payloadJson: row.payloadJson,
    state: row.state,
    attempts: row.attempts,
    conflictJson: row.conflictJson,
  };
}

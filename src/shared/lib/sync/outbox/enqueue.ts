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
 * Почему вход — три отдельные структуры, а не `SyncCommand`. Принять на входе
 * весь `SyncCommand` значило бы пообещать поддержку `PUT_SCHEDULE`,
 * `DELETE_SCHEDULE` и `PATCH_OCCURRENCE`, которых в этой сборке нет: у них нет ни
 * локальных таблиц, ни потребителя. Такие команды отвергаются типизированно как
 * `Unsupported` (AD-38), а не «принимаются на будущее».
 */

import { createUlid } from '../../core/ulid';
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
 * `noteId` и `baseVersion`. Ничего не добавляется и не нормализуется: payload
 * существует в одном виде — том, что записан.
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
 * Ставит команду в очередь и возвращает сохранённую строку (AC2).
 *
 * `state = PENDING`, `attempts = 0`, `conflict_json = NULL` — состояние «ещё не
 * отправлялась». `commandId` по умолчанию — общий монотонный ULID процесса.
 */
export async function enqueueCommand(
  driver: SqlDriver,
  input: EnqueueCommandInput,
  options: OutboxCommandIdSource = {},
): Promise<OutboxCommand> {
  const createCommandId = options.createCommandId ?? createUlid;
  const row = buildOutboxCommand(input, createCommandId());

  await insertCommand(driver, row);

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

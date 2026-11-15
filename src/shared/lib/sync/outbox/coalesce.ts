/**
 * Коалесценция намерения (AC4, AD-29, AD-49).
 *
 * Правило AD-29 короткое: «коалесценция — только замена **неотправленной**
 * команды новой». Здесь оно превращено в проверяемое условие: замена разрешена,
 * только если у **намерения** нет истории — ни одной строки не в `PENDING` с
 * `attempts = 0`. Как только у намерения есть `IN_FLIGHT`, `APPLIED`, `PARKED`,
 * `RESOLVED` или `REJECTED` (или `attempts > 0`), не удаляется ничего: новая
 * команда встаёт отдельной строкой и ждёт. Это важнее, чем кажется:
 * `IN_FLIGHT`-строка уже улетела на сервер, и её удаление сделало бы ответ
 * сервера некуда применяемым, а `PARKED`-строка — единственный носитель
 * конфликта (AD-31).
 *
 * Почему «намерение», а не «вся ветка». Ветка заметки — это и жизненный цикл
 * (`CREATE_NOTE`/`DELETE_NOTE`/`RESTORE_NOTE`), и расписание
 * (`PUT_SCHEDULE`/`DELETE_SCHEDULE`). У подтверждённой заметки `CREATE_NOTE`
 * остаётся `APPLIED` навсегда; если бы он блокировал замену неотправленного
 * расписания, четыре перехода AC4 (`PUT→PUT`, `DELETE→DELETE`, `DELETE→PUT`,
 * `PUT→DELETE`) были бы недостижимы, а вторая правка уехала бы с устаревшей
 * `noteBaseVersion` — тот самый `CONFLICT` на собственное действие, который AC4
 * запрещает. Поэтому блокировка и замена скоупятся намерением: для команд
 * расписания — оба типа расписания, для жизненного цикла — прежнее правило ветки
 * (поведение E6-S2 не меняется). Чужая ветка не заменяется никогда.
 *
 * Почему вставка и удаление — одна транзакция. Половина коалесценции (удалили
 * старую, не вставили новую) — это потерянное намерение, которое выглядит как
 * «пользователь ничего не делал» (AD-25).
 *
 * Почему payload'ы не сливаются. «Дополнить» старую команду новыми полями
 * значило бы отправить на сервер команду, которой пользователь не делал, и
 * нарушить `baseVersion`-семантику: изменение сущности — это новая команда, а не
 * правка прежней (AD-29). Поэтому старая строка удаляется целиком, новая
 * вставляется целиком, и обе имеют разные `commandId`.
 */

import { createUlid } from '../../core/ulid';
import type { SqlDriver } from '../../storage';
import { notifyLocalCommit } from '../localCommits';
import { assertCommandAllowed, assertNoteFence, buildOutboxCommand } from './enqueue';
import {
  deleteCommandsInTransaction,
  insertCommandInTransaction,
} from './repository';
import { placeholders } from './sql';
import {
  commandBranchOfType,
  commandTypesInBranch,
  isScheduleCommandType,
  OUTBOX_STATE,
  SCHEDULE_COMMAND_TYPES,
  type EnqueueCommandInput,
  type OutboxCommand,
  type OutboxCommandIdSource,
  type SupportedOutboxType,
} from './types';

/**
 * Типы, история которых мешает замене намерения.
 *
 * Для расписания — только команды расписания: подтверждённый `CREATE_NOTE` не
 * делает `noteBaseVersion` расписания устаревшей (Design Notes).
 */
function blockingTypes(type: SupportedOutboxType): readonly string[] {
  return isScheduleCommandType(type)
    ? SCHEDULE_COMMAND_TYPES
    : commandTypesInBranch(commandBranchOfType(type));
}

/**
 * Типы, среди которых ищется заменяемая строка.
 *
 * Заменяется ровно одно намерение: повторный `DELETE_NOTE` вытесняет прежний
 * неотправленный `DELETE_NOTE`, но не `CREATE_NOTE` (иначе сервер получил бы
 * удаление заметки, которой у него нет, а создание потерялось бы молча); новое
 * намерение о расписании вытесняет неотправленное намерение о расписании любого
 * из двух видов — это и есть четыре перехода AC4.
 */
function replacementTypes(type: SupportedOutboxType): readonly string[] {
  return isScheduleCommandType(type) ? SCHEDULE_COMMAND_TYPES : [type];
}

/**
 * Строки намерения, которые мешают замене.
 *
 * Условие `state <> 'PENDING' OR attempts > 0` — это отрицание «все строки
 * неотправленные»: отправленная строка (`IN_FLIGHT`/терминальная) и строка с
 * `attempts > 0` одинаково означают, что намерение уже имеет историю, которую
 * коалесценция не имеет права переписывать.
 */
function selectBlockingSql(typeCount: number): string {
  return `
SELECT command_id FROM outbox
WHERE entity_id = ? AND type IN (${placeholders(typeCount)}) AND (state <> ? OR attempts > ?)
`;
}

/** Заменяемая строка: последняя неотправленная команда намерения (AC4). */
function selectReplacedSql(typeCount: number): string {
  return `
SELECT command_id FROM outbox
WHERE entity_id = ? AND type IN (${placeholders(typeCount)}) AND state = ? AND attempts = ?
ORDER BY rowid DESC
LIMIT 1
`;
}

/** Удаление заменяемой строки: она заменяется целиком, а не правится (AD-29). */
const DELETE_REPLACED_SQL = `
DELETE FROM outbox WHERE command_id = ?
`;

/** Итог коалесценции: сохранённая строка и число заменённых ею. */
export interface CoalesceResult {
  /** Новая команда — она уже в базе. */
  readonly command: OutboxCommand;
  /** Сколько неотправленных строк заменено; `0` — прежние не тронуты. */
  readonly replaced: number;
}

/**
 * Ставит новое намерение по сущности, заменяя прежнее, только если оно ни разу
 * не отправлялось (AC4).
 *
 * Возвращает число заменённых строк, а не «успех»: вызывающему (S8) важно
 * различать «намерение заменило прежнее» и «намерение встало в очередь за уже
 * отправленным».
 */
export async function coalesceCommand(
  driver: SqlDriver,
  input: EnqueueCommandInput,
  options: OutboxCommandIdSource = {},
): Promise<CoalesceResult> {
  // Fence — до сборки строки: коалесценция вставляет команду в очередь так же,
  // как обычная постановка, и обходить запрет отозванного доступа ей нельзя
  // (E6-S5, AC2).
  assertCommandAllowed(input);

  const createCommandId = options.createCommandId ?? createUlid;
  const row = buildOutboxCommand(input, createCommandId());
  const command: OutboxCommand = {
    commandId: row.commandId,
    entityId: row.entityId,
    type: row.type,
    payloadJson: row.payloadJson,
    state: row.state,
    attempts: row.attempts,
    conflictJson: row.conflictJson,
  };

  const blocking = blockingTypes(row.type);
  const replaceable = replacementTypes(row.type);

  const replaced = await driver.withExclusiveTransaction(async (tx) => {
    const blockingRows = await tx.getAll<{ command_id: string }>(
      selectBlockingSql(blocking.length),
      [row.entityId, ...blocking, OUTBOX_STATE.pending, 0],
    );

    // Намерение уже имеет отправленную или терминальную историю: прежние строки
    // не удаляются и не меняются, новая встаёт отдельной (AD-29, AD-31).
    if (blockingRows.length > 0) {
      await insertCommandInTransaction(tx, row);

      return 0;
    }

    const replacedRows = await tx.getAll<{ command_id: string }>(
      selectReplacedSql(replaceable.length),
      [row.entityId, ...replaceable, OUTBOX_STATE.pending, 0],
    );
    const previous = replacedRows[0]?.command_id;

    if (previous !== undefined) {
      await tx.run(DELETE_REPLACED_SQL, [previous]);
    }

    await insertCommandInTransaction(tx, row);

    return previous === undefined ? 0 : 1;
  });

  // Коалесценция — тоже локальный коммит (E6-S7, AC3): намерение изменилось,
  // значит сессии есть что отправить. Событие после транзакции: до её конца
  // строки ещё нет ни для кого, кроме писателя.
  notifyLocalCommit('outbox');

  return { command, replaced };
}

/**
 * Снимает неотправленное намерение расписания (E7-S3, AC4).
 *
 * Пользователь создал расписание офлайн и тут же убрал его: на сервере удалять
 * нечего, поэтому `DELETE_SCHEDULE` не ставится, а неотправленный `PUT_SCHEDULE`
 * исчезает. Это не «правка payload» и не новая команда — намерения больше нет
 * вовсе (AD-29: коалесценция — замена неотправленной команды, в том числе на
 * пустоту).
 *
 * Отмена запрещена, если у намерения расписания есть история (та же проверка,
 * что у замены): строку, которая уже уходила на сервер, нельзя тихо выбросить —
 * её исход ещё придёт ответом. `false` — снимать нечего или нельзя.
 */
export async function cancelUnsentScheduleIntent(
  driver: SqlDriver,
  noteId: string,
): Promise<boolean> {
  // Отмена пишет в очередь (удаляет строку) — fence действует и здесь.
  assertNoteFence(noteId);

  const cancelled = await driver.withExclusiveTransaction(async (tx) => {
    const blockingRows = await tx.getAll<{ command_id: string }>(
      selectBlockingSql(SCHEDULE_COMMAND_TYPES.length),
      [noteId, ...SCHEDULE_COMMAND_TYPES, OUTBOX_STATE.pending, 0],
    );

    if (blockingRows.length > 0) {
      return false;
    }

    const unsent = await tx.getAll<{ command_id: string }>(
      `SELECT command_id FROM outbox
       WHERE entity_id = ? AND type IN (${placeholders(SCHEDULE_COMMAND_TYPES.length)}) AND state = ? AND attempts = ?
       ORDER BY rowid ASC`,
      [noteId, ...SCHEDULE_COMMAND_TYPES, OUTBOX_STATE.pending, 0],
    );

    if (unsent.length === 0) {
      return false;
    }

    await deleteCommandsInTransaction(
      tx,
      unsent.map((row) => row.command_id),
    );

    return true;
  });

  if (cancelled) {
    // Намерение исчезло — это тоже локальный коммит: очередь изменилась.
    notifyLocalCommit('outbox');
  }

  return cancelled;
}

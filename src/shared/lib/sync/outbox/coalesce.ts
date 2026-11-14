/**
 * Коалесценция намерения (AC4, AD-29).
 *
 * Правило AD-29 короткое: «коалесценция — только замена **неотправленной**
 * команды новой». Здесь оно превращено в проверяемое условие: замена разрешена,
 * только если **все** строки сущности — `PENDING` с `attempts = 0`. Как только у
 * сущности есть строка в любом другом состоянии (`IN_FLIGHT`, `APPLIED`,
 * `PARKED`, `RESOLVED`, `REJECTED`) или с `attempts > 0`, не удаляется ничего:
 * новая команда встаёт отдельной строкой и ждёт. Это важнее, чем кажется:
 * `IN_FLIGHT`-строка уже улетела на сервер, и её удаление сделало бы ответ
 * сервера некуда применяемым, а `PARKED`-строка — единственный носитель
 * конфликта (AD-31).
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
import { assertCommandAllowed, buildOutboxCommand } from './enqueue';
import { insertCommandInTransaction } from './repository';
import {
  OUTBOX_STATE,
  type EnqueueCommandInput,
  type OutboxCommand,
  type OutboxCommandIdSource,
} from './types';

/**
 * Строки сущности, которые мешают замене.
 *
 * Условие `state <> 'PENDING' OR attempts > 0` — это отрицание «все строки
 * неотправленные»: отправленная строка (`IN_FLIGHT`/терминальная) и строка с
 * `attempts > 0` одинаково означают, что сущность уже имеет историю, которую
 * коалесценция не имеет права переписывать.
 */
const SELECT_BLOCKING_SQL = `
SELECT command_id FROM outbox WHERE entity_id = ? AND (state <> ? OR attempts > ?)
`;

/**
 * Заменяемая строка: последняя неотправленная команда **того же вида** (AC4).
 *
 * Почему именно последняя и именно того же вида:
 * - «прежняя» в AC4 — одна строка, а не весь неотправленный набор. Удалять все
 *   неотправленные команды сущности значило бы стереть и `CREATE_NOTE`, если
 *   пользователь офлайн создал заметку и тут же поменял намерение: сервер
 *   получил бы `DELETE_NOTE` про заметку, которой у него нет, а создание
 *   потерялось бы молча.
 * - Разный вид команды — разное намерение. `CREATE_NOTE` и `DELETE_NOTE` по одной
 *   сущности не являются одной командой с другим payload: они живут в очереди
 *   рядом и уходят по порядку. Замена допустима только внутри одного вида
 *   (повторный `DELETE_NOTE` с новой `baseVersion` вытесняет прежний
 *   неотправленный `DELETE_NOTE`).
 */
const SELECT_REPLACED_SQL = `
SELECT command_id FROM outbox
WHERE entity_id = ? AND state = ? AND attempts = ? AND type = ?
ORDER BY rowid DESC
LIMIT 1
`;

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

  const replaced = await driver.withExclusiveTransaction(async (tx) => {
    const blocking = await tx.getAll<{ command_id: string }>(SELECT_BLOCKING_SQL, [
      row.entityId,
      OUTBOX_STATE.pending,
      0,
    ]);

    // Сущность уже имеет отправленную или терминальную историю: прежние строки
    // не удаляются и не меняются, новая встаёт отдельной (AD-29, AD-31).
    if (blocking.length > 0) {
      await insertCommandInTransaction(tx, row);

      return 0;
    }

    const replacedRows = await tx.getAll<{ command_id: string }>(SELECT_REPLACED_SQL, [
      row.entityId,
      OUTBOX_STATE.pending,
      0,
      row.type,
    ]);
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
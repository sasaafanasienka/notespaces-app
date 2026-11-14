import { afterEach, describe, expect, it } from 'vitest';

import {
  bumpAttempts,
  markApplied,
  markInFlight,
  markPendingBatch,
  rejectWithDependents,
} from '../outbox';
import {
  createNoteInput,
  deleteNoteInput,
  readRows,
  restoreNoteInput,
  type RawOutboxRow,
} from '../outbox/__tests__/support';
import { appliedResult, openPushFixture, pushResponse, rejectedResult, type PushFixture } from './pushSupport';

/**
 * Каскад `REJECTED` и новые переходы очереди (E6-S3, AC6; AD-25, AD-31).
 *
 * Правило AD-31: терминальный отказ не откатывает контент, а зависимые команды
 * той же сущности тоже становятся `REJECTED` — в **той же** транзакции, с одной
 * причиной на всю цепочку. Зависимые определяются по `rowid`, а не по позиции в
 * списке: удаление середины очереди не переупорядочивает оставшиеся.
 *
 * Ни одного payload в утверждениях: только `commandId`, состояния, `attempts` и
 * длины (AD-39).
 */

let fixture: PushFixture | undefined;

afterEach(async () => {
  await fixture?.db.close();
  fixture = undefined;
});

function rowOf(rows: readonly RawOutboxRow[], commandId: string): RawOutboxRow {
  const row = rows.find((entry) => entry.command_id === commandId);

  if (row === undefined) {
    throw new Error(`outbox row ${commandId} is missing`);
  }

  return row;
}

describe('каскад REJECTED по сущности (AC6)', () => {
  it('rejects every unfinished command of the entity with a greater rowid in one pass', async () => {
    fixture = await openPushFixture();

    const entityId = '01JNOTE-CASCADE';
    const create = await fixture.enqueue(createNoteInput(entityId));
    const remove = await fixture.enqueue(deleteNoteInput(entityId, 2));
    const restore = await fixture.enqueue(restoreNoteInput(entityId, 3));
    const independent = await fixture.enqueue(createNoteInput('01JNOTE-INDEPENDENT'));

    // В батч идёт первая команда сущности; остальные ждут в PENDING и попадают
    // под каскад отказа, не покидая устройство.
    fixture.transport.push(
      pushResponse([
        rejectedResult(create.commandId, 'VALIDATION_FAILED'),
        appliedResult(independent.commandId, '01JNOTE-INDEPENDENT', 1),
      ]),
    );

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    const rejected = result.results[0];
    expect(rejected).toMatchObject({
      commandId: create.commandId,
      status: 'REJECTED',
      code: 'VALIDATION_FAILED',
      cascaded: 2,
    });

    const rows = await readRows(fixture.db);

    expect(rowOf(rows, create.commandId).state).toBe('REJECTED');
    expect(rowOf(rows, remove.commandId).state).toBe('REJECTED');
    expect(rowOf(rows, restore.commandId).state).toBe('REJECTED');

    // Независимая команда батча применена как обычно (контракт).
    expect(rowOf(rows, independent.commandId).state).toBe('APPLIED');

    // Байты не тронуты, счётчик попыток правдив: зависимые не отправлялись.
    expect(rowOf(rows, remove.commandId).payload_json).toBe(remove.payloadJson);
    expect(rowOf(rows, restore.commandId).payload_json).toBe(restore.payloadJson);
    expect(rowOf(rows, remove.commandId).attempts).toBe(0);
    expect(rowOf(rows, restore.commandId).attempts).toBe(0);
    expect(rowOf(rows, create.commandId).attempts).toBe(1);

    // Одна причина на цепочку: конфликт не выдуман, `conflict_json` пуст.
    expect(rowOf(rows, remove.commandId).conflict_json).toBeNull();
    expect(rowOf(rows, restore.commandId).conflict_json).toBeNull();
  });

  it('does not degrade the reason of a COMMAND_ID_REUSED rejection into a retry', async () => {
    fixture = await openPushFixture();

    const entityId = '01JNOTE-REUSED-CASCADE';
    const first = await fixture.enqueue(deleteNoteInput(entityId, 1));
    const second = await fixture.enqueue(restoreNoteInput(entityId, 2));

    fixture.transport.push(pushResponse([rejectedResult(first.commandId, 'COMMAND_ID_REUSED', false, 409)]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]).toMatchObject({ code: 'COMMAND_ID_REUSED', cascaded: 1 });

    const rows = await readRows(fixture.db);
    expect(rowOf(rows, first.commandId).state).toBe('REJECTED');
    expect(rowOf(rows, second.commandId).state).toBe('REJECTED');

    // Повтора нет: ни второго запроса, ни паузы.
    expect(fixture.transport.requests).toHaveLength(1);
    expect(fixture.sleeps).toEqual([]);
  });
});

describe('новые переходы репозитория (AC6, AC7)', () => {
  it('rejects dependents in the same transaction and leaves earlier terminal rows alone', async () => {
    fixture = await openPushFixture();

    const entityId = '01JNOTE-TERMINAL-GUARD';
    const applied = await fixture.enqueue(createNoteInput(entityId));
    const rejected = await fixture.enqueue(deleteNoteInput(entityId, 2));
    const dependent = await fixture.enqueue(restoreNoteInput(entityId, 3));

    await markInFlight(fixture.db.driver, [applied.commandId]);
    await markApplied(fixture.db.driver, applied.commandId);
    await markInFlight(fixture.db.driver, [rejected.commandId]);

    const outcome = await rejectWithDependents(fixture.db.driver, rejected.commandId);

    expect(outcome).toEqual({ rejected: true, cascaded: 1 });

    const rows = await readRows(fixture.db);
    // Применённая команда — терминальная: её исход уже состоялся.
    expect(rowOf(rows, applied.commandId).state).toBe('APPLIED');
    expect(rowOf(rows, rejected.commandId).state).toBe('REJECTED');
    expect(rowOf(rows, dependent.commandId).state).toBe('REJECTED');

    // Повторный вызов ничего не делает: строка уже не `IN_FLIGHT`.
    expect(await rejectWithDependents(fixture.db.driver, rejected.commandId)).toEqual({
      rejected: false,
      cascaded: 0,
    });
  });

  it('refuses to cascade from a row that never left the device', async () => {
    fixture = await openPushFixture();

    const entityId = '01JNOTE-NOT-IN-FLIGHT';
    const pending = await fixture.enqueue(createNoteInput(entityId));
    await fixture.enqueue(deleteNoteInput(entityId, 2));

    expect(await rejectWithDependents(fixture.db.driver, pending.commandId)).toEqual({
      rejected: false,
      cascaded: 0,
    });

    const rows = await readRows(fixture.db);
    expect(rows.every((row) => row.state === 'PENDING')).toBe(true);
  });

  it('bumps attempts only for rows already in flight', async () => {
    fixture = await openPushFixture();

    const inFlight = await fixture.enqueue(createNoteInput('01JNOTE-BUMP-A'));
    const pending = await fixture.enqueue(createNoteInput('01JNOTE-BUMP-B'));

    await markInFlight(fixture.db.driver, [inFlight.commandId]);

    expect(await bumpAttempts(fixture.db.driver, [inFlight.commandId, pending.commandId])).toBe(1);

    const rows = await readRows(fixture.db);
    expect(rowOf(rows, inFlight.commandId).attempts).toBe(2);
    expect(rowOf(rows, pending.commandId).attempts).toBe(0);
    expect(rowOf(rows, inFlight.commandId).payload_json).toBe(inFlight.payloadJson);
  });

  it('returns exactly the batch rows to PENDING and keeps their bytes', async () => {
    fixture = await openPushFixture();

    const first = await fixture.enqueue(createNoteInput('01JNOTE-PENDING-A'));
    const second = await fixture.enqueue(createNoteInput('01JNOTE-PENDING-B'));
    const untouched = await fixture.enqueue(createNoteInput('01JNOTE-PENDING-C'));

    await markInFlight(fixture.db.driver, [first.commandId, second.commandId]);

    expect(await markPendingBatch(fixture.db.driver, [first.commandId, second.commandId])).toBe(2);

    const rows = await readRows(fixture.db);
    expect(rowOf(rows, first.commandId).state).toBe('PENDING');
    expect(rowOf(rows, second.commandId).state).toBe('PENDING');
    expect(rowOf(rows, untouched.commandId).state).toBe('PENDING');
    expect(rowOf(rows, first.commandId).payload_json).toBe(first.payloadJson);
    expect(rowOf(rows, first.commandId).attempts).toBe(1);

    // Повторный вызов идемпотентен: в полёте строк нет.
    expect(await markPendingBatch(fixture.db.driver, [first.commandId])).toBe(0);
  });
});

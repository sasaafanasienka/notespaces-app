/**
 * Коалесценция: замена только неотправленной команды (E6-S2, AC4; AD-29, AD-31).
 *
 * Доказывается на настоящей базе: `PENDING`/`attempts = 0` заменяется новой
 * командой с новым ULID в одной транзакции, а любое другое состояние
 * (`IN_FLIGHT`, `PARKED`, `RESOLVED`, `APPLIED`, `REJECTED`) или `attempts > 0`
 * оставляет прежнюю строку нетронутой и добавляет новую отдельной. Отдельно
 * проверяется атомарность: падение внутри транзакции не оставляет очередь без
 * прежнего намерения.
 *
 * Тесты без сети (NFR2): только SQLite на временном файле.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { fenceNotes, resetFenceForTests } from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  cancelUnsentScheduleIntent,
  coalesceCommand,
  enqueueCommand,
  markApplied,
  markInFlight,
  markParked,
  markPending,
  markRejected,
  markResolved,
  nextBatch,
  readCommand,
  type EnqueueCommandInput,
  type OutboxState,
} from '..';
import {
  commandIds,
  countRows,
  createNoteInput,
  deleteNoteInput,
  deleteScheduleInput,
  putScheduleInput,
  readRows,
  scheduleValue,
  TEST_SCHEDULE_ID_2,
} from './support';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
  // Fence — модульный набор: без сброса следующий тест увидел бы отозванную заметку.
  resetFenceForTests();
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Ставит прежнюю команду и доводит её до нужного состояния штатными переходами. */
async function seedInState(
  database: Db,
  input: EnqueueCommandInput,
  state: OutboxState | 'PENDING_WITH_ATTEMPT',
): Promise<string> {
  const stored = await enqueueCommand(database.driver, input, {
    createCommandId: commandIds(),
  });

  switch (state) {
    case 'PENDING':
      return stored.commandId;
    case 'PENDING_WITH_ATTEMPT':
      await markInFlight(database.driver, [stored.commandId]);
      await markPending(database.driver, stored.commandId);
      return stored.commandId;
    case 'IN_FLIGHT':
      await markInFlight(database.driver, [stored.commandId]);
      return stored.commandId;
    case 'APPLIED':
      await markInFlight(database.driver, [stored.commandId]);
      await markApplied(database.driver, stored.commandId);
      return stored.commandId;
    case 'PARKED':
      await markInFlight(database.driver, [stored.commandId]);
      await markParked(database.driver, stored.commandId, '{"currentVersion":2}');
      return stored.commandId;
    case 'RESOLVED':
      await markInFlight(database.driver, [stored.commandId]);
      await markParked(database.driver, stored.commandId, '{"currentVersion":2}');
      await markResolved(database.driver, stored.commandId);
      return stored.commandId;
    case 'REJECTED':
      await markInFlight(database.driver, [stored.commandId]);
      await markRejected(database.driver, stored.commandId);
      return stored.commandId;
    default:
      throw new Error(`Unsupported seed state: ${String(state)}`);
  }
}

describe('коалесценция заменяет неотправленную команду (AC4)', () => {
  it('replaces PENDING with attempts = 0 by a new command with a new ULID', async () => {
    const database = await openDatabase();
    const previous = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE', 1), {
      createCommandId: commandIds(),
    });

    const result = await coalesceCommand(database.driver, deleteNoteInput('01JNOTE', 5), {
      createCommandId: commandIds(),
    });

    expect(result.replaced).toBe(1);
    expect(result.command.commandId).not.toBe(previous.commandId);
    expect(result.command.entityId).toBe('01JNOTE');
    expect(result.command.state).toBe('PENDING');
    expect(result.command.attempts).toBe(0);

    // Прежняя строка удалена, новая — единственная.
    expect(await countRows(database)).toBe(1);
    expect(await readCommand(database.driver, previous.commandId)).toBeNull();
    expect(await readCommand(database.driver, result.command.commandId)).toMatchObject({
      commandId: result.command.commandId,
      payloadJson: result.command.payloadJson,
    });
  });

  it('never merges payloads: the stored bytes are only the new intent', async () => {
    const database = await openDatabase();
    const previous = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE', 1), {
      createCommandId: commandIds(),
    });

    const result = await coalesceCommand(database.driver, deleteNoteInput('01JNOTE', 9), {
      createCommandId: commandIds(),
    });
    const rows = await readRows(database);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload_json).toBe(result.command.payloadJson);
    // Старая `baseVersion` не «улучшена» и не дописана рядом: намерение одно.
    expect(rows[0]?.payload_json).not.toContain('"baseVersion":1');
    expect(rows[0]?.payload_json).toContain('"baseVersion":9');
    expect(rows[0]?.payload_json).not.toBe(previous.payloadJson);
  });

  it('replaces only the newest unsent command of the same kind', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();
    const created = await enqueueCommand(database.driver, createNoteInput('01JNOTE'), {
      createCommandId: nextCommandId,
    });
    await enqueueCommand(database.driver, deleteNoteInput('01JNOTE', 1), {
      createCommandId: nextCommandId,
    });
    await enqueueCommand(database.driver, createNoteInput('01JOTHER'), {
      createCommandId: nextCommandId,
    });

    const result = await coalesceCommand(database.driver, deleteNoteInput('01JNOTE', 2), {
      createCommandId: nextCommandId,
    });

    // Заменён ровно один прежний `DELETE_NOTE`; `CREATE_NOTE` той же заметки живёт:
    // иначе сервер получил бы удаление заметки, которой у него ещё нет.
    expect(result.replaced).toBe(1);
    expect(await countRows(database)).toBe(3);
    expect(await readCommand(database.driver, created.commandId)).toMatchObject({
      commandId: created.commandId,
      state: 'PENDING',
    });
    expect((await readRows(database)).map((row) => row.type).sort()).toEqual([
      'CREATE_NOTE',
      'CREATE_NOTE',
      'DELETE_NOTE',
    ]);
  });

  it('does not replace a command of another kind', async () => {
    const database = await openDatabase();
    const created = await enqueueCommand(database.driver, createNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    const result = await coalesceCommand(database.driver, deleteNoteInput('01JNOTE', 1), {
      createCommandId: commandIds(),
    });

    // Разное намерение — разные строки: `CREATE_NOTE` не вытесняется удалением.
    expect(result.replaced).toBe(0);
    expect(await countRows(database)).toBe(2);
    expect(await readCommand(database.driver, created.commandId)).not.toBeNull();
    // Ожидание переписано в E7-S3 (AC5): батч отдаёт не более одной команды на
    // ветку, поэтому `DELETE_NOTE` той же заметки уходит следующим проходом.
    expect((await nextBatch(database.driver)).commands.map((command) => command.type)).toEqual([
      'CREATE_NOTE',
    ]);
  });

  it('does not renumber the rows that stay (AC4)', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();
    await enqueueCommand(database.driver, createNoteInput('01JNOTE'), {
      createCommandId: nextCommandId,
    });
    const neighbour = await enqueueCommand(database.driver, createNoteInput('01JOTHER'), {
      createCommandId: nextCommandId,
    });
    const neighbourRowId = (await readRows(database)).find(
      (row) => row.command_id === neighbour.commandId,
    )?.rowid;

    await coalesceCommand(database.driver, deleteNoteInput('01JNOTE', 2), {
      createCommandId: nextCommandId,
    });

    const after = await readRows(database);
    expect(after.find((row) => row.command_id === neighbour.commandId)?.rowid).toBe(
      neighbourRowId,
    );
  });
});

describe('коалесценция не трогает отправленное и терминальное (AC4)', () => {
  const blocked: readonly (OutboxState | 'PENDING_WITH_ATTEMPT')[] = [
    'PENDING_WITH_ATTEMPT',
    'IN_FLIGHT',
    'APPLIED',
    'PARKED',
    'RESOLVED',
    'REJECTED',
  ];

  for (const state of blocked) {
    it(`adds a separate command when the entity is ${state}`, async () => {
      const database = await openDatabase();
      const previousId = await seedInState(database, deleteNoteInput('01JNOTE', 1), state);
      const before = await readCommand(database.driver, previousId);
      const rowsBefore = await readRows(database);

      const result = await coalesceCommand(database.driver, deleteNoteInput('01JNOTE', 4), {
        createCommandId: commandIds(),
      });

      expect(result.replaced).toBe(0);
      expect(await countRows(database)).toBe(2);

      // Прежняя строка не заменена и не удалена: те же байты, состояние, попытки.
      expect(await readCommand(database.driver, previousId)).toEqual(before);
      expect((await readRows(database)).find((row) => row.command_id === previousId)).toEqual(
        rowsBefore.find((row) => row.command_id === previousId),
      );
    });
  }

  it('keeps the parked conflict intact when a new intent arrives', async () => {
    const database = await openDatabase();
    const parkedId = await seedInState(database, deleteNoteInput('01JNOTE', 1), 'PARKED');

    await coalesceCommand(database.driver, deleteNoteInput('01JNOTE', 4), {
      createCommandId: commandIds(),
    });

    expect((await readCommand(database.driver, parkedId))?.conflictJson).toBe(
      '{"currentVersion":2}',
    );
  });
});

describe('коалесценция атомарна (AC4, AD-25)', () => {
  it('rolls the replacement back when the insert fails', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();
    const previous = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE', 1), {
      createCommandId: nextCommandId,
    });
    const rowsBefore = await readRows(database);

    // Падение внутри транзакции: триггер обрывает INSERT уже после удаления
    // прежней строки, поэтому откат обязан вернуть её целиком.
    await database.driver.exec(`
      CREATE TRIGGER outbox_fail_insert BEFORE INSERT ON outbox
      BEGIN SELECT RAISE(ABORT, 'insert failed'); END;
    `);

    await expect(
      coalesceCommand(database.driver, deleteNoteInput('01JNOTE', 2), {
        createCommandId: commandIds(),
      }),
    ).rejects.toThrow();

    expect(await readRows(database)).toEqual(rowsBefore);
    expect((await readCommand(database.driver, previous.commandId))?.payloadJson).toBe(
      previous.payloadJson,
    );
  });
});

describe('коалесценция расписания: четыре перехода (E7-S3, AC4)', () => {
  /** Строки намерения расписания: в очереди их должно остаться не больше одной. */
  async function scheduleRows(database: Db): Promise<readonly string[]> {
    return (await readRows(database))
      .filter((row) => row.type === 'PUT_SCHEDULE' || row.type === 'DELETE_SCHEDULE')
      .map((row) => row.command_id);
  }

  it('replaces an unsent PUT with a new PUT and leaves one schedule command', async () => {
    const database = await openDatabase();
    const previous = await enqueueCommand(
      database.driver,
      putScheduleInput('01JNOTE', { schedule: scheduleValue() }),
      { createCommandId: commandIds() },
    );

    const result = await coalesceCommand(
      database.driver,
      putScheduleInput('01JNOTE', {
        noteBaseVersion: 2,
        schedule: scheduleValue({ startDate: '2026-12-01', timezone: 'UTC' }),
      }),
      { createCommandId: commandIds() },
    );

    expect(result.replaced).toBe(1);
    expect(result.command.type).toBe('PUT_SCHEDULE');
    expect(result.command.commandId).not.toBe(previous.commandId);
    expect(await readCommand(database.driver, previous.commandId)).toBeNull();
    expect(await scheduleRows(database)).toEqual([result.command.commandId]);
    // Старые байты не «дополнены»: в очереди только новое намерение.
    const rows = await readRows(database);
    expect(rows[0]?.payload_json).toBe(result.command.payloadJson);
    expect(rows[0]?.payload_json).toContain('"startDate":"2026-12-01"');
    expect(rows[0]?.payload_json).not.toContain('"startDate":"2026-11-14"');
  });

  it('replaces an unsent DELETE with a new DELETE', async () => {
    const database = await openDatabase();
    const previous = await enqueueCommand(
      database.driver,
      deleteScheduleInput('01JNOTE', 3),
      { createCommandId: commandIds() },
    );

    const result = await coalesceCommand(
      database.driver,
      deleteScheduleInput('01JNOTE', 9),
      { createCommandId: commandIds() },
    );

    expect(result.replaced).toBe(1);
    expect(result.command.type).toBe('DELETE_SCHEDULE');
    expect(await readCommand(database.driver, previous.commandId)).toBeNull();
    expect(await scheduleRows(database)).toEqual([result.command.commandId]);
    expect(result.command.payloadJson).toContain('"noteBaseVersion":9');
  });

  it('replaces an unsent DELETE with a PUT and back (DELETE→PUT, PUT→DELETE)', async () => {
    const database = await openDatabase();
    await enqueueCommand(database.driver, deleteScheduleInput('01JNOTE', 1), {
      createCommandId: commandIds(),
    });

    const put = await coalesceCommand(
      database.driver,
      putScheduleInput('01JNOTE', { noteBaseVersion: 2 }),
      { createCommandId: commandIds() },
    );
    expect(put.replaced).toBe(1);
    expect(put.command.type).toBe('PUT_SCHEDULE');
    expect(await scheduleRows(database)).toEqual([put.command.commandId]);

    const remove = await coalesceCommand(database.driver, deleteScheduleInput('01JNOTE', 2), {
      createCommandId: commandIds(),
    });
    expect(remove.replaced).toBe(1);
    expect(remove.command.type).toBe('DELETE_SCHEDULE');
    expect(await scheduleRows(database)).toEqual([remove.command.commandId]);
  });

  it('blocks replacement when the schedule intent already has history', async () => {
    const database = await openDatabase();
    const sent = await enqueueCommand(
      database.driver,
      putScheduleInput('01JNOTE', { noteBaseVersion: 1 }),
      { createCommandId: commandIds() },
    );

    await markInFlight(database.driver, [sent.commandId]);
    await markApplied(database.driver, sent.commandId);

    const result = await coalesceCommand(
      database.driver,
      putScheduleInput('01JNOTE', { noteBaseVersion: 2 }),
      { createCommandId: commandIds() },
    );

    // Отправленное намерение — история: новая команда встаёт отдельной строкой.
    expect(result.replaced).toBe(0);
    expect(await readCommand(database.driver, sent.commandId)).toMatchObject({
      state: 'APPLIED',
      payloadJson: sent.payloadJson,
    });
    expect([...(await scheduleRows(database))].sort()).toEqual(
      [sent.commandId, result.command.commandId].sort(),
    );
  });

  it('does not touch a DELETE_NOTE of the same note (different intent)', async () => {
    const database = await openDatabase();
    const remove = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE', 4), {
      createCommandId: commandIds(),
    });
    const put = await enqueueCommand(database.driver, putScheduleInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    const result = await coalesceCommand(
      database.driver,
      putScheduleInput('01JNOTE', {
        noteBaseVersion: 5,
        schedule: scheduleValue({ id: TEST_SCHEDULE_ID_2 }),
      }),
      { createCommandId: commandIds() },
    );

    // Заменено только намерение расписания: заметка и её удаление не тронуты.
    expect(result.replaced).toBe(1);
    expect(await readCommand(database.driver, remove.commandId)).toMatchObject({
      type: 'DELETE_NOTE',
      state: 'PENDING',
    });
    expect(await readCommand(database.driver, put.commandId)).toBeNull();
    expect((await readRows(database)).map((row) => row.type).sort()).toEqual([
      'DELETE_NOTE',
      'PUT_SCHEDULE',
    ]);
  });
});

describe('снятие неотправленного расписания (E7-S3, AC4)', () => {
  it('deletes an unsent PUT so no phantom DELETE is sent', async () => {
    const database = await openDatabase();
    const put = await enqueueCommand(database.driver, putScheduleInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    expect(await cancelUnsentScheduleIntent(database.driver, '01JNOTE')).toBe(true);
    expect(await readCommand(database.driver, put.commandId)).toBeNull();
    expect(await countRows(database)).toBe(0);
  });

  it('is guarded by history and is a no-op on an empty queue', async () => {
    const database = await openDatabase();
    const sent = await enqueueCommand(database.driver, putScheduleInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    await markInFlight(database.driver, [sent.commandId]);
    await markApplied(database.driver, sent.commandId);

    // У намерения есть история: тихо выбросить строку нельзя.
    expect(await cancelUnsentScheduleIntent(database.driver, '01JNOTE')).toBe(false);
    expect(await readCommand(database.driver, sent.commandId)).not.toBeNull();

    expect(await cancelUnsentScheduleIntent(database.driver, '01JNOTE-EMPTY')).toBe(false);
  });

  it('refuses to cancel on a fenced note (AD-32)', async () => {
    const database = await openDatabase();
    await enqueueCommand(database.driver, putScheduleInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    fenceNotes(['01JNOTE'], '01JWORKSPACE0000000000000A');

    await expect(cancelUnsentScheduleIntent(database.driver, '01JNOTE')).rejects.toMatchObject({
      code: 'ACCESS_REVOKED',
    });
    expect(await countRows(database)).toBe(1);
  });
});

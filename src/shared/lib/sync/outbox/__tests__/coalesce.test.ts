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

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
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
import { commandIds, countRows, createNoteInput, deleteNoteInput, readRows } from './support';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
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
    expect((await nextBatch(database.driver)).commands.map((command) => command.type)).toEqual([
      'CREATE_NOTE',
      'DELETE_NOTE',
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

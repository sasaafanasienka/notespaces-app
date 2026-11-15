/**
 * Батч отправки: ≤50, FIFO по `rowid`, блокировка сущности с `PARKED` (E6-S2, AC6;
 * AD-30, AD-31).
 *
 * Проверяется на настоящей базе и на настоящих строках: выборка не мутирует
 * очередь (сравниваются `state`/`attempts`/`rowid` до и после), порядок — порядок
 * вставки, а команда сущности, у которой есть `PARKED`, не попадает в батч ни на
 * одной позиции. Отдельно — что контрактный потолок 100 не подменяет спиновый 50
 * и что пустая очередь даёт пустой батч, а не ошибку.
 *
 * Тесты без сети (NFR2): только SQLite на временном файле.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  enqueueCommand,
  markApplied,
  markInFlight,
  markParked,
  markRejected,
  markResolved,
  nextBatch,
  SYNC_PUSH_BATCH_LIMIT,
  type OutboxBatch,
} from '..';
import { commandIds, countRows, createNoteInput, deleteNoteInput, putScheduleInput, readRows } from './support';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Команды батча одной строкой — так ожидания читаются как порядок. */
function commandIdsOf(batch: OutboxBatch): readonly string[] {
  return batch.commands.map((command) => command.commandId);
}

describe('nextBatch: не более 50 и порядок вставки (AC6)', () => {
  it('returns at most SYNC_PUSH_BATCH_LIMIT of 120 pending commands in rowid order', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();
    const inserted: string[] = [];

    for (let index = 0; index < 120; index += 1) {
      const stored = await enqueueCommand(database.driver, deleteNoteInput(`01JNOTE-${index}`), {
        createCommandId: nextCommandId,
      });
      inserted.push(stored.commandId);
    }

    const batch = await nextBatch(database.driver);

    expect(SYNC_PUSH_BATCH_LIMIT).toBe(50);
    expect(batch.commands).toHaveLength(SYNC_PUSH_BATCH_LIMIT);
    // Контракт допускает 100 (`maxItems`), но спиновый потолок — 50.
    expect(batch.commands.length).toBeLessThan(100);
    expect(commandIdsOf(batch)).toEqual(inserted.slice(0, SYNC_PUSH_BATCH_LIMIT));
    expect(await countRows(database)).toBe(120);
  });

  it('keeps insertion order and gives one command per branch (E7-S3 AC5)', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();
    const order: string[] = [];

    for (const [noteId, version] of [
      ['01JNOTE-A', 1],
      ['01JNOTE-B', 1],
      ['01JNOTE-A', 2],
      ['01JNOTE-B', 2],
    ] as const) {
      const stored = await enqueueCommand(database.driver, deleteNoteInput(noteId, version), {
        createCommandId: nextCommandId,
      });
      order.push(stored.commandId);
    }

    // Ожидание переписано в E7-S3 (AC5): «одна команда на ветку за батч».
    // Раньше выборка отдавала обе команды заметки, теперь вторая команда той же
    // ветки ждёт следующего прохода — отправлять две команды одной ветки в одном
    // батче значило бы решить за сервер, каким будет исход первой.
    expect(commandIdsOf(await nextBatch(database.driver))).toEqual([
      order[0],
      order[1],
    ]);

    // Следующий проход отдаёт вторые команды тех же заметок в порядке вставки.
    await markInFlight(database.driver, [order[0] as string, order[1] as string]);
    await markApplied(database.driver, order[0] as string);
    await markApplied(database.driver, order[1] as string);

    expect(commandIdsOf(await nextBatch(database.driver))).toEqual([
      order[2],
      order[3],
    ]);
  });

  it('does not reorder the queue when a middle row is deleted', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();
    const ids: string[] = [];

    for (const noteId of ['01JNOTE-A', '01JNOTE-B', '01JNOTE-C', '01JNOTE-D']) {
      const stored = await enqueueCommand(database.driver, deleteNoteInput(noteId), {
        createCommandId: nextCommandId,
      });
      ids.push(stored.commandId);
    }

    // Удаление середины очереди: порядок оставшихся задаёт rowid, а не позиция.
    await database.driver.run('DELETE FROM outbox WHERE command_id = ?', [ids[1] as string]);

    expect(commandIdsOf(await nextBatch(database.driver))).toEqual([
      ids[0],
      ids[2],
      ids[3],
    ]);
  });

  it('is a read-only selection: no state, attempts or rowid changes', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    for (let index = 0; index < 5; index += 1) {
      await enqueueCommand(database.driver, deleteNoteInput(`01JNOTE-${index}`), {
        createCommandId: nextCommandId,
      });
    }

    const before = await readRows(database);
    const batch = await nextBatch(database.driver);
    const after = await readRows(database);

    expect(batch.commands).toHaveLength(5);
    expect(after).toEqual(before);
    expect(after.every((row) => row.state === 'PENDING')).toBe(true);
    expect(after.every((row) => row.attempts === 0)).toBe(true);
  });

  it('returns an empty batch for an empty queue', async () => {
    const database = await openDatabase();

    expect(await nextBatch(database.driver)).toEqual({ commands: [] });
  });

  it('never returns more than 50 even when asked for the contract maximum', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    for (let index = 0; index < 60; index += 1) {
      await enqueueCommand(database.driver, deleteNoteInput(`01JNOTE-${index}`), {
        createCommandId: nextCommandId,
      });
    }

    expect((await nextBatch(database.driver, 100)).commands).toHaveLength(50);
    expect((await nextBatch(database.driver, 3)).commands).toHaveLength(3);
    expect((await nextBatch(database.driver, 0)).commands).toHaveLength(0);
  });
});

describe('nextBatch: кого не выбирают (AC6, AC7)', () => {
  it('leaves out APPLIED, RESOLVED, REJECTED and IN_FLIGHT rows', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();
    const stored = async (noteId: string) =>
      enqueueCommand(database.driver, deleteNoteInput(noteId), {
        createCommandId: nextCommandId,
      });

    const applied = await stored('01JNOTE-APPLIED');
    const rejected = await stored('01JNOTE-REJECTED');
    const parked = await stored('01JNOTE-PARKED');
    const resolved = await stored('01JNOTE-RESOLVED');
    const inFlight = await stored('01JNOTE-IN-FLIGHT');
    const pending = await stored('01JNOTE-PENDING');

    await markInFlight(database.driver, [
      applied.commandId,
      rejected.commandId,
      parked.commandId,
      resolved.commandId,
      inFlight.commandId,
    ]);
    await markApplied(database.driver, applied.commandId);
    await markRejected(database.driver, rejected.commandId);
    await markParked(database.driver, parked.commandId, '{"currentVersion":2}');
    await markResolved(database.driver, parked.commandId);

    expect(commandIdsOf(await nextBatch(database.driver))).toEqual([pending.commandId]);
  });

  it('leaves out every command of an entity that has a PARKED row (AD-31)', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    const parked = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-BLOCKED', 1), {
      createCommandId: nextCommandId,
    });
    // Следующая команда той же сущности ждёт резолюции, хотя сама `PENDING`.
    const waiting = await enqueueCommand(
      database.driver,
      deleteNoteInput('01JNOTE-BLOCKED', 2),
      { createCommandId: nextCommandId },
    );
    const independent = await enqueueCommand(
      database.driver,
      createNoteInput('01JNOTE-FREE'),
      { createCommandId: nextCommandId },
    );

    await markInFlight(database.driver, [parked.commandId]);
    await markParked(database.driver, parked.commandId, '{"currentVersion":3}');

    const batch = await nextBatch(database.driver);

    expect(commandIdsOf(batch)).toEqual([independent.commandId]);
    expect(commandIdsOf(batch)).not.toContain(waiting.commandId);
    expect((await readRows(database)).find((row) => row.command_id === waiting.commandId)?.state).toBe(
      'PENDING',
    );
  });

  it('excludes the blocked entity wherever it sits in the queue', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    const blocked = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-BLOCKED'), {
      createCommandId: nextCommandId,
    });
    const tail = await enqueueCommand(database.driver, createNoteInput('01JNOTE-BLOCKED'), {
      createCommandId: nextCommandId,
    });

    await markInFlight(database.driver, [blocked.commandId]);
    await markParked(database.driver, blocked.commandId, '{"currentVersion":4}');

    // Вторая команда сущности стоит позже и в самом конце очереди — но не в батче.
    expect(commandIdsOf(await nextBatch(database.driver))).toEqual([]);
    expect(await countRows(database)).toBe(2);
    expect((await readRows(database)).find((row) => row.command_id === tail.commandId)).toBeDefined();
  });
});

describe('nextBatch: одна команда на ветку (E7-S3, AC5)', () => {
  it('sends the first command of the note branch and waits with the schedule one', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    // Обе команды адресованы одной заметке (`entity_id = noteId`), но это две
    // команды одной ветки: в один батч уходит только первая по `rowid`.
    const remove = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-BRANCH', 1), {
      createCommandId: nextCommandId,
    });
    const put = await enqueueCommand(database.driver, putScheduleInput('01JNOTE-BRANCH', {
      noteBaseVersion: 2,
    }), { createCommandId: nextCommandId });

    expect(commandIdsOf(await nextBatch(database.driver))).toEqual([remove.commandId]);

    await markInFlight(database.driver, [remove.commandId]);
    await markApplied(database.driver, remove.commandId);

    // Следующий проход отдаёт расписание — ветка та же, но первая уже терминальна.
    expect(commandIdsOf(await nextBatch(database.driver))).toEqual([put.commandId]);
  });

  it('does not give any command of a note whose schedule branch is PARKED', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    const parked = await enqueueCommand(database.driver, putScheduleInput('01JNOTE-PARK-BRANCH', {
      noteBaseVersion: 1,
    }), { createCommandId: nextCommandId });
    const waiting = await enqueueCommand(
      database.driver,
      deleteNoteInput('01JNOTE-PARK-BRANCH', 2),
      { createCommandId: nextCommandId },
    );
    const independent = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-ELSEWHERE', 1), {
      createCommandId: nextCommandId,
    });

    await markInFlight(database.driver, [parked.commandId]);
    await markParked(database.driver, parked.commandId, '{"currentVersion":4}');

    // Ветка заметки паркована: ни расписание, ни жизненный цикл не уходят.
    expect(commandIdsOf(await nextBatch(database.driver))).toEqual([independent.commandId]);
    expect((await readRows(database)).find((row) => row.command_id === waiting.commandId)?.state).toBe(
      'PENDING',
    );
  });
});

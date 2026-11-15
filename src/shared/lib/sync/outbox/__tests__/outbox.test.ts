/**
 * Очередь намерения: постановка, неизменяемость байтов, переходы, рестарт
 * (E6-S2, AC2, AC3, AC5, AC7; AD-25, AD-29, AD-31).
 *
 * Что доказывается на настоящей базе (NFR2, без сети):
 * - `payload_json` — полный `SyncCommand` контракта, сериализованный один раз, а
 *   `command_id`/`type`/`entity_id` с ним совпадают; расхождение — типизированный
 *   `OUTBOX_ENTITY_MISMATCH`, в том числе для строки, испорченной прямым SQL;
 * - ни одна операция среза не меняет payload: это проверяется и сканом исходников
 *   (`UPDATE outbox` только по `state`/`attempts`/`conflict_json`), и поведением
 *   (байты до и после каждого перехода равны);
 * - переходы разрешены ровно те, что названы в AC7, терминальные строки не
 *   меняются;
 * - `recoverInFlight()` возвращает `IN_FLIGHT` в `PENDING` теми же байтами,
 *   сохраняя `attempts` и `conflict_json`, и идемпотентен.
 *
 * Тесты не логируют payload и не сравнивают текст заметки: только идентификаторы,
 * состояния и длины строк (AD-39).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { openTestDatabase } from '@/test/database';
import type { Db } from '@/shared/lib/storage';

import * as outbox from '..';
import {
  assertDerivedColumns,
  canonicalJson,
  commandBranch,
  commandBranchOfType,
  commandTypesInBranch,
  deriveEntityId,
  enqueueCommand,
  listByEntity,
  listUnfinished,
  markApplied,
  markInFlight,
  markParked,
  markPending,
  markRejected,
  markResolved,
  OUTBOX_ERROR_CODES,
  OutboxError,
  readCommand,
  recoverInFlight,
  type OutboxSyncCommand,
  type PutScheduleValue,
} from '..';
import {
  commandIds,
  countRows,
  createNoteInput,
  deleteNoteInput,
  patchOccurrenceInput,
  readRows,
  restoreNoteInput,
  TEST_CHECKLIST_ITEM_ID,
  TEST_OCCURRENCE_ID,
  TEST_WORKSPACE_ID,
} from './support';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Ожидание типизированного отказа очереди. */
async function rejectionOf(run: () => Promise<unknown>): Promise<OutboxError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(OutboxError);

    return error as OutboxError;
  }

  throw new Error('Expected the outbox call to reject');
}

describe('постановка: payload — полный SyncCommand (AC2)', () => {
  it('stores CREATE_NOTE as the contract command with derived columns', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();
    const commandId = nextCommandId();

    const stored = await enqueueCommand(database.driver, createNoteInput('01JNOTE'), {
      createCommandId: () => commandId,
    });

    expect(stored.state).toBe('PENDING');
    expect(stored.attempts).toBe(0);
    expect(stored.conflictJson).toBeNull();
    expect(stored.entityId).toBe('01JNOTE');
    expect(stored.type).toBe('CREATE_NOTE');

    // Payload — ровно команда контракта: без обёрток и без «удобных» полей.
    expect(JSON.parse(stored.payloadJson)).toEqual({
      commandId,
      type: 'CREATE_NOTE',
      workspaceId: TEST_WORKSPACE_ID,
      note: { id: '01JNOTE', type: 'TEXT', contentSchemaVersion: 1 },
    });

    const rows = await readRows(database);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.command_id).toBe(commandId);
    expect(rows[0]?.entity_id).toBe('01JNOTE');
    expect(rows[0]?.type).toBe('CREATE_NOTE');
    expect(rows[0]?.state).toBe('PENDING');
    expect(rows[0]?.attempts).toBe(0);
    expect(rows[0]?.conflict_json).toBeNull();
  });

  it('stores DELETE_NOTE and RESTORE_NOTE with noteId as the entity', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    const deleted = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE', 7), {
      createCommandId: nextCommandId,
    });
    const restored = await enqueueCommand(database.driver, restoreNoteInput('01JNOTE', 8), {
      createCommandId: nextCommandId,
    });

    expect(deleted.entityId).toBe('01JNOTE');
    expect(restored.entityId).toBe('01JNOTE');
    expect(JSON.parse(deleted.payloadJson)).toEqual({
      commandId: deleted.commandId,
      type: 'DELETE_NOTE',
      noteId: '01JNOTE',
      baseVersion: 7,
    });
    expect(JSON.parse(restored.payloadJson)).toEqual({
      commandId: restored.commandId,
      type: 'RESTORE_NOTE',
      noteId: '01JNOTE',
      baseVersion: 8,
    });
  });

  it('serializes once: the stored bytes are the canonical form of the command', async () => {
    const database = await openDatabase();

    const stored = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    // Повторная сериализация того же объекта (другой экземпляр) даёт те же байты.
    expect(canonicalJson(JSON.parse(stored.payloadJson) as OutboxSyncCommand)).toBe(
      stored.payloadJson,
    );

    const rows = await readRows(database);
    expect(rows[0]?.payload_json).toBe(stored.payloadJson);
  });

  it('keeps commandId and entityId in different identifier spaces (AD-29)', async () => {
    const database = await openDatabase();

    const stored = await enqueueCommand(database.driver, createNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    expect(stored.commandId).not.toBe(stored.entityId);
    expect(stored.payloadJson).toContain('commandId');
    // `entityId` в payload не появляется: это производный индекс, а не поле команды.
    expect(stored.payloadJson).not.toContain('entityId');
  });

  it('gives a changed intent new bytes under a new ULID', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    const first = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE', 1), {
      createCommandId: nextCommandId,
    });
    const second = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE', 2), {
      createCommandId: nextCommandId,
    });

    expect(second.commandId).not.toBe(first.commandId);
    expect(second.payloadJson).not.toBe(first.payloadJson);

    // Обе строки живы: изменение намерения не правит прежнюю команду.
    expect(await countRows(database)).toBe(2);
    expect(await readCommand(database.driver, first.commandId)).toMatchObject({
      commandId: first.commandId,
      payloadJson: first.payloadJson,
    });
  });
});

describe('колонки-индексы сверены с payload (AC2)', () => {
  const payload = canonicalJson({
    commandId: '01JCMD',
    type: 'DELETE_NOTE',
    noteId: '01JNOTE',
    baseVersion: 1,
  });

  it('accepts a payload whose columns agree', () => {
    expect(() =>
      assertDerivedColumns({
        commandId: '01JCMD',
        entityId: '01JNOTE',
        type: 'DELETE_NOTE',
        payloadJson: payload,
      }),
    ).not.toThrow();
  });

  it('rejects a disagreement on every derived column', () => {
    for (const mismatch of [
      { commandId: '01JOTHER', entityId: '01JNOTE', type: 'DELETE_NOTE' },
      { commandId: '01JCMD', entityId: '01JOTHER', type: 'DELETE_NOTE' },
      { commandId: '01JCMD', entityId: '01JNOTE', type: 'RESTORE_NOTE' },
    ]) {
      expect(() => assertDerivedColumns({ ...mismatch, payloadJson: payload })).toThrow(
        OutboxError,
      );

      try {
        assertDerivedColumns({ ...mismatch, payloadJson: payload });
      } catch (error) {
        expect((error as OutboxError).code).toBe(OUTBOX_ERROR_CODES.entityMismatch);
      }
    }
  });

  it('rejects a payload that is not a JSON object', () => {
    expect(() =>
      assertDerivedColumns({
        commandId: '01JCMD',
        entityId: '01JNOTE',
        type: 'DELETE_NOTE',
        payloadJson: 'not json',
      }),
    ).toThrow(OutboxError);
  });

  it('refuses to read a row corrupted by direct SQL', async () => {
    const database = await openDatabase();

    await database.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JCMD', '01JOTHER', 'DELETE_NOTE', payload, 'PENDING', 0],
    );

    const failure = await rejectionOf(() => readCommand(database.driver, '01JCMD'));

    expect(failure.code).toBe(OUTBOX_ERROR_CODES.entityMismatch);
  });

  it('refuses a command type outside the contract (AD-38)', async () => {
    const database = await openDatabase();
    // E7-S4: все шесть типов контракта поддержаны, поэтому «неотправляемый» тип
    // проверяется на значении вне контракта: очередь не угадывает ветку и
    // `entity_id` для того, чего не знает.
    const future = canonicalJson({
      commandId: '01JCMD',
      type: 'FUTURE_COMMAND',
      noteId: '01JNOTE',
    });

    await database.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JCMD', '01JNOTE', 'FUTURE_COMMAND', future, 'PENDING', 0],
    );

    const failure = await rejectionOf(() => readCommand(database.driver, '01JCMD'));

    expect(failure.code).toBe(OUTBOX_ERROR_CODES.unsupportedCommand);
  });

  it('derives entityId for the six supported commands and refuses the rest', () => {
    const supported = {
      commandId: '01JCMD',
      type: 'CREATE_NOTE',
      workspaceId: TEST_WORKSPACE_ID,
      note: { id: '01JNOTE', type: 'TEXT', contentSchemaVersion: 1 },
    } as const;

    expect(deriveEntityId(supported)).toBe('01JNOTE');

    // E7-S3: обе команды расписания адресуются заметкой (AD-21), поэтому
    // `entity_id` у них — `noteId`, а не идентификатор расписания.
    expect(
      deriveEntityId({
        commandId: '01JCMD',
        type: 'PUT_SCHEDULE',
        noteId: '01JNOTE',
        noteBaseVersion: 3,
        baseSchedule: null,
        schedule: { id: '01JSCHEDULE000000000000000', startDate: '2026-11-14', timezone: 'UTC' },
      }),
    ).toBe('01JNOTE');
    expect(
      deriveEntityId({
        commandId: '01JCMD',
        type: 'DELETE_SCHEDULE',
        noteId: '01JNOTE',
        noteBaseVersion: 3,
      }),
    ).toBe('01JNOTE');

    // E7-S4: occurrence — отдельный агрегат, его `entity_id` — серверный id
    // occurrence, а не заметка (AD-49).
    expect(
      deriveEntityId({
        commandId: '01JCMD',
        type: 'PATCH_OCCURRENCE',
        occurrenceId: TEST_OCCURRENCE_ID,
        baseVersion: 2,
        base: { status: 'ACTIVE' },
        changes: { status: 'SKIPPED' },
      }),
    ).toBe(TEST_OCCURRENCE_ID);

    expect(() =>
      deriveEntityId({ commandId: '01JCMD', type: 'FUTURE_COMMAND' } as unknown as OutboxSyncCommand),
    ).toThrow(OutboxError);
  });

  it('declares the branch for every contract type in one place (AD-49)', () => {
    // Ветка — явная функция типа, а не «наверное, заметка»: `PATCH_OCCURRENCE`
    // объявлен в ветке occurrence ещё до E7-S4, чтобы не уехать в чужую ветку.
    for (const type of [
      'CREATE_NOTE',
      'DELETE_NOTE',
      'RESTORE_NOTE',
      'PUT_SCHEDULE',
      'DELETE_SCHEDULE',
    ] as const) {
      expect(commandBranchOfType(type)).toBe('note');
    }

    expect(commandBranchOfType('PATCH_OCCURRENCE')).toBe('occurrence');

    // Та же функция для готовой команды контракта: единственный вход — `type`,
    // поэтому объект и строка типа не могут разойтись.
    expect(
      commandBranch({
        commandId: '01JCMD',
        type: 'PUT_SCHEDULE',
        noteId: '01JNOTE',
        noteBaseVersion: 1,
        baseSchedule: null,
        schedule: { id: '01K8E9J6DGNQ4X2ZH4T7W3C5YM', startDate: '2026-11-14', timezone: 'UTC' },
      }),
    ).toBe('note');

    expect(commandTypesInBranch('occurrence')).toEqual(['PATCH_OCCURRENCE']);
    expect(commandTypesInBranch('note')).toEqual([
      'CREATE_NOTE',
      'DELETE_NOTE',
      'RESTORE_NOTE',
      'PUT_SCHEDULE',
      'DELETE_SCHEDULE',
    ]);
    expect(() => commandBranchOfType('FUTURE_COMMAND')).toThrow(OutboxError);
  });

  it('stores PUT_SCHEDULE and DELETE_SCHEDULE with noteId as the entity (AC1, AC2)', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();
    const schedule: PutScheduleValue = {
      id: '01JSCHEDULE0000000000000',
      startDate: '2026-11-14',
      timezone: 'Europe/Warsaw',
      recurrence: { frequency: 'WEEKLY', interval: 2, weekdays: ['MO'], end: null },
    };

    const put = await enqueueCommand(
      database.driver,
      {
        type: 'PUT_SCHEDULE',
        noteId: '01JNOTE',
        noteBaseVersion: 7,
        baseSchedule: null,
        schedule,
      },
      { createCommandId: nextCommandId },
    );
    const remove = await enqueueCommand(
      database.driver,
      { type: 'DELETE_SCHEDULE', noteId: '01JNOTE', noteBaseVersion: 8 },
      { createCommandId: nextCommandId },
    );

    expect(put.entityId).toBe('01JNOTE');
    expect(remove.entityId).toBe('01JNOTE');
    expect(JSON.parse(put.payloadJson)).toEqual({
      commandId: put.commandId,
      type: 'PUT_SCHEDULE',
      noteId: '01JNOTE',
      noteBaseVersion: 7,
      baseSchedule: null,
      schedule,
    });
    // Поля «id расписания» в удалении нет: контракт его не объявляет.
    expect(JSON.parse(remove.payloadJson)).toEqual({
      commandId: remove.commandId,
      type: 'DELETE_SCHEDULE',
      noteId: '01JNOTE',
      noteBaseVersion: 8,
    });

    // Один и тот же вход дважды даёт те же байты: payload сериализуется один раз.
    expect(canonicalJson(JSON.parse(put.payloadJson) as OutboxSyncCommand)).toBe(put.payloadJson);
  });

  it('stores PATCH_OCCURRENCE with occurrenceId as the entity and no note in the payload (E7-S4, AC1)', async () => {
    const database = await openDatabase();

    const command = await enqueueCommand(database.driver, {
      ...patchOccurrenceInput(TEST_OCCURRENCE_ID, {
        noteId: '01JNOTE',
        baseVersion: 5,
        base: { checklistState: { [TEST_CHECKLIST_ITEM_ID]: true } },
        changes: { checklistState: { [TEST_CHECKLIST_ITEM_ID]: false } },
      }),
    }, { createCommandId: commandIds() });

    expect(command.entityId).toBe(TEST_OCCURRENCE_ID);
    expect(JSON.parse(command.payloadJson)).toEqual({
      commandId: command.commandId,
      type: 'PATCH_OCCURRENCE',
      occurrenceId: TEST_OCCURRENCE_ID,
      baseVersion: 5,
      base: { checklistState: { [TEST_CHECKLIST_ITEM_ID]: true } },
      changes: { checklistState: { [TEST_CHECKLIST_ITEM_ID]: false } },
    });

    // `noteId` — область fence, а не поле команды: контракт его не объявляет.
    expect(command.payloadJson).not.toContain('01JNOTE"');
    expect(canonicalJson(JSON.parse(command.payloadJson) as OutboxSyncCommand)).toBe(
      command.payloadJson,
    );
  });
});

describe('чтение очереди: сущность и незавершённые (AC5, AC7)', () => {
  it('lists the rows of one entity in insertion order and nothing else', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    const first = await enqueueCommand(database.driver, createNoteInput('01JNOTE'), {
      createCommandId: nextCommandId,
    });
    const second = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE', 1), {
      createCommandId: nextCommandId,
    });
    await enqueueCommand(database.driver, createNoteInput('01JOTHER'), {
      createCommandId: nextCommandId,
    });

    const entityRows = await listByEntity(database.driver, '01JNOTE');

    expect(entityRows.map((row) => row.commandId)).toEqual([
      first.commandId,
      second.commandId,
    ]);
    expect(entityRows.every((row) => row.entityId === '01JNOTE')).toBe(true);
  });

  it('lists every unfinished row and drops terminal ones', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    const pending = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-P'), {
      createCommandId: nextCommandId,
    });
    const inFlight = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-F'), {
      createCommandId: nextCommandId,
    });
    const parked = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-K'), {
      createCommandId: nextCommandId,
    });
    const applied = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-A'), {
      createCommandId: nextCommandId,
    });

    await markInFlight(database.driver, [
      inFlight.commandId,
      parked.commandId,
      applied.commandId,
    ]);
    await markParked(database.driver, parked.commandId, '{"currentVersion":2}');
    await markApplied(database.driver, applied.commandId);

    expect((await listUnfinished(database.driver)).map((row) => row.commandId)).toEqual([
      pending.commandId,
      inFlight.commandId,
      parked.commandId,
    ]);
  });
});

describe('переходы состояний (AC7)', () => {
  it('moves PENDING to IN_FLIGHT, increments attempts and keeps the bytes', async () => {
    const database = await openDatabase();
    const stored = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    await markInFlight(database.driver, [stored.commandId]);

    const after = await readCommand(database.driver, stored.commandId);
    expect(after?.state).toBe('IN_FLIGHT');
    expect(after?.attempts).toBe(1);
    // Те же байты, а не пересобранная команда (AD-29).
    expect(after?.payloadJson).toBe(stored.payloadJson);
  });

  it('follows only the transitions named in AC7', async () => {
    const database = await openDatabase();
    const stored = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    // PENDING → APPLIED напрямую нельзя: команда ещё не уходила.
    expect(await markApplied(database.driver, stored.commandId)).toBe(false);
    expect(await markParked(database.driver, stored.commandId, '{}')).toBe(false);
    expect(await markRejected(database.driver, stored.commandId)).toBe(false);
    expect(await markPending(database.driver, stored.commandId)).toBe(false);
    expect(await markResolved(database.driver, stored.commandId)).toBe(false);

    await markInFlight(database.driver, [stored.commandId]);

    // PENDING → IN_FLIGHT состоялся; IN_FLIGHT → RESOLVED — нет.
    expect(await markResolved(database.driver, stored.commandId)).toBe(false);
    expect(await markPending(database.driver, stored.commandId)).toBe(true);
    expect((await readCommand(database.driver, stored.commandId))?.state).toBe('PENDING');
  });

  it('parks with the conflict stored as-is and resolves only from PARKED', async () => {
    const database = await openDatabase();
    const stored = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });
    const conflict = '{"base":{"version":1},"currentVersion":2,"local":{},"remote":{}}';

    await markInFlight(database.driver, [stored.commandId]);
    expect(await markParked(database.driver, stored.commandId, conflict)).toBe(true);

    const parked = await readCommand(database.driver, stored.commandId);
    expect(parked?.state).toBe('PARKED');
    expect(parked?.conflictJson).toBe(conflict);
    expect(parked?.payloadJson).toBe(stored.payloadJson);

    expect(await markResolved(database.driver, stored.commandId)).toBe(true);
    expect((await readCommand(database.driver, stored.commandId))?.state).toBe('RESOLVED');
    // Повторная резолюция ничего не меняет: RESOLVED терминален.
    expect(await markResolved(database.driver, stored.commandId)).toBe(false);
  });

  it('rejects and applies only from IN_FLIGHT and never changes a terminal row', async () => {
    const database = await openDatabase();
    const applied = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });
    const rejected = await enqueueCommand(database.driver, deleteNoteInput('01JOTHER'), {
      createCommandId: commandIds(),
    });

    await markInFlight(database.driver, [applied.commandId, rejected.commandId]);
    expect(await markApplied(database.driver, applied.commandId)).toBe(true);
    expect(await markRejected(database.driver, rejected.commandId)).toBe(true);

    for (const terminal of [applied.commandId, rejected.commandId]) {
      const before = await readCommand(database.driver, terminal);

      expect(await markApplied(database.driver, terminal)).toBe(false);
      expect(await markRejected(database.driver, terminal)).toBe(false);
      expect(await markPending(database.driver, terminal)).toBe(false);
      expect(await markParked(database.driver, terminal, '{}')).toBe(false);
      expect(await markResolved(database.driver, terminal)).toBe(false);

      expect(await readCommand(database.driver, terminal)).toEqual(before);
    }
  });

  it('keeps the bytes identical through every transition (AC3)', async () => {
    const database = await openDatabase();
    const stored = await enqueueCommand(database.driver, restoreNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    const seen: string[] = [stored.payloadJson];
    await markInFlight(database.driver, [stored.commandId]);
    seen.push((await readCommand(database.driver, stored.commandId))?.payloadJson ?? '');
    await markPending(database.driver, stored.commandId);
    seen.push((await readCommand(database.driver, stored.commandId))?.payloadJson ?? '');
    await markInFlight(database.driver, [stored.commandId]);
    await markParked(database.driver, stored.commandId, '{"currentVersion":2}');
    seen.push((await readCommand(database.driver, stored.commandId))?.payloadJson ?? '');
    await markResolved(database.driver, stored.commandId);
    seen.push((await readCommand(database.driver, stored.commandId))?.payloadJson ?? '');

    expect(new Set(seen).size).toBe(1);
    // attempts растёт только на отправке: 2 полёта — 2 попытки.
    expect((await readCommand(database.driver, stored.commandId))?.attempts).toBe(2);
  });
});

describe('рестарт: IN_FLIGHT → PENDING теми же байтами (AC5)', () => {
  it('returns every in-flight row to PENDING keeping bytes, attempts and conflict', async () => {
    const database = await openDatabase();
    const first = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });
    const second = await enqueueCommand(database.driver, createNoteInput('01JNOTE-2'), {
      createCommandId: commandIds(),
    });

    await markInFlight(database.driver, [first.commandId, second.commandId]);
    await markInFlight(database.driver, []);
    // Вторая попытка до падения: attempts = 2, и он обязан пережить рестарт.
    await markPending(database.driver, second.commandId);
    await markInFlight(database.driver, [second.commandId]);

    // Конфликт в IN_FLIGHT-строке появиться через API не может (он ставится
    // только в PARKED), поэтому строка испорчена прямым SQL: важно, что
    // восстановление не трогает `conflict_json` вообще.
    await database.driver.run('UPDATE outbox SET conflict_json = ? WHERE command_id = ?', [
      '{"currentVersion":3}',
      first.commandId,
    ]);

    const before = await readRows(database);
    const recovered = await recoverInFlight(database.driver);
    const after = await readRows(database);

    expect(recovered).toBe(2);
    expect(after.map((row) => row.state)).toEqual(['PENDING', 'PENDING']);
    expect(after.map((row) => row.payload_json)).toEqual(
      before.map((row) => row.payload_json),
    );
    expect(after.map((row) => row.attempts)).toEqual([1, 2]);
    expect(after.map((row) => row.conflict_json)).toEqual([
      '{"currentVersion":3}',
      null,
    ]);
    expect(after.map((row) => row.command_id)).toEqual(
      before.map((row) => row.command_id),
    );
  });

  it('is idempotent: a second call writes nothing', async () => {
    const database = await openDatabase();
    const stored = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE'), {
      createCommandId: commandIds(),
    });

    await markInFlight(database.driver, [stored.commandId]);
    expect(await recoverInFlight(database.driver)).toBe(1);

    const afterFirst = await readRows(database);
    expect(await recoverInFlight(database.driver)).toBe(0);
    expect(await readRows(database)).toEqual(afterFirst);
  });

  it('does nothing on an empty queue', async () => {
    const database = await openDatabase();

    expect(await recoverInFlight(database.driver)).toBe(0);
    expect(await countRows(database)).toBe(0);
  });
});

describe('payload существующей команды не редактируется (AC3)', () => {
  const OUTBOX_DIRECTORY = fileURLToPath(new URL('..', import.meta.url));
  const ALLOWED_COLUMNS = new Set(['state', 'attempts', 'conflict_json']);

  /** Исходники среза — ровно те файлы, которые сканирует AC3 (`outbox/*.ts`). */
  function productionSources(): readonly { readonly file: string; readonly source: string }[] {
    return readdirSync(OUTBOX_DIRECTORY, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => {
        const file = join(OUTBOX_DIRECTORY, entry.name);

        return { file, source: readFileSync(file, 'utf8') };
      });
  }

  /** Колонки, которые трогают все найденные `UPDATE outbox`. */
  function updatedColumns(source: string): readonly string[] {
    const columns: string[] = [];

    for (const match of source.matchAll(/UPDATE\s+outbox\s+SET\s+([^\n`]*)/gi)) {
      const assignment = (match[1] ?? '').split(/\bWHERE\b/i)[0] ?? '';

      for (const part of assignment.split(',')) {
        const column = part.split('=')[0]?.trim() ?? '';
        if (column !== '') columns.push(column);
      }
    }

    return columns;
  }

  it('updates only state, attempts and conflict_json', () => {
    const found = productionSources().flatMap(({ file, source }) =>
      updatedColumns(source).map((column) => ({ file, column })),
    );

    // Скан не вакуумный: переходы состояний действительно пишут UPDATE.
    expect(found.length).toBeGreaterThan(0);
    expect(found.filter(({ column }) => !ALLOWED_COLUMNS.has(column))).toEqual([]);
  });

  it('never assigns payload_json, command_id, entity_id or type', () => {
    const offenders = productionSources()
      .filter(({ source }) =>
        /SET\s+(payload_json|command_id|entity_id|type)\b/i.test(source),
      )
      .map(({ file }) => file);

    expect(offenders).toEqual([]);
  });

  it('exposes no API that rewrites the stored command', () => {
    const forbidden = Object.keys(outbox).filter((name) =>
      /(set|update|replace|edit|write|patch)(payload|commandid|entityid|type)/i.test(name),
    );

    expect(forbidden).toEqual([]);
  });

  it('keeps INSERT limited to the whole row, once', () => {
    const inserts = productionSources().flatMap(({ source }) =>
      [...source.matchAll(/INSERT\s+INTO\s+outbox/gi)].map(() => 'insert'),
    );

    expect(inserts).toHaveLength(1);
  });
});

/**
 * Конфликты metadata: сохранение, парковка, резолюция и «не сохранено»
 * (E6-S6, AC1–AC5; AD-8, AD-29, AD-31, AD-38).
 *
 * Что доказывается на настоящей SQLite и без сети:
 * - `conflict_json` — ровно `MetadataConflict` из ответа (`entityId`,
 *   `currentVersion`, `fields[]` с `path/base/local/remote`), переживает рестарт, а
 *   испорченный не притворяется разобранным (`CONFLICT_INVALID`);
 * - pull обновляет проекцию, но не снимает `PARKED` и не переписывает конфликт, а
 *   батч не отдаёт ни одной команды сущности;
 * - резолюция — одна транзакция: новая команда против `currentVersion`, старая
 *   `RESOLVED`, неотправленные заменены, payload существующих строк не тронут;
 * - `CREATE_NOTE` не разрешается (названное ограничение), fence отменяет резолюцию
 *   до записи, `REJECTED` виден как «не сохранено» с типизированным кодом.
 *
 * Ни payload, ни значений полей конфликта в ожидания не выводится сверх самого
 * конфликта: события и сообщения проверяются на отсутствие `local`/`remote` (AD-39).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import type { MetadataConflict } from '@/shared/api';
import type { Db } from '@/shared/lib/storage';
import { fenceNotes, resetFenceForTests } from '@/shared/lib/content';
import { openTestDatabase } from '@/test/database';

import {
  canResolveConflict,
  formatProblemCode,
  listConflictedEntities,
  parseMetadataConflict,
  readConflict,
  readEntitySyncStates,
  resolveWithCurrentVersion,
  SYNC_CONFLICT_ERROR_CODES,
  SyncConflictError,
} from '../conflicts';
import {
  canonicalJson,
  enqueueCommand,
  listByStates,
  markInFlight,
  markParked,
  nextBatch,
  readCommand,
  rejectWithDependents,
  type EnqueueCommandInput,
  type OutboxCommand,
} from '../outbox';
import {
  commandIds,
  deleteNoteInput,
  deleteScheduleInput,
  patchOccurrenceInput,
  putScheduleInput,
  readRows,
  restoreNoteInput,
  TEST_CHECKLIST_ITEM_ID,
  TEST_OCCURRENCE_ID,
  TEST_SCHEDULE_ID,
} from '../outbox/__tests__/support';
import {
  noteUpsertChange,
  occurrenceUpsertChange,
  openPullFixture,
  pullPage,
  pullResponse,
} from './pullSupport';
import { metadataConflict, openPersistentDatabase } from './pushSupport';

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

/** Паркует команду так, как это делает push: `PENDING → IN_FLIGHT → PARKED`. */
async function parkCommand(
  database: Db,
  input: EnqueueCommandInput = deleteNoteInput('01JNOTE-CONFLICT', 4),
  conflict: MetadataConflict = metadataConflict('01JNOTE-CONFLICT', 6),
): Promise<{ command: OutboxCommand; conflict: MetadataConflict }> {
  const command = await enqueueCommand(database.driver, input, { createCommandId: commandIds() });

  await markInFlight(database.driver, [command.commandId]);
  await markParked(database.driver, command.commandId, JSON.stringify(conflict));

  return { command, conflict };
}

/**
 * Типизированный отказ: код читается из ошибки, потому что резолюция может
 * отказать и конфликтным кодом, и кодом fence (`ACCESS_REVOKED`, E6-S5).
 */
async function rejectionOf(run: () => Promise<unknown>): Promise<{ readonly code: string }> {
  try {
    await run();
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;

    expect(typeof code).toBe('string');

    return { code: code as string };
  }

  throw new Error('Expected the conflict call to reject');
}

describe('conflict_json: сохранение и чтение (AC1)', () => {
  it('stores exactly the MetadataConflict from the response and keeps it after a restart', async () => {
    const persistent = await openPersistentDatabase();

    try {
      const conflict = metadataConflict('01JNOTE-RESTART', 9);
      const command = await enqueueCommand(
        persistent.db.driver,
        deleteNoteInput('01JNOTE-RESTART', 2),
        { createCommandId: commandIds() },
      );

      await markInFlight(persistent.db.driver, [command.commandId]);
      await markParked(persistent.db.driver, command.commandId, JSON.stringify(conflict));

      const reopened = await persistent.reopen();
      const rows = await readRows(reopened);
      const row = rows.find((candidate) => candidate.command_id === command.commandId);

      expect(row?.state).toBe('PARKED');
      expect(JSON.parse(row?.conflict_json ?? 'null')).toEqual(conflict);

      // Чтение не пересобирает конфликт: те же ключи и те же значения.
      const stored = await readCommand(reopened.driver, command.commandId);
      expect(stored === null ? null : readConflict(stored)).toEqual(conflict);
    } finally {
      await persistent.close();
    }
  });

  it('takes currentVersion from the response, not from the local projection', async () => {
    const database = await openDatabase();
    const { command } = await parkCommand(database, deleteNoteInput('01JNOTE-V', 4), {
      entityId: '01JNOTE-V',
      currentVersion: 11,
      fields: [{ path: 'title', base: 'a', local: 'b', remote: 'c' }],
    });

    const stored = await readCommand(database.driver, command.commandId);
    const conflict = stored === null ? null : readConflict(stored);

    expect(conflict?.currentVersion).toBe(11);
    // Payload не переписан: команда осталась против своей baseVersion.
    expect(JSON.parse(stored?.payloadJson ?? '{}')).toMatchObject({ baseVersion: 4 });
  });

  it('refuses a malformed conflict instead of pretending it is valid', async () => {
    const database = await openDatabase();
    const { command } = await parkCommand(database);

    await database.driver.run('UPDATE outbox SET conflict_json = ? WHERE command_id = ?', [
      JSON.stringify({ entityId: '01JNOTE-CONFLICT', currentVersion: 0, fields: [] }),
      command.commandId,
    ]);

    const stored = await readCommand(database.driver, command.commandId);
    expect(stored === null ? null : stored.state).toBe('PARKED');

    const error = await rejectionOf(async () => {
      if (stored !== null) readConflict(stored);
    });

    expect(error.code).toBe(SYNC_CONFLICT_ERROR_CODES.invalidConflict);

    // Экран видит причину, а не падает на испорченной строке.
    const states = await readEntitySyncStates(database.driver);
    const state = states.get('01JNOTE-CONFLICT');

    expect(state?.kind).toBe('conflict');
    if (state?.kind === 'conflict') {
      expect(state.conflict).toBeNull();
      expect(state.resolution).toEqual({ resolvable: false, reason: 'INVALID_CONFLICT' });
    }
  });

  it('parses the contract shape and rejects non-object JSON', () => {
    const conflict = metadataConflict('01JNOTE-PARSE', 3);

    expect(parseMetadataConflict(JSON.stringify(conflict))).toEqual(conflict);
    expect(() => parseMetadataConflict('[]')).toThrow(SyncConflictError);
    expect(() => parseMetadataConflict('not json')).toThrow(SyncConflictError);
    expect(() => parseMetadataConflict('{"entityId":"x","currentVersion":1,"fields":[]}')).toThrow(
      SyncConflictError,
    );
    expect(() =>
      parseMetadataConflict('{"entityId":"x","currentVersion":1,"fields":[{"path":"t"}]}'),
    ).toThrow(SyncConflictError);
  });

  it('lists the parked entity with its conflict and its resolution gate', async () => {
    const database = await openDatabase();
    const { command, conflict } = await parkCommand(database);

    const conflicted = await listConflictedEntities(database.driver);

    expect(conflicted).toHaveLength(1);
    expect(conflicted[0]?.entityId).toBe('01JNOTE-CONFLICT');
    expect(conflicted[0]?.commandId).toBe(command.commandId);
    expect(conflicted[0]?.conflict).toEqual(conflict);
    expect(conflicted[0]?.resolution).toEqual({ resolvable: true });
  });
});

describe('pull не снимает парковку и не переписывает конфликт (AC2)', () => {
  it('applies NOTE_UPSERT to the projection and leaves PARKED and conflict_json untouched', async () => {
    const fixture = await openPullFixture();
    db = fixture.db;

    const entityId = '01JNOTE-PULLED';
    const { command, conflict } = await parkCommand(
      fixture.db,
      deleteNoteInput(entityId, 3),
      metadataConflict(entityId, 5),
    );
    const before = (await readRows(fixture.db)).find(
      (row) => row.command_id === command.commandId,
    );

    fixture.transport.push(
      pullResponse(
        pullPage({
          changes: [
            noteUpsertChange({ changeId: 'change-1', noteId: entityId, version: 9 }),
          ],
          snapshot: true,
          nextCursor: 'cursor-1',
        }),
      ),
    );

    const result = await fixture.run();

    expect(result.outcome).toBe('complete');

    // Проекция обновилась по правилам S4.
    const notes = await fixture.db.driver.getAll<{ version: number; title: string | null }>(
      'SELECT version, title FROM notes WHERE id = ?',
      [entityId],
    );
    expect(notes[0]?.version).toBe(9);
    expect(notes[0]?.title).toBeNull();

    // Парковка и конфликт побайтово те же.
    const after = (await readRows(fixture.db)).find(
      (row) => row.command_id === command.commandId,
    );
    expect(after?.state).toBe('PARKED');
    expect(after?.conflict_json).toBe(before?.conflict_json);
    expect(JSON.parse(after?.conflict_json ?? 'null')).toEqual(conflict);

    // Ни одна команда сущности не отдаётся в батч.
    expect((await nextBatch(fixture.db.driver)).commands).toEqual([]);
  });

  it('does not unpark on a second pull or on a tombstone', async () => {
    const fixture = await openPullFixture();
    db = fixture.db;

    const entityId = '01JNOTE-TOMB';
    const { command } = await parkCommand(
      fixture.db,
      deleteNoteInput(entityId, 3),
      metadataConflict(entityId, 5),
    );
    const before = (await readRows(fixture.db)).find(
      (row) => row.command_id === command.commandId,
    );

    fixture.transport.push(
      pullResponse(
        pullPage({
          changes: [noteUpsertChange({ changeId: 'change-1', noteId: entityId, version: 6 })],
          snapshot: true,
          hasMore: true,
          nextCursor: 'cursor-1',
        }),
      ),
      pullResponse(
        pullPage({
          changes: [
            {
              changeId: 'change-2',
              kind: 'TOMBSTONE',
              entityId,
              version: 7,
              changedAt: '2026-11-14T11:00:00.000Z',
              data: {
                workspaceId: '01JWORKSPACE0000000000000A',
                entityType: 'NOTE',
                deletedAt: '2026-11-14T11:00:00.000Z',
                purgeAfter: '2026-12-14T11:00:00.000Z',
              },
            },
          ],
          snapshot: false,
          nextCursor: 'cursor-2',
        }),
      ),
    );

    await fixture.run();
    const after = (await readRows(fixture.db)).find(
      (row) => row.command_id === command.commandId,
    );

    expect(after?.state).toBe('PARKED');
    expect(after?.conflict_json).toBe(before?.conflict_json);
  });
});

describe('батч не берёт ветку сущности с PARKED (AC3)', () => {
  it('sends other entities and keeps every command of the parked entity out', async () => {
    const database = await openDatabase();
    const entityId = '01JNOTE-BLOCKED';
    const { command } = await parkCommand(
      database,
      deleteNoteInput(entityId, 2),
      metadataConflict(entityId, 4),
    );

    // Новая команда той же сущности принимается в очередь, но не отправляется.
    const later = await enqueueCommand(database.driver, restoreNoteInput(entityId, 3), {
      createCommandId: commandIds(),
    });
    const other = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-OTHER', 1), {
      createCommandId: commandIds(),
    });

    const batch = await nextBatch(database.driver);

    expect(batch.commands.map((item) => item.commandId)).toEqual([other.commandId]);
    expect(batch.commands.some((item) => item.entityId === entityId)).toBe(false);
    expect(later.state).toBe('PENDING');
    expect((await readCommand(database.driver, command.commandId))?.state).toBe('PARKED');
  });
});

describe('резолюция: новая команда против currentVersion (AC4)', () => {
  it('creates a new command in one transaction and keeps every payload untouched', async () => {
    const database = await openDatabase();
    const entityId = '01JNOTE-RESOLVE';
    const { command, conflict } = await parkCommand(
      database,
      deleteNoteInput(entityId, 2),
      metadataConflict(entityId, 8),
    );
    // Неотправленная команда сущности: после парковки её baseVersion устарел.
    const stale = await enqueueCommand(database.driver, restoreNoteInput(entityId, 3), {
      createCommandId: commandIds(),
    });
    // Команда другой сущности не должна пострадать.
    const other = await enqueueCommand(database.driver, deleteNoteInput('01JNOTE-SAFE', 1), {
      createCommandId: commandIds(),
    });
    const before = await readRows(database);
    const otherPayload = before.find((row) => row.command_id === other.commandId)?.payload_json;

    const events: number[] = [];
    const newId = commandIds()();
    const resolution = await resolveWithCurrentVersion(database.driver, command.commandId, {
      createCommandId: () => newId,
      onResolved: (event) => {
        events.push(event.currentVersion, event.fieldCount, event.replaced);
        // Наблюдаемость без значений полей (AD-39).
        expect(JSON.stringify(event)).not.toContain('"local"');
        expect(JSON.stringify(event)).not.toContain('"remote"');
      },
    });

    // Новая команда: новый идентификатор, новые байты, та же сущность и тип.
    expect(resolution.command.commandId).toBe(newId);
    expect(resolution.command.commandId).not.toBe(command.commandId);
    expect(resolution.command.entityId).toBe(entityId);
    expect(resolution.command.type).toBe('DELETE_NOTE');
    expect(resolution.command.state).toBe('PENDING');
    expect(resolution.command.attempts).toBe(0);
    expect(resolution.command.conflictJson).toBeNull();
    expect(JSON.parse(resolution.command.payloadJson)).toEqual({
      commandId: newId,
      type: 'DELETE_NOTE',
      noteId: entityId,
      baseVersion: 8,
    });
    expect(resolution.conflict).toEqual(conflict);
    // Заменены неотправленные строки сущности: устаревшая и ничего больше.
    expect(resolution.replaced).toBe(1);
    expect(events).toEqual([8, conflict.fields.length, 1]);

    // Старая парковка закрыта, конфликт сохранён как история.
    const resolvedRow = await readCommand(database.driver, command.commandId);
    expect(resolvedRow?.state).toBe('RESOLVED');
    expect(resolvedRow?.conflictJson).toBe(JSON.stringify(conflict));
    expect(resolvedRow?.payloadJson).toBe(command.payloadJson);

    // Устаревшая неотправленная команда удалена как заменённая, а не оставлена.
    expect(await readCommand(database.driver, stale.commandId)).toBeNull();

    // Payload другой команды не изменён.
    const after = await readRows(database);
    expect(after.find((row) => row.command_id === other.commandId)?.payload_json).toBe(
      otherPayload,
    );
    expect(after.find((row) => row.command_id === other.commandId)?.state).toBe('PENDING');

    // Новая команда отправляема: ветка разблокирована, её отправит следующая сессия.
    const batch = await nextBatch(database.driver);
    expect(batch.commands.map((item) => item.commandId).sort()).toEqual(
      [newId, other.commandId].sort(),
    );
  });

  it('rolls the whole resolution back when the insert fails inside the transaction', async () => {
    const database = await openDatabase();
    const { command } = await parkCommand(database);
    const before = await readRows(database);

    // Тот же `commandId`, что у паркованной строки: вставка новой команды нарушит
    // первичный ключ уже после `PARKED → RESOLVED`. Транзакция обязана откатить всё:
    // «парковка снята, а новой команды нет» — состояние, в котором ветка сущности
    // ушла бы без намерения (AC4).
    await rejectionOf(() =>
      resolveWithCurrentVersion(database.driver, command.commandId, {
        createCommandId: () => command.commandId,
      }),
    );

    expect(await readRows(database)).toEqual(before);
    expect((await readCommand(database.driver, command.commandId))?.state).toBe('PARKED');
  });

  it('is idempotent: a second resolution has no effect and writes nothing', async () => {
    const database = await openDatabase();
    const { command } = await parkCommand(database);
    const before = await readRows(database);

    await resolveWithCurrentVersion(database.driver, command.commandId);
    const afterFirst = await readRows(database);
    expect(afterFirst).toHaveLength(before.length + 1);

    const error = await rejectionOf(() =>
      resolveWithCurrentVersion(database.driver, command.commandId),
    );

    expect(error.code).toBe(SYNC_CONFLICT_ERROR_CODES.resolutionBlocked);
    expect(await readRows(database)).toEqual(afterFirst);
  });

  it('refuses CREATE_NOTE conflicts and keeps them parked (named limitation)', async () => {
    const database = await openDatabase();
    const entityId = '01JNOTE-CREATED';
    const command = await enqueueCommand(
      database.driver,
      { type: 'CREATE_NOTE', workspaceId: '01JWORKSPACE0000000000000A', note: { id: entityId, type: 'TEXT', contentSchemaVersion: 1 } },
      { createCommandId: commandIds() },
    );
    const conflict = metadataConflict(entityId, 2);

    await markInFlight(database.driver, [command.commandId]);
    await markParked(database.driver, command.commandId, JSON.stringify(conflict));

    const stored = await readCommand(database.driver, command.commandId);
    expect(stored === null ? null : canResolveConflict(stored, conflict)).toEqual({
      resolvable: false,
      reason: 'CREATE_NOTE',
    });

    const error = await rejectionOf(() =>
      resolveWithCurrentVersion(database.driver, command.commandId),
    );

    expect(error.code).toBe(SYNC_CONFLICT_ERROR_CODES.resolutionBlocked);
    expect((await readCommand(database.driver, command.commandId))?.state).toBe('PARKED');
    expect(await readRows(database)).toHaveLength(1);
  });

  it('refuses a fenced entity before writing anything (AD-32)', async () => {
    const database = await openDatabase();
    const entityId = '01JNOTE-FENCED';
    const { command } = await parkCommand(
      database,
      deleteNoteInput(entityId, 2),
      metadataConflict(entityId, 5),
    );
    const before = await readRows(database);

    fenceNotes([entityId], '01JWORKSPACE0000000000000A');

    const error = await rejectionOf(() =>
      resolveWithCurrentVersion(database.driver, command.commandId),
    );

    expect(error.code).toBe('ACCESS_REVOKED');
    expect(await readRows(database)).toEqual(before);
  });

  it('rejects resolving an unknown command without touching the queue', async () => {
    const database = await openDatabase();
    const { command } = await parkCommand(database);
    const before = await readRows(database);

    const error = await rejectionOf(() =>
      resolveWithCurrentVersion(database.driver, '01JCOMMAND0000000000000000'),
    );

    expect(error.code).toBe(SYNC_CONFLICT_ERROR_CODES.notParked);
    expect(await readRows(database)).toEqual(before);
    expect((await readCommand(database.driver, command.commandId))?.state).toBe('PARKED');
  });
});

describe('REJECTED: «не сохранено» без откатa контента (AC5)', () => {
  it('reads a rejected entity as unsaved with its typed code and no retry', async () => {
    const database = await openDatabase();
    const entityId = '01JNOTE-REJECTED';
    const command = await enqueueCommand(database.driver, deleteNoteInput(entityId, 2), {
      createCommandId: commandIds(),
    });
    const dependent = await enqueueCommand(database.driver, restoreNoteInput(entityId, 2), {
      createCommandId: commandIds(),
    });

    await markInFlight(database.driver, [command.commandId]);
    const cascade = await rejectWithDependents(database.driver, command.commandId);

    expect(cascade.cascaded).toBe(1);

    const states = await readEntitySyncStates(database.driver, {
      problemCodes: new Map([[command.commandId, 'FORBIDDEN']]),
    });
    const state = states.get(entityId);

    expect(state?.kind).toBe('unsaved');
    if (state?.kind === 'unsaved') {
      expect(state.commandId).toBe(command.commandId);
      expect(state.code).toBe('FORBIDDEN');
    }

    // Зависимая команда не показана как «в очереди»: она уже REJECTED.
    expect(states.get(entityId)?.kind).not.toBe('pending');
    expect((await readCommand(database.driver, dependent.commandId))?.state).toBe('REJECTED');
    expect((await nextBatch(database.driver)).commands).toEqual([]);
  });

  it('keeps the entity unsaved without a code after a restart, and never invents one', async () => {
    const persistent = await openPersistentDatabase();

    try {
      const entityId = '01JNOTE-LOST-CODE';
      const command = await enqueueCommand(
        persistent.db.driver,
        deleteNoteInput(entityId, 2),
        { createCommandId: commandIds() },
      );

      await markInFlight(persistent.db.driver, [command.commandId]);
      await rejectWithDependents(persistent.db.driver, command.commandId);

      const reopened = await persistent.reopen();
      const states = await readEntitySyncStates(reopened.driver);
      const state = states.get(entityId);

      expect(state?.kind).toBe('unsaved');
      if (state?.kind === 'unsaved') expect(state.code).toBeNull();
    } finally {
      await persistent.close();
    }
  });

  it('leaves content and projection untouched by the rejection state', async () => {
    const database = await openDatabase();
    const entityId = '01JNOTE-CONTENT';
    const command = await enqueueCommand(database.driver, deleteNoteInput(entityId, 2), {
      createCommandId: commandIds(),
    });

    await markInFlight(database.driver, [command.commandId]);
    await rejectWithDependents(database.driver, command.commandId);

    const counts = await database.driver.getAll<{ notes: number; updates: number; snapshots: number }>(
      `SELECT (SELECT COUNT(*) FROM notes) AS notes,
              (SELECT COUNT(*) FROM yjs_updates) AS updates,
              (SELECT COUNT(*) FROM yjs_snapshot) AS snapshots`,
    );

    expect(counts[0]).toEqual({ notes: 0, updates: 0, snapshots: 0 });
    expect(await listByStates(database.driver, ['REJECTED'])).toHaveLength(1);
  });

  it('normalizes an unknown problem code to UNSUPPORTED instead of guessing', () => {
    expect(formatProblemCode('FORBIDDEN')).toBe('FORBIDDEN');
    expect(formatProblemCode('SOMETHING_NEW')).toBe('UNSUPPORTED');
    expect(formatProblemCode(undefined)).toBe('UNSUPPORTED');
    expect(formatProblemCode(42)).toBe('UNSUPPORTED');
  });
});

describe('резолюция конфликта расписания (E7-S3, AC5; AD-31)', () => {
  const NOTE_ID = '01JNOTE-SCHEDULE-CONFLICT';

  it('creates a new PUT_SCHEDULE against currentVersion with the same intent', async () => {
    const database = await openDatabase();
    const { command, conflict } = await parkCommand(
      database,
      putScheduleInput(NOTE_ID, { noteBaseVersion: 2 }),
      metadataConflict(NOTE_ID, 11),
    );
    // Неотправленное намерение той же ветки: после конфликта его версия устарела.
    const stale = await enqueueCommand(database.driver, deleteNoteInput(NOTE_ID, 3), {
      createCommandId: commandIds(),
    });

    const stored = await readCommand(database.driver, command.commandId);
    expect(stored === null ? null : canResolveConflict(stored, conflict)).toEqual({
      resolvable: true,
    });

    const newId = commandIds()();
    const resolution = await resolveWithCurrentVersion(database.driver, command.commandId, {
      createCommandId: () => newId,
    });

    expect(resolution.command.type).toBe('PUT_SCHEDULE');
    expect(resolution.command.commandId).toBe(newId);
    expect(resolution.command.state).toBe('PENDING');
    expect(resolution.replaced).toBe(1);

    const payload = JSON.parse(resolution.command.payloadJson) as {
      readonly commandId: string;
      readonly noteBaseVersion: number;
      readonly baseSchedule: unknown;
      readonly schedule: { readonly id: string };
    };

    expect(payload.commandId).toBe(newId);
    // Резолюция — против текущей версии, а намерение (расписание) прежнее.
    expect(payload.noteBaseVersion).toBe(11);
    expect(payload.schedule.id).toBe(TEST_SCHEDULE_ID);
    expect(resolution.command.payloadJson).toContain('"baseSchedule":null');

    // Старая парковка закрыта, её байты не переписаны.
    expect(await readCommand(database.driver, command.commandId)).toMatchObject({
      state: 'RESOLVED',
      payloadJson: command.payloadJson,
    });
    expect(await readCommand(database.driver, stale.commandId)).toBeNull();

    // Ветка снова отправляема.
    const batch = await nextBatch(database.driver);
    expect(batch.commands.map((item) => item.commandId)).toEqual([newId]);
  });

  it('resolves a DELETE_SCHEDULE conflict with the same intent', async () => {
    const database = await openDatabase();
    const { command } = await parkCommand(
      database,
      deleteScheduleInput(NOTE_ID, 4),
      metadataConflict(NOTE_ID, 12),
    );

    const resolution = await resolveWithCurrentVersion(database.driver, command.commandId, {
      createCommandId: commandIds(),
    });

    expect(resolution.command.type).toBe('DELETE_SCHEDULE');
    expect(JSON.parse(resolution.command.payloadJson)).toEqual({
      commandId: resolution.command.commandId,
      type: 'DELETE_SCHEDULE',
      noteId: NOTE_ID,
      noteBaseVersion: 12,
    });
  });

  it('refuses to resolve a schedule conflict whose payload is unreadable', async () => {
    const database = await openDatabase();
    const conflict = metadataConflict(NOTE_ID, 13);
    const payloadJson = canonicalJson({
      commandId: '01JCOMMAND0000000000000000',
      type: 'PUT_SCHEDULE',
      noteId: NOTE_ID,
      noteBaseVersion: 1,
    });

    await database.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts) VALUES (?, ?, ?, ?, ?, ?)',
      [
        '01JCOMMAND0000000000000000',
        NOTE_ID,
        'PUT_SCHEDULE',
        payloadJson,
        'PENDING',
        0,
      ],
    );
    await markInFlight(database.driver, ['01JCOMMAND0000000000000000']);
    await markParked(
      database.driver,
      '01JCOMMAND0000000000000000',
      JSON.stringify(conflict),
    );

    const before = await readRows(database);
    const failure = await rejectionOf(() =>
      resolveWithCurrentVersion(database.driver, '01JCOMMAND0000000000000000'),
    );

    expect(failure.code).toBe(SYNC_CONFLICT_ERROR_CODES.invalidConflict);
    expect(await readRows(database)).toEqual(before);
  });
});

/**
 * Две ветки одной заметки (E7-S4, AC2; AD-21, AD-49).
 *
 * Ветка — объявленная пара «вид + `entity_id`», а не совпадение строк: конфликт
 * одного дня не должен останавливать расписание, а конфликт расписания — отметку
 * дня. Парный тест доказывает обе стороны.
 */
describe('ветки occurrence и заметки паркуются независимо (E7-S4, AC2)', () => {
  const NOTE_ID = '01JNOTE-BRANCHES';

  it('parks the occurrence branch and keeps the note branch sending', async () => {
    const database = await openDatabase();
    const { command } = await parkCommand(
      database,
      patchOccurrenceInput(TEST_OCCURRENCE_ID, { noteId: NOTE_ID }),
      metadataConflict(TEST_OCCURRENCE_ID, 4),
    );
    const schedule = await enqueueCommand(
      database.driver,
      putScheduleInput(NOTE_ID, { noteBaseVersion: 1 }),
      { createCommandId: commandIds() },
    );
    // Вторая команда той же ветки occurrence тоже не должна уехать.
    const later = await enqueueCommand(database.driver, patchOccurrenceInput(TEST_OCCURRENCE_ID), {
      createCommandId: commandIds(),
    });

    const batch = await nextBatch(database.driver);

    expect(batch.commands.map((item) => item.commandId)).toEqual([schedule.commandId]);
    expect(batch.commands.some((item) => item.type === 'PATCH_OCCURRENCE')).toBe(false);
    expect((await readCommand(database.driver, command.commandId))?.state).toBe('PARKED');
    expect((await readCommand(database.driver, later.commandId))?.state).toBe('PENDING');
  });

  it('parks the note branch and keeps the occurrence branch sending', async () => {
    const database = await openDatabase();
    const { command } = await parkCommand(
      database,
      putScheduleInput(NOTE_ID, { noteBaseVersion: 2 }),
      metadataConflict(NOTE_ID, 5),
    );
    const occurrence = await enqueueCommand(
      database.driver,
      patchOccurrenceInput(TEST_OCCURRENCE_ID),
      { createCommandId: commandIds() },
    );

    const batch = await nextBatch(database.driver);

    expect(batch.commands.map((item) => item.commandId)).toEqual([occurrence.commandId]);
    expect(batch.commands.some((item) => item.type === 'PUT_SCHEDULE')).toBe(false);
    expect((await readCommand(database.driver, command.commandId))?.state).toBe('PARKED');
  });

  it('applies OCCURRENCE_UPSERT to the projection without unparking, and keeps it after a restart', async () => {
    const persistent = await openPersistentDatabase();

    try {
      const { command, conflict } = await parkCommand(
        persistent.db,
        patchOccurrenceInput(TEST_OCCURRENCE_ID),
        metadataConflict(TEST_OCCURRENCE_ID, 5),
      );
      const fixture = await openPullFixture({ db: persistent.db });
      const before = (await readRows(persistent.db)).find(
        (row) => row.command_id === command.commandId,
      );

      fixture.transport.push(
        pullResponse(
          pullPage({
            changes: [
              occurrenceUpsertChange({
                changeId: 'change-1',
                occurrenceId: TEST_OCCURRENCE_ID,
                noteType: 'CHECKLIST',
                scheduleKind: 'RECURRING',
                version: 6,
                checklistState: { [TEST_CHECKLIST_ITEM_ID]: true },
              }),
            ],
            snapshot: true,
            nextCursor: 'cursor-1',
          }),
        ),
      );

      expect((await fixture.run()).outcome).toBe('complete');

      // Проекция обновилась по правилам S2: строка occurrence записана.
      const rows = await persistent.db.driver.getAll<{
        readonly version: number;
        readonly checklist_state: string | null;
      }>('SELECT version, checklist_state FROM occurrences WHERE id = ?', [TEST_OCCURRENCE_ID]);

      expect(rows[0]?.version).toBe(6);
      expect(JSON.parse(rows[0]?.checklist_state ?? 'null')).toEqual({
        [TEST_CHECKLIST_ITEM_ID]: true,
      });

      // Парковка и конфликт не тронуты: pull не снимает `PARKED` (AD-31).
      const after = (await readRows(persistent.db)).find(
        (row) => row.command_id === command.commandId,
      );

      expect(after?.state).toBe('PARKED');
      expect(after?.conflict_json).toBe(before?.conflict_json);
      expect(JSON.parse(after?.conflict_json ?? 'null')).toEqual(conflict);

      // После рестарта конфликт на месте: он durable, а не состояние памяти.
      const reopened = await persistent.reopen();
      const reopenedRow = (await readRows(reopened)).find(
        (row) => row.command_id === command.commandId,
      );

      expect(reopenedRow?.state).toBe('PARKED');
      expect(JSON.parse(reopenedRow?.conflict_json ?? 'null')).toEqual(conflict);
    } finally {
      await persistent.close();
    }
  });
});

/**
 * Резолюция конфликта occurrence (E7-S4, AC3; AD-31, AD-49).
 *
 * Новая команда против `currentVersion` с прежним намерением: `base` и `changes`
 * берутся из сохранённой строки, карта overlay не пересобирается из проекции, а
 * заменяются только неотправленные строки **своей** ветки.
 */
describe('резолюция конфликта occurrence (E7-S4, AC3)', () => {
  const NOTE_ID = '01JNOTE-OCCURRENCE-RESOLVE';
  const OTHER_OCCURRENCE_ID = `occ:v1:${TEST_SCHEDULE_ID}:2:2026-11-15`;

  /** Строка проекции occurrence: резолюция читает её для fence. */
  async function insertOccurrenceRow(database: Db): Promise<void> {
    await database.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        NOTE_ID,
        '01JWORKSPACE0000000000000A',
        null,
        'CHECKLIST',
        'READY',
        1,
        1,
        JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        '2026-11-15T00:00:00.000Z',
      ],
    );
    await database.driver.run(
      `INSERT INTO occurrences (
         id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        TEST_OCCURRENCE_ID,
        NOTE_ID,
        TEST_SCHEDULE_ID,
        'CHECKLIST',
        'RECURRING',
        '2026-11-14',
        'ACTIVE',
        null,
        5,
      ],
    );
  }

  it('creates a new PATCH_OCCURRENCE against currentVersion with the same base and changes', async () => {
    const database = await openDatabase();
    await insertOccurrenceRow(database);

    const changes = { checklistState: { [TEST_CHECKLIST_ITEM_ID]: true } };
    const { command, conflict } = await parkCommand(
      database,
      patchOccurrenceInput(TEST_OCCURRENCE_ID, {
        noteId: NOTE_ID,
        baseVersion: 5,
        base: { checklistState: { [TEST_CHECKLIST_ITEM_ID]: false } },
        changes,
      }),
      metadataConflict(TEST_OCCURRENCE_ID, 9),
    );
    // Неотправленная команда той же ветки: после конфликта её версия устарела.
    const stale = await enqueueCommand(
      database.driver,
      patchOccurrenceInput(TEST_OCCURRENCE_ID, { baseVersion: 5 }),
      { createCommandId: commandIds() },
    );
    // Неотправленная команда другой ветки той же заметки: её резолюция не трогает.
    const noteBranch = await enqueueCommand(
      database.driver,
      putScheduleInput(NOTE_ID, { noteBaseVersion: 1 }),
      { createCommandId: commandIds() },
    );

    const stored = await readCommand(database.driver, command.commandId);
    expect(stored === null ? null : canResolveConflict(stored, conflict)).toEqual({
      resolvable: true,
    });

    const newId = commandIds()();
    const resolution = await resolveWithCurrentVersion(database.driver, command.commandId, {
      createCommandId: () => newId,
    });

    expect(resolution.command.type).toBe('PATCH_OCCURRENCE');
    expect(resolution.command.commandId).toBe(newId);
    expect(resolution.command.entityId).toBe(TEST_OCCURRENCE_ID);
    expect(resolution.command.state).toBe('PENDING');
    expect(resolution.replaced).toBe(1);

    // То же намерение против текущей версии: карта overlay не пересобрана.
    expect(JSON.parse(resolution.command.payloadJson)).toEqual({
      commandId: newId,
      type: 'PATCH_OCCURRENCE',
      occurrenceId: TEST_OCCURRENCE_ID,
      baseVersion: 9,
      base: { checklistState: { [TEST_CHECKLIST_ITEM_ID]: false } },
      changes,
    });

    // Старая парковка закрыта, её байты не переписаны; устаревшая строка удалена.
    expect(await readCommand(database.driver, command.commandId)).toMatchObject({
      state: 'RESOLVED',
      payloadJson: command.payloadJson,
    });
    expect(await readCommand(database.driver, stale.commandId)).toBeNull();

    // Команда другой ветки не тронута и отправляема вместе с новой.
    expect(await readCommand(database.driver, noteBranch.commandId)).toMatchObject({
      state: 'PENDING',
    });
    expect(
      (await nextBatch(database.driver)).commands.map((item) => item.commandId).sort(),
    ).toEqual([newId, noteBranch.commandId].sort());
  });

  it('refuses a conflict whose entityId is not the command entity', async () => {
    const database = await openDatabase();
    const { command } = await parkCommand(
      database,
      patchOccurrenceInput(TEST_OCCURRENCE_ID),
      metadataConflict(OTHER_OCCURRENCE_ID, 4),
    );
    const before = await readRows(database);

    const stored = await readCommand(database.driver, command.commandId);
    const failure = await rejectionOf(async () => {
      if (stored !== null) readConflict(stored);
    });

    expect(failure.code).toBe(SYNC_CONFLICT_ERROR_CODES.invalidConflict);

    const resolutionFailure = await rejectionOf(() =>
      resolveWithCurrentVersion(database.driver, command.commandId),
    );

    expect(resolutionFailure.code).toBe(SYNC_CONFLICT_ERROR_CODES.invalidConflict);
    expect(await readRows(database)).toEqual(before);
  });

  it('refuses to resolve a fenced note, using the occurrence projection for the fence (AD-32)', async () => {
    const database = await openDatabase();
    await insertOccurrenceRow(database);

    const { command } = await parkCommand(
      database,
      patchOccurrenceInput(TEST_OCCURRENCE_ID, { noteId: NOTE_ID }),
      metadataConflict(TEST_OCCURRENCE_ID, 5),
    );
    const before = await readRows(database);

    fenceNotes([NOTE_ID], '01JWORKSPACE0000000000000A');

    const failure = await rejectionOf(() =>
      resolveWithCurrentVersion(database.driver, command.commandId),
    );

    expect(failure.code).toBe('ACCESS_REVOKED');
    expect(await readRows(database)).toEqual(before);
  });

  it('refuses to resolve an occurrence conflict whose payload is unreadable', async () => {
    const database = await openDatabase();
    const commandId = '01JCOMMAND0000000000000000';

    await database.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts) VALUES (?, ?, ?, ?, ?, ?)',
      [
        commandId,
        TEST_OCCURRENCE_ID,
        'PATCH_OCCURRENCE',
        // Нет `base`/`changes`: намерение из строки не восстанавливается (AD-38).
        canonicalJson({
          commandId,
          type: 'PATCH_OCCURRENCE',
          occurrenceId: TEST_OCCURRENCE_ID,
          baseVersion: 1,
        }),
        'PENDING',
        0,
      ],
    );
    await markInFlight(database.driver, [commandId]);
    await markParked(
      database.driver,
      commandId,
      JSON.stringify(metadataConflict(TEST_OCCURRENCE_ID, 7)),
    );

    const before = await readRows(database);
    const failure = await rejectionOf(() => resolveWithCurrentVersion(database.driver, commandId));

    expect(failure.code).toBe(SYNC_CONFLICT_ERROR_CODES.invalidConflict);
    expect(await readRows(database)).toEqual(before);
  });

  it('has no default branch that would silently refuse a new command type', () => {
    const path = fileURLToPath(new URL('../conflicts.ts', import.meta.url));
    const source = readFileSync(path, 'utf8');

    // `switch` резолюции исчерпывающий: новый тип обязан появиться в нём явно.
    expect(source).not.toContain('default:');
    expect(source).toContain("case 'PATCH_OCCURRENCE'");
  });
});

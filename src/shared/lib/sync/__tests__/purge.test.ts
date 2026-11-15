/**
 * Барьер авторизации: шаги 1–6 (E6-S5, AC1, AC3–AC6).
 *
 * Проверяется то, что нельзя увидеть отдельными вызовами: **порядок** шагов,
 * закрытие сокетов до первого `DELETE`, fence до первого чтения данных
 * workspace, объём по `invalidates`, отброс команд (включая черновик без строки
 * проекции), маркер без данных и откат всей транзакции.
 *
 * Настоящая SQLite, настоящий реестр realtime с фейковым сокетом, сеть не
 * поднимается. Обёртка драйвера только прозрачно передаёт вызовы и записывает
 * наблюдения — продуктовый код она не подменяет.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { isWorkspaceFenced } from '@/shared/lib/content';
import { realtimeSocketsCount } from '@/shared/lib/realtime';
import type { Db, SqlDriver } from '@/shared/lib/storage';
import {
  PURGE_STEPS,
  applyAccessRevoked,
  readAccessRevocations,
} from '@/shared/lib/sync/purge';
import { openTestDatabase } from '@/test/database';

import {
  BARRIER_DRAFT_NOTE,
  BARRIER_NOTE_A,
  BARRIER_NOTE_B,
  BARRIER_NOTE_OTHER,
  BARRIER_OTHER_USER_ID,
  BARRIER_OTHER_WORKSPACE_ID,
  BARRIER_PURGED_AT,
  BARRIER_USER_ID,
  BARRIER_WORKSPACE_ID,
  connectSocket,
  readOutboxRows,
  resetBarrierStand,
  seedCommand,
  seedNoteRow,
  seedOccurrenceRow,
  seedScheduleRow,
  seedSnapshot,
  seedUpdate,
  tableCount,
} from './barrierSupport';

let db: Db | undefined;

/** Идентификаторы расписаний фикстуры: отозванного workspace и соседнего. */
const BARRIER_SCHEDULE_ID = '01JSCHEDULE-BARRIER-0000000A';
const BARRIER_OTHER_SCHEDULE_ID = '01JSCHEDULE-BARRIER-0000000B';

afterEach(async () => {
  resetBarrierStand();
  await db?.close();
  db = undefined;
});

/** Полная фикстура: два workspace, контент, очередь и два живых сокета. */
async function seed(database: Db): Promise<void> {  await seedNoteRow(database, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
  await seedNoteRow(database, BARRIER_NOTE_B, BARRIER_WORKSPACE_ID);
  await seedNoteRow(database, BARRIER_NOTE_OTHER, BARRIER_OTHER_WORKSPACE_ID);

  // Контент отозванного workspace: две generation заметки A (AD-35: чистятся
  // все) и tail заметки B.
  await seedSnapshot(database, BARRIER_NOTE_A, 1, 0x01);
  await seedSnapshot(database, BARRIER_NOTE_B, 2, 0x02);
  await seedUpdate(database, BARRIER_NOTE_A, 1, 1, 0x03);
  await seedUpdate(database, BARRIER_NOTE_A, 2, 1, 0x04);
  await seedUpdate(database, BARRIER_NOTE_B, 1, 1, 0x05);
  // Контент другого workspace не должен быть тронут (AC4).
  await seedUpdate(database, BARRIER_NOTE_OTHER, 1, 1, 0x06);

  // Расписание и его даты у отозванного workspace и у соседнего: с E7-S2 они
  // входят в объём purge, и «чистить проекцию» больше не значит «только notes»
  // (AC7).
  await seedScheduleRow(database, { noteId: BARRIER_NOTE_A, scheduleId: BARRIER_SCHEDULE_ID });
  await seedOccurrenceRow(database, {
    id: `${BARRIER_SCHEDULE_ID}-d1`,
    noteId: BARRIER_NOTE_A,
    scheduleId: BARRIER_SCHEDULE_ID,
    localDate: '2026-11-14',
  });
  await seedOccurrenceRow(database, {
    id: `${BARRIER_SCHEDULE_ID}-d2`,
    noteId: BARRIER_NOTE_A,
    scheduleId: BARRIER_SCHEDULE_ID,
    localDate: '2026-11-15',
  });
  await seedScheduleRow(database, {
    noteId: BARRIER_NOTE_OTHER,
    scheduleId: BARRIER_OTHER_SCHEDULE_ID,
  });
  await seedOccurrenceRow(database, {
    id: `${BARRIER_OTHER_SCHEDULE_ID}-d1`,
    noteId: BARRIER_NOTE_OTHER,
    scheduleId: BARRIER_OTHER_SCHEDULE_ID,
  });

  await seedCommand(database, {
    commandId: '01JCMD-DELETE-A',
    entityId: BARRIER_NOTE_A,
    type: 'DELETE_NOTE',
    state: 'PENDING',
    payload: {
      commandId: '01JCMD-DELETE-A',
      type: 'DELETE_NOTE',
      noteId: BARRIER_NOTE_A,
      baseVersion: 1,
    },
  });
  await seedCommand(database, {
    commandId: '01JCMD-RESTORE-B',
    entityId: BARRIER_NOTE_B,
    type: 'RESTORE_NOTE',
    state: 'IN_FLIGHT',
    payload: {
      commandId: '01JCMD-RESTORE-B',
      type: 'RESTORE_NOTE',
      noteId: BARRIER_NOTE_B,
      baseVersion: 1,
    },
  });
  // Черновик: строки проекции нет, workspace назван только в payload (AC5).
  await seedCommand(database, {
    commandId: '01JCMD-CREATE-DRAFT',
    entityId: BARRIER_DRAFT_NOTE,
    type: 'CREATE_NOTE',
    state: 'PENDING',
    payload: {
      commandId: '01JCMD-CREATE-DRAFT',
      type: 'CREATE_NOTE',
      workspaceId: BARRIER_WORKSPACE_ID,
      note: { id: BARRIER_DRAFT_NOTE, type: 'TEXT', contentSchemaVersion: 1 },
    },
  });
  // Терминальная команда отозванного workspace удаляется наравне с прочими.
  await seedCommand(database, {
    commandId: '01JCMD-APPLIED-A',
    entityId: BARRIER_NOTE_A,
    type: 'DELETE_NOTE',
    state: 'APPLIED',
    payload: {
      commandId: '01JCMD-APPLIED-A',
      type: 'DELETE_NOTE',
      noteId: BARRIER_NOTE_A,
      baseVersion: 1,
    },
  });
  // Команда другого workspace: её `state`/`attempts` не меняются.
  await seedCommand(database, {
    commandId: '01JCMD-OTHER',
    entityId: BARRIER_NOTE_OTHER,
    type: 'DELETE_NOTE',
    state: 'PENDING',
    payload: {
      commandId: '01JCMD-OTHER',
      type: 'DELETE_NOTE',
      noteId: BARRIER_NOTE_OTHER,
      baseVersion: 1,
    },
  });

  await database.driver.run(
    'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, ?, ?, ?)',
    [BARRIER_USER_ID, 'cursor-1', 'watermark-1', 7],
  );

  await connectSocket(BARRIER_USER_ID, BARRIER_NOTE_A);
  await connectSocket(BARRIER_USER_ID, BARRIER_NOTE_OTHER);
}

/** Обёртка драйвера: наблюдения в порядке вызовов, без подмены поведения. */
interface ProbeDriver {
  readonly driver: SqlDriver;
  readonly deleteStacks: number[];
}

function probeDriver(
  base: SqlDriver,
  options: {
    readonly onFirstReadOfNotes?: () => void;
    readonly failOn?: (sql: string) => boolean;
  } = {},
): ProbeDriver {
  const deleteStacks: number[] = [];
  let readNotesSeen = false;

  const wrap = (target: SqlDriver): SqlDriver => ({
    exec: async (sql) => {
      await target.exec(sql);
    },
    run: async (sql, params) => {
      if (sql.trimStart().startsWith('DELETE')) {
        deleteStacks.push(realtimeSocketsCount());
      }

      if (options.failOn?.(sql) === true) {
        throw new Error('Injected failure');
      }

      await target.run(sql, params);
    },
    getAll: async <T>(sql: string, params?: readonly (string | number | null | Uint8Array)[]) => {
      if (!readNotesSeen && sql.includes('FROM notes WHERE workspace_id')) {
        readNotesSeen = true;
        options.onFirstReadOfNotes?.();
      }

      return target.getAll<T>(sql, params as never);
    },
    withExclusiveTransaction: async <T>(task: (inner: SqlDriver) => Promise<T>) =>
      target.withExclusiveTransaction((inner) => task(wrap(inner))),
  });

  return { driver: wrap(base), deleteStacks };
}

describe('трасса шагов и объём вычищения (AC1, AC4)', () => {
  it('runs fence → sockets → content → projection → commands → marker and removes exactly W', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    const outcome = await applyAccessRevoked(database.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['WORKSPACE'],
      now: () => BARRIER_PURGED_AT,
    });

    expect(outcome.trace).toEqual([...PURGE_STEPS]);
    expect(outcome.scope).toBe('workspace');
    // Переписано в E7-S2: у `SCHEDULE`/`OCCURRENCE` появились локальные таблицы,
    // поэтому счётчики несут два новых числа (AC7).
    expect(outcome.counts).toEqual({
      notes: 2,
      contentRows: 5,
      schedules: 1,
      occurrences: 2,
      commands: 4,
      socketsClosed: 1,
    });

    // Расписание и даты отозванного workspace удалены, соседние — нет.
    const schedules = await database.driver.getAll<{ id: string }>('SELECT id FROM schedules');
    expect(schedules.map((row) => row.id)).toEqual([BARRIER_OTHER_SCHEDULE_ID]);
    const occurrences = await database.driver.getAll<{ id: string }>('SELECT id FROM occurrences');
    expect(occurrences.map((row) => row.id)).toEqual([`${BARRIER_OTHER_SCHEDULE_ID}-d1`]);

    // Проекция: остался только другой workspace.
    const survivors = await database.driver.getAll<{ id: string }>('SELECT id FROM notes');
    expect(survivors.map((row) => row.id)).toEqual([BARRIER_NOTE_OTHER]);

    // Контент W удалён целиком, контент другого workspace — нет.
    expect(await tableCount(database, 'yjs_snapshot')).toBe(0);
    const updates = await database.driver.getAll<{ note_id: string }>(
      'SELECT note_id FROM yjs_updates',
    );
    expect(updates.map((row) => row.note_id)).toEqual([BARRIER_NOTE_OTHER]);

    // Команды: осталась ровно одна, чужого workspace, с прежними state/attempts.
    const outbox = await readOutboxRows(database);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({
      command_id: '01JCMD-OTHER',
      state: 'PENDING',
      attempts: 0,
    });

    // Маркер: одна строка без данных; `sync_state` не удалён (AC4).
    const markers = await readAccessRevocations(database.driver);
    expect(markers).toEqual([
      {
        workspaceId: BARRIER_WORKSPACE_ID,
        authorizationGeneration: 8,
        purgedAt: BARRIER_PURGED_AT,
      },
    ]);
    expect(await tableCount(database, 'sync_state')).toBe(1);

    // Реестр: сокет W закрыт, сокет другого workspace жив (AC3).
    expect(realtimeSocketsCount()).toBe(1);
  });

  it('fences the workspace before the first read of its data (AC1)', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    let fencedAtRead = false;
    const probe = probeDriver(database.driver, {
      onFirstReadOfNotes: () => {
        fencedAtRead = isWorkspaceFenced(BARRIER_WORKSPACE_ID);
      },
    });

    await applyAccessRevoked(probe.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['WORKSPACE'],
      now: () => BARRIER_PURGED_AT,
    });

    expect(fencedAtRead).toBe(true);
  });

  it('closes sockets before the first DELETE (AC1, AC3)', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    expect(realtimeSocketsCount()).toBe(2);

    const probe = probeDriver(database.driver);

    await applyAccessRevoked(probe.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['WORKSPACE'],
      now: () => BARRIER_PURGED_AT,
    });

    // В момент каждого DELETE сокета W уже нет: остаётся только чужой.
    expect(probe.deleteStacks.length).toBeGreaterThan(0);
    for (const stack of probe.deleteStacks) {
      expect(stack).toBe(1);
    }
  });

  it('purges the same local volume for NOTE and for a missing invalidates', async () => {
    for (const invalidates of [['NOTE'], undefined] as const) {
      resetBarrierStand();
      const database = await openTestDatabase();
      db = database;
      await seed(database);

      const outcome = await applyAccessRevoked(database.driver, {
        userId: BARRIER_USER_ID,
        workspaceId: BARRIER_WORKSPACE_ID,
        authorizationGeneration: 8,
        invalidates,
        now: () => BARRIER_PURGED_AT,
      });

      expect(outcome.scope).toBe('workspace');
      expect(outcome.counts.notes).toBe(2);
      expect(outcome.counts.contentRows).toBe(5);
      expect(outcome.counts.schedules).toBe(1);
      expect(outcome.counts.occurrences).toBe(2);
      expect(await tableCount(database, 'notes')).toBe(1);

      await database.close();
      db = undefined;
    }
  });

  it('purges only schedules and their occurrences for SCHEDULE', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    const outcome = await applyAccessRevoked(database.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['SCHEDULE'],
      now: () => BARRIER_PURGED_AT,
    });

    // Расписание без дат — половина состояния, поэтому SCHEDULE уносит и их.
    expect(outcome.scope).toBe('workspace');
    expect(outcome.counts).toMatchObject({
      notes: 0,
      contentRows: 0,
      schedules: 1,
      occurrences: 2,
      commands: 4,
    });
    expect(outcome.trace).toEqual([
      'fence',
      'close-sockets',
      'purge-projection',
      'drop-commands',
      'marker',
    ]);

    // Заметки и контент не тронуты — объём назван `invalidates`, а не «что есть».
    expect(await tableCount(database, 'notes')).toBe(3);
    expect(await tableCount(database, 'yjs_snapshot')).toBe(2);
    expect(await tableCount(database, 'yjs_updates')).toBe(4);
    expect(await tableCount(database, 'schedules')).toBe(1);
    expect(await tableCount(database, 'occurrences')).toBe(1);
  });

  it('purges only occurrences for OCCURRENCE and leaves the schedule row', async () => {    const database = await openTestDatabase();
    db = database;
    await seed(database);

    const outcome = await applyAccessRevoked(database.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['OCCURRENCE'],
      now: () => BARRIER_PURGED_AT,
    });

    expect(outcome.scope).toBe('workspace');
    expect(outcome.counts).toMatchObject({
      notes: 0,
      contentRows: 0,
      schedules: 0,
      occurrences: 2,
    });
    expect(await tableCount(database, 'notes')).toBe(3);
    expect(await tableCount(database, 'schedules')).toBe(2);
    expect(await tableCount(database, 'occurrences')).toBe(1);
  });

  it('combines volumes instead of taking the last one named', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    // `MEMBERSHIP` сам по себе не чистит ничего, но рядом стоящий `SCHEDULE`
    // обязан остаться в силе: объём — объединение, а не «последний вид».
    const outcome = await applyAccessRevoked(database.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['MEMBERSHIP', 'SCHEDULE'],
      now: () => BARRIER_PURGED_AT,
    });

    expect(outcome.scope).toBe('workspace');
    expect(outcome.counts).toMatchObject({
      notes: 0,
      contentRows: 0,
      schedules: 1,
      occurrences: 2,
    });
    expect(await tableCount(database, 'notes')).toBe(3);
    expect(await tableCount(database, 'schedules')).toBe(1);
  });

  it('deletes nothing from projection and content for MEMBERSHIP but still drops commands and writes the marker', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    const outcome = await applyAccessRevoked(database.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['MEMBERSHIP'],
      now: () => BARRIER_PURGED_AT,
    });

    expect(outcome.scope).toBe('none');
    expect(outcome.counts).toMatchObject({
      notes: 0,
      contentRows: 0,
      schedules: 0,
      occurrences: 0,
      commands: 4,
    });
    expect(await tableCount(database, 'notes')).toBe(3);
    expect(await tableCount(database, 'yjs_snapshot')).toBe(2);
    expect(await tableCount(database, 'yjs_updates')).toBe(4);
    expect(await tableCount(database, 'schedules')).toBe(2);
    expect(await tableCount(database, 'occurrences')).toBe(3);
    expect(await readAccessRevocations(database.driver)).toHaveLength(1);
  });

  it('treats an unknown invalidation as the whole workspace (fail-safe)', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    // Вид вне контракта 1.1.0: «удалить лишнее» безопаснее, чем оставить данные
    // отозванного доступа (AC4).
    const outcome = await applyAccessRevoked(database.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['FUTURE_SCOPE'],
      now: () => BARRIER_PURGED_AT,
    });

    expect(outcome.scope).toBe('workspace');
    expect(outcome.counts.notes).toBe(2);
    expect(outcome.counts.schedules).toBe(1);
    expect(outcome.counts.occurrences).toBe(2);
    expect(await tableCount(database, 'notes')).toBe(1);
    expect(await tableCount(database, 'schedules')).toBe(1);
  });
});

describe('откат и идемпотентность (AC1, AC6)', () => {
  it('rolls back every DB effect when the marker cannot be written', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    const probe = probeDriver(database.driver, {
      failOn: (sql) => sql.includes('INSERT INTO access_revocations'),
    });

    await expect(
      applyAccessRevoked(probe.driver, {
        userId: BARRIER_USER_ID,
        workspaceId: BARRIER_WORKSPACE_ID,
        authorizationGeneration: 8,
        invalidates: ['WORKSPACE'],
        now: () => BARRIER_PURGED_AT,
      }),
    ).rejects.toThrow('Injected failure');

    // Данные не полустёрты: ни одна строка не удалена, маркера нет.
    expect(await tableCount(database, 'notes')).toBe(3);
    expect(await tableCount(database, 'yjs_snapshot')).toBe(2);
    expect(await tableCount(database, 'yjs_updates')).toBe(4);
    expect(await tableCount(database, 'outbox')).toBe(5);
    expect(await readAccessRevocations(database.driver)).toEqual([]);

    // Fence и закрытые сокеты не откатываются: доступ уже отозван (AC1).
    expect(isWorkspaceFenced(BARRIER_WORKSPACE_ID)).toBe(true);
    expect(realtimeSocketsCount()).toBe(1);
  });

  it('is idempotent: the same barrier twice has no second effect and no second marker row', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    const input = {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['WORKSPACE'],
      now: () => BARRIER_PURGED_AT,
    } as const;

    await applyAccessRevoked(database.driver, input);
    const second = await applyAccessRevoked(database.driver, input);

    expect(second.counts).toEqual({
      notes: 0,
      contentRows: 0,
      schedules: 0,
      occurrences: 0,
      commands: 0,
      socketsClosed: 0,
    });
    expect(second.trace[0]).toBe('fence');
    expect(await tableCount(database, 'access_revocations')).toBe(1);
  });

  it('does not lower the marker generation with a later stale barrier', async () => {
    const database = await openTestDatabase();
    db = database;

    await applyAccessRevoked(database.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 9,
      invalidates: ['WORKSPACE'],
      now: () => BARRIER_PURGED_AT,
    });
    await applyAccessRevoked(database.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['WORKSPACE'],
      now: () => BARRIER_PURGED_AT + 1,
    });

    expect(await readAccessRevocations(database.driver)).toEqual([
      {
        workspaceId: BARRIER_WORKSPACE_ID,
        authorizationGeneration: 9,
        purgedAt: BARRIER_PURGED_AT,
      },
    ]);
  });
});

describe('команды и данные других workspace (AC4, AC5)', () => {
  it('keeps commands of another workspace untouched and never rewrites their payload', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    const otherBefore = (await readOutboxRows(database)).find(
      (row) => row.command_id === '01JCMD-OTHER',
    );

    await applyAccessRevoked(database.driver, {
      userId: BARRIER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['WORKSPACE'],
      now: () => BARRIER_PURGED_AT,
    });

    const after = await readOutboxRows(database);
    const otherAfter = after.find((row) => row.command_id === '01JCMD-OTHER');

    expect(otherAfter).toEqual(otherBefore);

    // Черновик W удалён по `workspaceId` из payload, а не по `entity_id`.
    expect(after.some((row) => row.command_id === '01JCMD-CREATE-DRAFT')).toBe(false);
  });

  it('does not close sockets of another user for the same note id', async () => {
    const database = await openTestDatabase();
    db = database;
    await seed(database);

    await applyAccessRevoked(database.driver, {
      userId: BARRIER_OTHER_USER_ID,
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 8,
      invalidates: ['WORKSPACE'],
      now: () => BARRIER_PURGED_AT,
    });

    // Комната — `(userId, noteId)`: чужой `userId` не ключ этих сокетов (AD-2).
    expect(realtimeSocketsCount()).toBe(2);
  });
});

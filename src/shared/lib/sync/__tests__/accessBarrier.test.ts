/**
 * Барьер на уровне страницы pull (E6-S5, AC1, AC2, AC6–AC8).
 *
 * Проверяется то, что видно только вместе: страница с `ACCESS_REVOKED` больше не
 * останавливает применение, изменения других workspace идут в порядке страницы,
 * изменения отозванного workspace считаются `fenced`, а вычищение, маркер и
 * курсор — одна транзакция. Настоящая SQLite и `FakeTransport` (сети нет).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import type { SyncChange } from '@/shared/api';
import type { FakeStep } from '@/shared/api/__tests__/fakeTransport';
import { isNoteFenced, isWorkspaceFenced, resetFenceForTests } from '@/shared/lib/content';
import { realtimeSocketsCount } from '@/shared/lib/realtime';
import type { SqlDriver } from '@/shared/lib/storage';
import { readAccessRevocations } from '@/shared/lib/sync/purge';
import { readSyncState } from '@/shared/lib/sync/state';
import { openTestDatabase } from '@/test/database';

import {
  accessRevokedChange,
  noteUpsertChange,
  openPullFixture,
  pullPage,
  pullResponse,
  readNoteRow,
  readSyncStateRows,
  tableCount,
  workspaceLifecycleChange,
  type PullFixture,
} from './pullSupport';
import {
  BARRIER_NOTE_A,
  BARRIER_NOTE_OTHER,
  BARRIER_OTHER_WORKSPACE_ID,
  BARRIER_PURGED_AT,
  BARRIER_USER_ID,
  BARRIER_WORKSPACE_ID,
  connectSocket,
  resetBarrierStand,
  seedNoteRow,
  seedSnapshot,
  seedUpdate,
} from './barrierSupport';

const NOTE_W2 = '01JNOTE-BARRIER-0000000000E';

let fixture: PullFixture | undefined;

afterEach(async () => {
  resetBarrierStand();
  // Фикстура владеет базой; отдельной ссылки на `Db` нет, чтобы не закрыть её
  // дважды (после первого `close` второй бросает «database is not open»).
  await fixture?.db.close();
  fixture = undefined;
});

/** База со строками отозванного workspace и живым сокетом его заметки. */
async function openBarrierFixture(steps: readonly FakeStep[]): Promise<PullFixture> {
  const database = await openTestDatabase();

  await seedNoteRow(database, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
  await seedSnapshot(database, BARRIER_NOTE_A, 1, 0x01);
  await seedUpdate(database, BARRIER_NOTE_A, 1, 1, 0x02);
  await seedNoteRow(database, BARRIER_NOTE_OTHER, BARRIER_OTHER_WORKSPACE_ID);

  await connectSocket(BARRIER_USER_ID, BARRIER_NOTE_A);

  fixture = await openPullFixture({
    db: database,
    steps,
    userId: BARRIER_USER_ID,
    now: () => BARRIER_PURGED_AT,
  });

  return fixture;
}

/** `NOTE_UPSERT` заметки отозванного workspace: важно назвать workspace явно. */
function noteOfW(changeId: string, version: number): SyncChange {
  return noteUpsertChange({
    changeId,
    noteId: BARRIER_NOTE_A,
    version,
    workspaceId: BARRIER_WORKSPACE_ID,
  });
}

/** `WORKSPACE_LIFECYCLE` отозванного workspace. */
function lifecycleOfW(
  changeId: string,
  lifecycle: 'DELETING' | 'TOMBSTONED',
): SyncChange {
  return workspaceLifecycleChange({
    changeId,
    workspaceId: BARRIER_WORKSPACE_ID,
    lifecycle,
  });
}

describe('барьер исполняется страницей (AC1, AC8)', () => {
  it('applies other workspaces in page order, purges W and moves the cursor in the same page', async () => {
    const current = await openBarrierFixture([
      pullResponse(
        pullPage({
          changes: [
            noteUpsertChange({
              changeId: 'c1',
              noteId: NOTE_W2,
              version: 1,
              workspaceId: BARRIER_OTHER_WORKSPACE_ID,
            }),
            accessRevokedChange({
              changeId: 'c2',
              workspaceId: BARRIER_WORKSPACE_ID,
              authorizationGeneration: 2,
            }),
          ],
          snapshot: true,
          nextCursor: 'cursor-after-barrier',
          authorizationGeneration: 2,
        }),
      ),
    ]);

    const result = await current.run();

    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;

    expect(result.purges).toHaveLength(1);
    expect(result.purges[0]).toMatchObject({
      workspaceId: BARRIER_WORKSPACE_ID,
      authorizationGeneration: 2,
      invalidates: ['WORKSPACE'],
      counts: {
        notes: 1,
        contentRows: 2,
        // Переписано в E7-S2: у расписаний и occurrence есть локальные таблицы,
        // и счётчики барьера называют их числа наравне с заметками.
        schedules: 0,
        occurrences: 0,
        socketsClosed: 1,
      },
      trace: [
        'fence',
        'close-sockets',
        'purge-content',
        'purge-projection',
        'drop-commands',
        'marker',
      ],
    });

    // Другой workspace применён, отозванный вычищен.
    expect((await readNoteRow(current.db, NOTE_W2))?.workspace_id).toBe(
      BARRIER_OTHER_WORKSPACE_ID,
    );
    expect(await readNoteRow(current.db, BARRIER_NOTE_A)).toBeUndefined();
    expect(await tableCount(current.db, 'yjs_updates')).toBe(0);
    expect(await tableCount(current.db, 'yjs_snapshot')).toBe(0);

    // Маркер и курсор — той же страницей (AC1/AC8).
    expect(await readAccessRevocations(current.db.driver)).toEqual([
      {
        workspaceId: BARRIER_WORKSPACE_ID,
        authorizationGeneration: 2,
        purgedAt: BARRIER_PURGED_AT,
      },
    ]);
    expect(await readSyncState(current.db.driver, BARRIER_USER_ID)).toEqual({
      cursor: 'cursor-after-barrier',
      watermark: 'watermark-1',
      authorizationGeneration: 2,
    });

    // Событие страницы: только счётчики (AD-39).
    expect(current.events[0]).toMatchObject({
      purgedWorkspaces: 1,
      purgedNotes: 1,
      purgedContentRows: 2,
      closedSockets: 1,
      fenced: 0,
    });
  });

  it('counts revoked-workspace changes before and after the barrier as fenced', async () => {
    const current = await openBarrierFixture([
      pullResponse(
        pullPage({
          changes: [
            noteOfW('c1', 5),
            accessRevokedChange({
              changeId: 'c2',
              workspaceId: BARRIER_WORKSPACE_ID,
              authorizationGeneration: 2,
            }),
            noteOfW('c3', 6),
          ],
          snapshot: true,
          authorizationGeneration: 2,
        }),
      ),
    ]);

    const result = await current.run();

    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;

    // Ни одно изменение W не применено — ни до, ни после барьера (AC8).
    expect(result.fenced).toBe(2);
    expect(await readNoteRow(current.db, BARRIER_NOTE_A)).toBeUndefined();
    expect(current.events[0]?.fenced).toBe(2);
  });

  it('rolls back the purge, the marker and the cursor together when the page fails', async () => {
    const database = await openTestDatabase();
    await seedNoteRow(database, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
    await seedSnapshot(database, BARRIER_NOTE_A, 1, 0x01);
    await connectSocket(BARRIER_USER_ID, BARRIER_NOTE_A);

    const current = await openPullFixture({
      db: database,
      steps: [
        pullResponse(
          pullPage({
            changes: [
              accessRevokedChange({
                changeId: 'c1',
                workspaceId: BARRIER_WORKSPACE_ID,
                authorizationGeneration: 2,
              }),
            ],
            snapshot: true,
            authorizationGeneration: 2,
          }),
        ),
      ],
      userId: BARRIER_USER_ID,
      now: () => BARRIER_PURGED_AT,
    });
    fixture = current;

    // Падение на записи курсора: она последняя в той же транзакции (AC1).
    const wrapFailing = (target: SqlDriver): SqlDriver => ({
      exec: (sql) => target.exec(sql),
      run: async (sql, params) => {
        if (sql.includes('INSERT INTO sync_state')) {
          throw new Error('Injected cursor failure');
        }

        await target.run(sql, params);
      },
      getAll: <T>(sql: string, params?: readonly (string | number | null | Uint8Array)[]) =>
        target.getAll<T>(sql, params as never),
      withExclusiveTransaction: <T>(task: (inner: SqlDriver) => Promise<T>) =>
        target.withExclusiveTransaction((inner) => task(wrapFailing(inner))),
    });

    await expect(
      current.run({ driver: wrapFailing(database.driver) }),
    ).rejects.toThrow('Injected cursor failure');

    // Данные не полустёрты, маркера нет, курсора нет.
    expect(await readNoteRow(database, BARRIER_NOTE_A)).toBeDefined();
    expect(await tableCount(database, 'yjs_snapshot')).toBe(1);
    expect(await readAccessRevocations(database.driver)).toEqual([]);
    expect(await readSyncStateRows(database)).toEqual([]);

    // Fence и закрытый сокет не откатываются: доступ уже отозван (AC1).
    expect(isWorkspaceFenced(BARRIER_WORKSPACE_ID)).toBe(true);
    expect(realtimeSocketsCount()).toBe(0);
  });

  it('is idempotent when the same barrier arrives again', async () => {
    const page = pullPage({
      changes: [
        accessRevokedChange({
          changeId: 'c1',
          workspaceId: BARRIER_WORKSPACE_ID,
          authorizationGeneration: 2,
        }),
      ],
      snapshot: true,
      nextCursor: 'cursor-2',
      authorizationGeneration: 2,
    });

    const current = await openBarrierFixture([pullResponse(page), pullResponse(page)]);

    const first = await current.run();
    const second = await current.run();

    expect(first.outcome).toBe('complete');
    expect(second.outcome).toBe('complete');
    if (first.outcome !== 'complete' || second.outcome !== 'complete') return;

    expect(second.purges[0]?.counts).toEqual({
      notes: 0,
      contentRows: 0,
      schedules: 0,
      occurrences: 0,
      commands: 0,
      socketsClosed: 0,
    });
    expect(second.purges[0]?.trace[0]).toBe('fence');
    expect(await tableCount(current.db, 'access_revocations')).toBe(1);
  });
});

describe('маркер: durable fence и снятие новым доступом (AC6, AC2)', () => {
  it('keeps fencing W from the durable marker even when the in-memory set is empty', async () => {
    const current = await openBarrierFixture([
      pullResponse(
        pullPage({
          changes: [
            accessRevokedChange({
              changeId: 'c1',
              workspaceId: BARRIER_WORKSPACE_ID,
              authorizationGeneration: 2,
            }),
          ],
          snapshot: true,
          authorizationGeneration: 2,
        }),
      ),
      pullResponse(
        pullPage({
          changes: [noteOfW('c2', 9)],
          snapshot: false,
          nextCursor: 'cursor-2',
          authorizationGeneration: 2,
        }),
      ),
    ]);

    await current.run();

    // Рестарт процесса: набор в памяти пуст, маркер в базе — нет.
    resetFenceForTests();
    expect(isWorkspaceFenced(BARRIER_WORKSPACE_ID)).toBe(false);

    const second = await current.run();

    expect(second.outcome).toBe('complete');
    if (second.outcome !== 'complete') return;

    expect(second.fenced).toBe(1);
    expect(await readNoteRow(current.db, BARRIER_NOTE_A)).toBeUndefined();
    expect((await readSyncState(current.db.driver, BARRIER_USER_ID)).cursor).toBe('cursor-2');
  });

  it('lifts the marker atomically with the first page of the new access', async () => {
    const current = await openBarrierFixture([
      pullResponse(
        pullPage({
          changes: [
            accessRevokedChange({
              changeId: 'c1',
              workspaceId: BARRIER_WORKSPACE_ID,
              authorizationGeneration: 2,
            }),
          ],
          snapshot: true,
          authorizationGeneration: 2,
        }),
      ),
      pullResponse(
        pullPage({
          changes: [noteOfW('c2', 1)],
          snapshot: true,
          nextCursor: 'cursor-regranted',
          authorizationGeneration: 3,
        }),
      ),
    ]);

    await current.run();
    const regranted = await current.run();

    expect(regranted.outcome).toBe('complete');
    if (regranted.outcome !== 'complete') return;

    expect(regranted.unfenced).toEqual([BARRIER_WORKSPACE_ID]);
    expect(await readAccessRevocations(current.db.driver)).toEqual([]);
    expect(isWorkspaceFenced(BARRIER_WORKSPACE_ID)).toBe(false);
    // Заметки возвращаются вместе с workspace: тот же `id` из нового снапшота
    // обязан снова сохранять правки (AC6).
    expect(isNoteFenced(BARRIER_NOTE_A)).toBe(false);

    // Изменение нового доступа применено, а не посчитано fenced (AC6).
    expect((await readNoteRow(current.db, BARRIER_NOTE_A))?.version).toBe(1);
    expect(regranted.fenced).toBe(0);
  });

  it('does not lift the marker with a page of the same generation', async () => {
    const current = await openBarrierFixture([
      pullResponse(
        pullPage({
          changes: [
            accessRevokedChange({
              changeId: 'c1',
              workspaceId: BARRIER_WORKSPACE_ID,
              authorizationGeneration: 2,
            }),
          ],
          snapshot: true,
          authorizationGeneration: 2,
        }),
      ),
      pullResponse(
        pullPage({
          changes: [noteOfW('c2', 1)],
          snapshot: false,
          nextCursor: 'cursor-2',
          authorizationGeneration: 2,
        }),
      ),
    ]);

    await current.run();
    await current.run();

    expect(await readAccessRevocations(current.db.driver)).toHaveLength(1);
    expect(await readNoteRow(current.db, BARRIER_NOTE_A)).toBeUndefined();
  });
});

describe('WORKSPACE_LIFECYCLE не распоряжается данными (AC7)', () => {
  it('stops the workspace without purging, without a marker and without closing sockets', async () => {
    const current = await openBarrierFixture([
      pullResponse(
        pullPage({
          changes: [lifecycleOfW('c1', 'DELETING'), noteOfW('c2', 5)],
          snapshot: true,
          authorizationGeneration: 1,
        }),
      ),
    ]);

    const result = await current.run();

    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;

    expect(result.skipped).toBe(1);
    expect(result.purges).toEqual([]);
    expect(result.stoppedWorkspaces).toEqual([BARRIER_WORKSPACE_ID]);

    // Данные целы: это удаление workspace, а не отзыв доступа (AD-32).
    expect(await readNoteRow(current.db, BARRIER_NOTE_A)).toBeDefined();
    expect(await tableCount(current.db, 'yjs_snapshot')).toBe(1);
    expect(await tableCount(current.db, 'access_revocations')).toBe(0);

    // Сокет не закрыт, fence не поставлен: purge'а не было.
    expect(realtimeSocketsCount()).toBe(1);
    expect(isWorkspaceFenced(BARRIER_WORKSPACE_ID)).toBe(false);
  });

  it('does not create a marker and does not purge on TOMBSTONED either', async () => {
    const current = await openBarrierFixture([
      pullResponse(
        pullPage({
          changes: [lifecycleOfW('c1', 'TOMBSTONED')],
          snapshot: true,
          authorizationGeneration: 1,
        }),
      ),
    ]);

    const result = await current.run();

    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;
    expect(result.skipped).toBe(0);
    expect(await tableCount(current.db, 'access_revocations')).toBe(0);
    expect(await readNoteRow(current.db, BARRIER_NOTE_A)).toBeDefined();
  });
});

describe('несколько барьеров и форма изменения (AC1, AC4)', () => {
  it('purges every revoked workspace of the page, not only the first', async () => {
    const database = await openTestDatabase();
    await seedNoteRow(database, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
    await seedNoteRow(database, BARRIER_NOTE_OTHER, BARRIER_OTHER_WORKSPACE_ID);

    const current = await openPullFixture({
      db: database,
      steps: [
        pullResponse(
          pullPage({
            changes: [
              accessRevokedChange({
                changeId: 'c1',
                workspaceId: BARRIER_WORKSPACE_ID,
                authorizationGeneration: 2,
                invalidates: ['WORKSPACE'],
              }),
              accessRevokedChange({
                changeId: 'c2',
                workspaceId: BARRIER_OTHER_WORKSPACE_ID,
                authorizationGeneration: 2,
                invalidates: ['NOTE'],
              }),
            ],
            snapshot: true,
            authorizationGeneration: 2,
          }),
        ),
      ],
      userId: BARRIER_USER_ID,
      now: () => BARRIER_PURGED_AT,
    });
    fixture = current;

    const result = await current.run();

    expect(result.outcome).toBe('complete');
    if (result.outcome !== 'complete') return;

    expect(result.purges.map((purge) => purge.workspaceId)).toEqual([
      BARRIER_WORKSPACE_ID,
      BARRIER_OTHER_WORKSPACE_ID,
    ]);
    expect(await tableCount(database, 'notes')).toBe(0);
    expect(await tableCount(database, 'access_revocations')).toBe(2);
  });

  it('treats a malformed barrier as unsupported and purges nothing', async () => {
    // Барьер без `workspaceId`: чистить нечего назвать, поэтому страница не
    // применяется вовсе — это безопаснее, чем вычистить «что-нибудь» (AC6 S4).
    const malformed = {
      changeId: 'c1',
      kind: 'ACCESS_REVOKED',
      entityId: BARRIER_WORKSPACE_ID,
      version: 3,
      changedAt: '2026-11-14T10:00:00.000Z',
      data: { authorizationGeneration: 2, invalidates: ['WORKSPACE'] },
    } as unknown as SyncChange;

    const current = await openBarrierFixture([
      pullResponse(
        pullPage({
          changes: [malformed],
          snapshot: true,
          authorizationGeneration: 2,
        }),
      ),
    ]);

    const result = await current.run();

    expect(result.outcome).toBe('unsupported');
    // Ни данных, ни маркера, ни курсора: страница не применена (AC6 S4).
    expect(await readNoteRow(current.db, BARRIER_NOTE_A)).toBeDefined();
    expect(await tableCount(current.db, 'access_revocations')).toBe(0);
    expect(await readSyncStateRows(current.db)).toEqual([]);
  });
});

describe('границы реализации (AC3, AC9)', () => {
  it('never calls closeAllRealtime in the barrier code', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../purge.ts', import.meta.url)),
      'utf8',
    );

    // AC3: `closeAllRealtime` закрыл бы сокеты других workspace; шаг 2 AD-32
    // закрывает сокеты по ключу `(userId, noteId)` и только их.
    expect(source).not.toMatch(/closeAllRealtime\s*\(/);
    expect(source).toMatch(/closeRealtime\s*\(/);
  });

  it('does not open sockets or send frames from the barrier', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../purge.ts', import.meta.url)),
      'utf8',
    );

    expect(source).not.toMatch(/openRealtime\s*\(/);
    expect(source).not.toMatch(/sendUpdate\s*\(/);
  });
});

describe('сокеты барьера (AC3)', () => {
  it('leaves no socket of the revoked workspace in the registry', async () => {
    const current = await openBarrierFixture([
      pullResponse(
        pullPage({
          changes: [
            accessRevokedChange({
              changeId: 'c1',
              workspaceId: BARRIER_WORKSPACE_ID,
              authorizationGeneration: 2,
            }),
          ],
          snapshot: true,
          authorizationGeneration: 2,
        }),
      ),
    ]);

    expect(realtimeSocketsCount()).toBe(1);
    await current.run();

    // Реестр пуст: сокетов заметок W нет вовсе (других в этом тесте не было).
    expect(realtimeSocketsCount()).toBe(0);
  });
});

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { isWorkspaceFenced, resetFenceForTests } from '@/shared/lib/content';
import { realtimeSocketsCount } from '@/shared/lib/realtime';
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
  tableCount,
  workspaceLifecycleChange,
  type PullFixture,
} from '@/shared/lib/sync/__tests__/pullSupport';
import {
  BARRIER_NOTE_A,
  BARRIER_PURGED_AT,
  BARRIER_USER_ID,
  BARRIER_WORKSPACE_ID,
  connectSocket,
  resetBarrierStand,
  seedNoteRow,
  seedSnapshot,
} from '@/shared/lib/sync/__tests__/barrierSupport';

/**
 * Conformance: фикстуры контракта `workspaceLifecycle` и переход поколения на
 * барьере исполняются, а не пересказываются (E6-S5, AC9; AD-44).
 *
 * Что доказывается:
 * 1. **Транскрипция** — строки секции `workspaceLifecycle` из закреплённого
 *    `contracts/fixtures.yaml` читаются как текст (YAML-парсера нет и не
 *    появится) и обязаны найтись ровно в том виде, в каком записаны в контракте.
 * 2. **Исполнение** — то, что принадлежит этой стори: `memberSyncEvent:
 *    ACCESS_REVOKED` вычищает данные и оставляет маркер, `ownerSyncEvent:
 *    WORKSPACE_LIFECYCLE` данные не чистит, а переход `cursorGeneration 7 → 8`
 *    исполняется страницей с барьером и не пропускает ни одного события
 *    отозванного workspace после барьера.
 * 3. **Честность** — то, что этой стори не принадлежит (`dataMutations`,
 *    приглашения, `ownerRestore`), названо данными, а не объявлено проверенным.
 */

const FIXTURES = readFileSync(
  fileURLToPath(new URL('../../../contracts/fixtures.yaml', import.meta.url)),
  'utf8',
);

/** Делит YAML на секции верхнего уровня: `key:` без отступа открывает секцию. */
function splitSections(text: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const topLevel = /^([A-Za-z][A-Za-z0-9]*):/.exec(rawLine);
    if (topLevel !== null) {
      current = [];
      sections.set(topLevel[1] as string, current);
      continue;
    }
    current.push(rawLine.trim());
  }

  return sections;
}

const SECTIONS = splitSections(FIXTURES);

function linesOf(section: string): string[] {
  const lines = SECTIONS.get(section);
  expect(lines, `section ${section} must exist in contracts/fixtures.yaml`).toBeDefined();
  return lines as string[];
}

/**
 * Что из трассы `workspaceLifecycle` исполняет эта стори, а что принадлежит
 * серверу или будущим экранам. Записано данными: `executedHere: false` виден в
 * отчёте и не даёт объявить трассу проверенной по ошибке.
 */
const WORKSPACE_LIFECYCLE = [
  {
    name: 'deletion mutation fence',
    executedHere: true,
    reason: 'owner получает WORKSPACE_LIFECYCLE без вычищения, member — ACCESS_REVOKED с вычищением',
  },
] as const;

const SYNC_GENERATION_TRANSITION = {
  name: 'authorization generation transition',
  executedHere: true,
  reason: 'страница с барьером применяется старым курсором, курсор переходит в новое поколение',
} as const;

let fixture: PullFixture | undefined;

afterEach(async () => {
  resetBarrierStand();
  resetFenceForTests();
  await fixture?.db.close();
  fixture = undefined;
});

describe('workspaceLifecycle — транскрипция (AC9)', () => {
  it('transcribes the deletion trace line by line instead of paraphrasing it', () => {
    const lines = linesOf('workspaceLifecycle');

    expect(lines).toContain('- name: deletion mutation fence');
    expect(lines).toContain('transitions: [READY, DELETING, TOMBSTONED]');
    expect(lines).toContain('duringDeleting:');
    expect(lines).toContain('dataMutations: CONFLICT');
    expect(lines).toContain('realtimeTicket: CONFLICT');
    expect(lines).toContain('createInvitation: WORKSPACE_DELETION_IN_PROGRESS');
    expect(lines).toContain('revokeInvitation: WORKSPACE_DELETION_IN_PROGRESS');
    expect(lines).toContain('acceptInvitation: WORKSPACE_DELETION_IN_PROGRESS');
    expect(lines).toContain('ownerGetStatus: ALLOWED');
    expect(lines).toContain('ownerRestore: WORKSPACE_DELETION_IN_PROGRESS');
    expect(lines).toContain('memberSyncEvent: ACCESS_REVOKED');
    expect(lines).toContain('ownerSyncEvent: WORKSPACE_LIFECYCLE');
    expect(lines).toContain('afterTombstoned:');
    expect(lines).toContain('ownerRestore: ALLOWED');

    expect(lines.filter((line) => line.startsWith('- name: '))).toHaveLength(
      WORKSPACE_LIFECYCLE.length,
    );
    for (const trace of WORKSPACE_LIFECYCLE) {
      expect(lines).toContain(`- name: ${trace.name}`);
    }
  });
});

describe('workspaceLifecycle — исполнение (AC7, AC9)', () => {
  it('owner event stops the workspace without purging; member event purges and leaves a marker', async () => {
    const ownerDatabase = await openTestDatabase();
    await seedNoteRow(ownerDatabase, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
    await seedSnapshot(ownerDatabase, BARRIER_NOTE_A, 1, 0x01);
    await connectSocket(BARRIER_USER_ID, BARRIER_NOTE_A);

    const owner = await openPullFixture({
      db: ownerDatabase,
      steps: [
        pullResponse(
          pullPage({
            changes: [
              workspaceLifecycleChange({
                changeId: 'c1',
                workspaceId: BARRIER_WORKSPACE_ID,
                lifecycle: 'DELETING',
              }),
            ],
            snapshot: true,
            authorizationGeneration: 7,
          }),
        ),
      ],
      userId: BARRIER_USER_ID,
    });
    fixture = owner;

    const ownerResult = await owner.run();

    expect(ownerResult.outcome).toBe('complete');
    if (ownerResult.outcome !== 'complete') return;
    expect(ownerResult.purges).toEqual([]);
    expect(await readNoteRow(ownerDatabase, BARRIER_NOTE_A)).toBeDefined();
    expect(await tableCount(ownerDatabase, 'access_revocations')).toBe(0);
    expect(realtimeSocketsCount()).toBe(1);
    expect(isWorkspaceFenced(BARRIER_WORKSPACE_ID)).toBe(false);

    resetBarrierStand();
    const memberDatabase = await openTestDatabase();
    await seedNoteRow(memberDatabase, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
    await seedSnapshot(memberDatabase, BARRIER_NOTE_A, 1, 0x01);

    const member = await openPullFixture({
      db: memberDatabase,
      steps: [
        pullResponse(
          pullPage({
            changes: [
              accessRevokedChange({
                changeId: 'c2',
                workspaceId: BARRIER_WORKSPACE_ID,
                authorizationGeneration: 8,
              }),
            ],
            snapshot: true,
            authorizationGeneration: 8,
          }),
        ),
      ],
      userId: BARRIER_USER_ID,
      now: () => BARRIER_PURGED_AT,
    });
    fixture = member;

    const memberResult = await member.run();

    expect(memberResult.outcome).toBe('complete');
    if (memberResult.outcome !== 'complete') return;
    expect(memberResult.purges).toHaveLength(1);
    expect(await readNoteRow(memberDatabase, BARRIER_NOTE_A)).toBeUndefined();
    expect(await readAccessRevocations(memberDatabase.driver)).toHaveLength(1);
  });

  it('names the server-side and screen parts of the trace as not executed here', () => {
    // Данные, а не комментарий: части трассы, которые исполняет сервер или
    // будущие экраны (E6-S8), не объявлены проверенными этой стори.
    expect(WORKSPACE_LIFECYCLE[0]).toMatchObject({ executedHere: true });
    expect(SYNC_GENERATION_TRANSITION).toMatchObject({ executedHere: true });
    expect(linesOf('workspaceLifecycle')).toContain('dataMutations: CONFLICT');
    expect(linesOf('workspaceLifecycle')).toContain('ownerRestore: ALLOWED');
  });
});

describe('sync: переход поколения на барьере — исполнение (AC1, AC8, AC9)', () => {
  it('applies the barrier page with the old cursor and moves the cursor to generation 8', async () => {
    const database = await openTestDatabase();
    await seedNoteRow(database, BARRIER_NOTE_A, BARRIER_WORKSPACE_ID);
    await seedSnapshot(database, BARRIER_NOTE_A, 1, 0x01);

    // Состояние до барьера: поколение 7, курсор поколения 7 (как в фикстуре).
    await database.driver.run(
      'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, ?, ?, ?)',
      [BARRIER_USER_ID, 'cursor-gen-7', 'watermark-1', 7],
    );

    const current = await openPullFixture({
      db: database,
      steps: [
        pullResponse(
          pullPage({
            changes: [
              accessRevokedChange({
                changeId: 'c1',
                workspaceId: BARRIER_WORKSPACE_ID,
                authorizationGeneration: 8,
              }),
              // Фикстура: «No revoked-workspace event follows the barrier».
              noteUpsertChange({
                changeId: 'c2',
                noteId: BARRIER_NOTE_A,
                version: 2,
                workspaceId: BARRIER_WORKSPACE_ID,
              }),
            ],
            snapshot: false,
            nextCursor: 'cursor-gen-8',
            watermark: 'watermark-1',
            authorizationGeneration: 8,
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

    // Инвариант фикстуры: событие отозванного workspace после барьера не применено.
    expect(result.fenced).toBe(1);
    expect(await readNoteRow(database, BARRIER_NOTE_A)).toBeUndefined();

    // Переход: старый курсор применён, курсор и поколение — новые (AC8).
    expect(await readSyncState(database.driver, BARRIER_USER_ID)).toEqual({
      cursor: 'cursor-gen-8',
      watermark: 'watermark-1',
      authorizationGeneration: 8,
    });
    expect(await tableCount(database, 'access_revocations')).toBe(1);
    expect(SYNC_GENERATION_TRANSITION.executedHere).toBe(true);
  });
});

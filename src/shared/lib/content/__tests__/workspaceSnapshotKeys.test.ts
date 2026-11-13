/**
 * Пакет ключей снимка workspace (E3H-S2, AC2, AD-54).
 *
 * Настоящая база: интересует, что список получает пары `(note_id, generation)`
 * своего workspace и не получает байты `state`. `readNoteContentState` при этом
 * остаётся чтением одной пары.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { insertMany, type Db, type SqlDriver } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { writeSnapshot } from '../snapshot/snapshotRepository';
import {
  markContentUnavailable,
  readNoteContentState,
  readWorkspaceSnapshotKeys,
  resetContentAvailability,
} from '../state';
import * as contentApi from '../index';

const SNAPSHOT_BYTES = new Uint8Array([9, 8, 7, 6, 5]);

let db: Db | undefined;

afterEach(async () => {
  resetContentAvailability();
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

function spySql(driver: SqlDriver): { driver: SqlDriver; sql: string[] } {
  const sql: string[] = [];
  const wrapped: SqlDriver = {
    exec: (statement) => driver.exec(statement),
    run: (statement, params) => driver.run(statement, params),
    getAll: async (statement, params) => {
      sql.push(statement);

      return driver.getAll(statement, params);
    },
    withExclusiveTransaction: (task) => driver.withExclusiveTransaction(task),
  };

  return { driver: wrapped, sql };
}

describe('readWorkspaceSnapshotKeys', () => {
  it('returns snapshot keys of one workspace and does not select state bytes', async () => {
    const database = await openDatabase();

    await insertMany(database.driver, [
      {
        id: 'note-a',
        workspaceId: 'ws-1',
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 2,
        version: 1,
        updatedAt: '2026-01-01T00:00:00.000Z',
        title: '   ',
      },
      {
        id: 'note-b',
        workspaceId: 'ws-1',
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-01-02T00:00:00.000Z',
        title: 'Непустой заголовок без снимка',
      },
      {
        id: 'note-c',
        workspaceId: 'ws-2',
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-01-03T00:00:00.000Z',
        title: null,
      },
    ]);

    await writeSnapshot(database.driver, {
      noteId: 'note-a',
      generation: 2,
      state: SNAPSHOT_BYTES,
      etag: null,
      lastUsedAt: 2,
    });
    await writeSnapshot(database.driver, {
      noteId: 'note-a',
      generation: 1,
      state: SNAPSHOT_BYTES,
      etag: null,
      lastUsedAt: 1,
    });
    await writeSnapshot(database.driver, {
      noteId: 'note-c',
      generation: 1,
      state: SNAPSHOT_BYTES,
      etag: null,
      lastUsedAt: 3,
    });
    await writeSnapshot(database.driver, {
      noteId: 'note-orphan',
      generation: 1,
      state: SNAPSHOT_BYTES,
      etag: null,
      lastUsedAt: 4,
    });

    const probed = spySql(database.driver);
    const keys = await readWorkspaceSnapshotKeys(probed.driver, 'ws-1');

    expect(keys).toEqual([
      { noteId: 'note-a', generation: 1 },
      { noteId: 'note-a', generation: 2 },
    ]);
    expect(keys).toHaveLength(2);
    expect(JSON.stringify(keys)).not.toContain(String.fromCharCode(...SNAPSHOT_BYTES));
    expect(probed.sql.length).toBeGreaterThan(0);
    expect(probed.sql.every((statement) => !/\bstate\b/u.test(statement))).toBe(true);

    expect(await readNoteContentState(database.driver, 'note-a', 2)).toBe('loaded');
    expect(await readNoteContentState(database.driver, 'note-b', 1)).toBe('missing');
    expect(await readNoteContentState(database.driver, 'note-a', 9)).toBe('missing');

    markContentUnavailable('note-a', 2, 'EVICTED');
    expect(await readNoteContentState(database.driver, 'note-a', 2)).toBe('unavailable');
    expect(await readWorkspaceSnapshotKeys(database.driver, 'ws-1')).toEqual([
      { noteId: 'note-a', generation: 1 },
      { noteId: 'note-a', generation: 2 },
    ]);
  });

  it('is empty for a workspace without snapshots and stays on the public content API', async () => {
    const database = await openDatabase();

    expect(await readWorkspaceSnapshotKeys(database.driver, 'ws-empty')).toEqual([]);
    expect(contentApi.readWorkspaceSnapshotKeys).toBe(readWorkspaceSnapshotKeys);
    expect('readSnapshot' in contentApi).toBe(false);
    expect('readSnapshotKeysByWorkspace' in contentApi).toBe(false);
  });
});

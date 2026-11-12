/**
 * Wipe сессии и tail контента (E3-S4, AC7; AD-37).
 *
 * Проверяются две вещи, которые легко разъезжаются:
 * 1. `yjs_updates` входит в скоупленные таблицы и удаляется в той же транзакции,
 *    что `notes`/`yjs_snapshot`/`sync_state` (включая карантинные строки —
 *    logout стирает пользователя целиком, AD-37);
 * 2. состояние движка не переживает wipe: сокет закрывается и реестр пуст.
 *    `wipe.ts` realtime не импортирует — сброс делает композиция сессии
 *    (`closeAllRealtime`), а тест-страж фиксирует результат.
 */

import { afterEach, describe, expect, it } from 'vitest';

import {
  closeAllRealtime,
  openRealtime,
  realtimeSocketsCount,
  resetRealtimeForTests,
  type RealtimeHandle,
} from '@/shared/lib/realtime';
import {
  insertMany,
  type Db,
} from '@/shared/lib/storage';
import { wipeSessionData } from '@/shared/lib/session';
import { openTestDatabase } from '@/test/database';
import { FakeWebSocket } from '@/test/webSocket';

import { SESSION_SCOPED_TABLES } from '../wipe';

let db: Db | undefined;

afterEach(async () => {
  resetRealtimeForTests();
  await db?.close();
  db = undefined;
});

async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

async function countRows(database: Db, table: string): Promise<number> {
  const rows = await database.driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM ${table}`,
  );

  return rows[0]?.total ?? 0;
}

describe('wipeSessionData: tail в скоупе сессии (AC7)', () => {
  it('includes yjs_updates in the session-scoped tables', () => {
    expect(SESSION_SCOPED_TABLES).toEqual([
      'notes',
      'yjs_snapshot',
      'yjs_updates',
      'sync_state',
    ]);
  });

  it('deletes projection, snapshots, tail and sync state in one transaction', async () => {
    const database = await openTestDatabase();
    db = database;

    await insertMany(database.driver, [
      {
        id: 'note-1',
        workspaceId: 'workspace-1',
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 3,
        version: 1,
        updatedAt: '2026-11-12T00:00:00.000Z',
      },
    ]);
    await database.driver.run(
      'INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at) VALUES (?, ?, ?, ?, ?, ?)',
      ['note-1', 3, new Uint8Array([0x00, 0x01]), 0, null, 1],
    );
    await database.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, 0, 0)',
      ['note-1', 3, 1, new Uint8Array([0x02])],
    );
    // Карантинная строка удаляется тем же wipe: это logout, а не решение по
    // одной заметке (AD-35).
    await database.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, 0, 1)',
      ['note-1', 4, 1, new Uint8Array([0x03])],
    );
    await database.driver.run(
      'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, ?, ?, ?)',
      ['user-1', 'cursor-1', 'watermark-1', 1],
    );

    await wipeSessionData(database);

    expect(await countRows(database, 'notes')).toBe(0);
    expect(await countRows(database, 'yjs_snapshot')).toBe(0);
    expect(await countRows(database, 'yjs_updates')).toBe(0);
    expect(await countRows(database, 'sync_state')).toBe(0);
  });

  it('survives a second wipe and leaves the schema in place', async () => {
    const database = await openTestDatabase();
    db = database;

    await wipeSessionData(database);
    await wipeSessionData(database);

    const tables = await database.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    expect(tables.map(({ name }) => name)).toEqual([
      'notes',
      'sync_state',
      'yjs_snapshot',
      'yjs_updates',
    ]);
    expect(database.schemaVersion).toBe(3);
  });
});

describe('wipe: сокет не переживает logout (AC7, страж)', () => {
  it('leaves no sockets or engine state after wipe and closeAllRealtime', async () => {
    const database = await openTestDatabase();
    db = database;

    const sockets: FakeWebSocket[] = [];
    const handle: RealtimeHandle = openRealtime({
      userId: 'user-1',
      noteId: 'note-1',
      enabled: true,
      sessionState: 'AUTHENTICATED',
      getStateVector: () => new Uint8Array([0]),
      onUpdate: () => {
        // Контент в этом тесте не участвует.
      },
      onDurableStateVector: () => {
        // Компакция — S5.
      },
      onAccessRevoked: () => {
        // Барьер AD-32 в этом тесте не срабатывает.
      },
      onNoteDeleted: () => {
        // Удаление заметки не эмулируется.
      },
      getEpoch: () => 0,
      ticketProvider: {
        async request(noteId) {
          return {
            socketUrl: `wss://realtime.test/v1/realtime/notes/${noteId}?ticket=T1`,
            noteGeneration: 3,
          };
        },
      },
      createSocket: (url, protocols) => {
        const socket = new FakeWebSocket(url, [...protocols]);
        sockets.push(socket);
        return socket;
      },
      // Реальные таймеры тесту не нужны: backoff/PING не срабатывают.
      timers: {
        setTimeout: () => 0,
        clearTimeout: () => undefined,
      },
      now: () => 0,
      random: () => 1,
    });

    await flush();
    expect(sockets).toHaveLength(1);
    sockets[0]?.open();
    await flush();
    expect(realtimeSocketsCount()).toBe(1);
    expect(handle.getStatus().status).toBe('connected');

    await wipeSessionData(database);
    closeAllRealtime();

    expect(realtimeSocketsCount()).toBe(0);
    expect(sockets[0]?.readyState).toBe(FakeWebSocket.CLOSED);

    resetRealtimeForTests();
    expect(realtimeSocketsCount()).toBe(0);
    resetRealtimeForTests();
  });
});

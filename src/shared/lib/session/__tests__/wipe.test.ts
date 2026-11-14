/**
 * Wipe сессии и tail контента (E3-S4, AC7; AD-37).
 *
 * Проверяются две вещи, которые легко разъезжаются:
 * 1. `yjs_updates` входит в скоупленные таблицы и удаляется в той же транзакции,
 *    что `notes`/`yjs_snapshot`/`sync_state` (включая карантинные строки —
 *    logout стирает пользователя целиком, AD-37);
 * 2. состояние движка не переживает выход: сокет закрывает `signOut`, не
 *    отдельный вызов `closeAllRealtime`. `wipe.ts` realtime не импортирует.
 */

import { afterEach, describe, expect, it } from 'vitest';

import {
  openRealtime,
  realtimeSocketsCount,
  resetRealtimeForTests,
  closeAllRealtime,
  type RealtimeHandle,
} from '@/shared/lib/realtime';
import {
  insertMany,
  type Db,
} from '@/shared/lib/storage';
import { fenceNotes, isNoteFenced, resetFenceForTests } from '@/shared/lib/content';
import { createSessionApi } from '@/shared/lib/session/api';
import { wipeSessionData } from '@/shared/lib/session';
import { createSessionController } from '@/shared/lib/session/controller';
import { TOKEN_KEYS, type TokenKey, type TokenVault } from '@/shared/lib/session/vault/types';
import { openTestDatabase } from '@/test/database';
import { FakeWebSocket } from '@/test/webSocket';

import { SESSION_SCOPED_TABLES } from '../wipe';

let db: Db | undefined;

afterEach(async () => {
  resetRealtimeForTests();
  resetFenceForTests();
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
  it('includes yjs_updates and the revocation marker in the session-scoped tables', () => {
    expect(SESSION_SCOPED_TABLES).toEqual([
      'notes',
      'yjs_snapshot',
      'yjs_updates',
      'sync_state',
      'outbox',
      'access_revocations',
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
    // Очередь намерения привязана к пользователю так же, как проекция (AD-37).
    await database.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts) VALUES (?, ?, ?, ?, ?, ?)',
      ['01JCMD', 'note-1', 'DELETE_NOTE', '{}', 'PENDING', 0],
    );
    // Маркер «доступ отозван» — тоже пользовательская строка (E6-S5, AC6).
    await database.driver.run(
      'INSERT INTO access_revocations (workspace_id, authorization_generation, purged_at) VALUES (?, ?, ?)',
      ['workspace-1', 8, 1_760_000_000_000],
    );
    const fencedNoteId = 'note-1';
    fenceNotes([fencedNoteId]);
    expect(isNoteFenced(fencedNoteId)).toBe(true);

    await wipeSessionData(database);

    expect(await countRows(database, 'notes')).toBe(0);
    expect(await countRows(database, 'yjs_snapshot')).toBe(0);
    expect(await countRows(database, 'yjs_updates')).toBe(0);
    expect(await countRows(database, 'sync_state')).toBe(0);
    expect(await countRows(database, 'outbox')).toBe(0);
    expect(await countRows(database, 'access_revocations')).toBe(0);
    // Fence сбрасывается вместе с маркером: иначе после входа другого
    // пользователя workspace остался бы запертым без строки-доказательства.
    expect(isNoteFenced(fencedNoteId)).toBe(false);
  });

  it('leaves the schema and the six user tables in place after a wipe', async () => {
    const database = await openTestDatabase();
    db = database;

    await wipeSessionData(database);
    await wipeSessionData(database);

    const tables = await database.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    expect(tables.map(({ name }) => name)).toEqual([
      'access_revocations',
      'notes',
      'outbox',
      'sync_state',
      'yjs_snapshot',
      'yjs_updates',
    ]);
    expect(database.schemaVersion).toBe(5);
  });
});

describe('wipe: сокет не переживает logout (E3H-S1)', () => {
  it('closes every socket inside signOut, before wipe, without a separate close', async () => {
    const database = await openTestDatabase();
    db = database;

    const order: string[] = [];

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

    const store = new Map<TokenKey, string>();
    const vault: TokenVault = {
      async get(key) {
        return store.get(key) ?? null;
      },
      async set(key, value) {
        store.set(key, value);
      },
      async delete(key) {
        store.delete(key);
      },
    };
    const api = createSessionApi({
      transport: {
        request(request) {
          order.push(new URL(request.url).pathname);
          return Promise.resolve({ status: 204, headers: {}, text: '' });
        },
      },
      apiOrigin: 'https://staging.test/v1',
      getAccessToken: () => null,
      onUnauthorized: () => Promise.resolve(),
    });
    const epochBefore = 0;
    const controller = createSessionController({
      api,
      vault,
      openDatabase: async () => {
        order.push('db');
        return database;
      },
      closeSockets: () => {
        order.push('close');
        closeAllRealtime();
      },
      timers: {
        setInterval: () => 0,
        clearInterval: () => undefined,
      },
    });

    expect(controller.getEpoch()).toBe(epochBefore);
    await controller.signOut();

    expect(controller.getEpoch()).toBe(epochBefore + 1);
    expect(order[0]).toBe('close');
    expect(order.indexOf('close')).toBeLessThan(order.indexOf('db'));
    expect(realtimeSocketsCount()).toBe(0);
    expect(sockets[0]?.readyState).toBe(FakeWebSocket.CLOSED);
    expect(store.has(TOKEN_KEYS.refresh)).toBe(false);
  });
});

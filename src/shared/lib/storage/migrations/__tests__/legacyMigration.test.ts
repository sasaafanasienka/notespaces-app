import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { SqlDriver } from '../../db/driver';
import { openNodeDatabase } from '../../db/nodeDriver';
import { openDatabase } from '../../db/openDatabase';
import { applyMigrations } from '../migrate';
import { MIGRATIONS } from '../index';
import { migrateLegacyLocalData } from '../0010_offline_drafts';

const NOTE_ID = '01JLEGACY00000000000000001';
const NEW_NOTE_ID = '01JLEGACY00000000000000002';
const WORKSPACE_ID = '01JWORK0000000000000000001';

const opened: Array<{ close(): Promise<void> }> = [];
const directories: string[] = [];

afterEach(async () => {
  for (const handle of opened.splice(0)) {
    try {
      await handle.close();
    } catch {
      // уже закрыто
    }
  }
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function temporaryPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'notespaces-legacy-'));
  directories.push(directory);
  return join(directory, 'notespaces.db');
}

async function seedV8(path: string): Promise<void> {
  const raw = await openNodeDatabase(path);
  opened.push(raw);
  await applyMigrations(raw.driver, 0, MIGRATIONS.slice(0, 8));

  await raw.driver.run(
    `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [NOTE_ID, WORKSPACE_ID, 'Server title', 'TEXT', 'READY', 2, 3, '{"id":"01JLEGACY00000000000000001"}', '2026-11-15T00:00:00.000Z'],
  );
  await raw.driver.run(
    `INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [NOTE_ID, 2, new Uint8Array([0x01, 0x02]), 4, '"ncb1.v1"', 77],
  );
  // acked=1 — уже впитанное; acked=0 — неподтверждённая правка; quarantined — чужое поколение.
  await raw.driver.run(
    'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
    [NOTE_ID, 2, 1, new Uint8Array([0x03]), 1, 0],
  );
  await raw.driver.run(
    'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
    [NOTE_ID, 2, 2, new Uint8Array([0x04]), 0, 0],
  );
  await raw.driver.run(
    'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
    [NOTE_ID, 2, 3, new Uint8Array([0x05]), 0, 1],
  );

  // Офлайн-созданная заметка 1.1.0: строки notes нет, есть CREATE_NOTE и снапшот+tail.
  await raw.driver.run(
    'INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at) VALUES (?, ?, ?, ?, ?, ?)',
    [NEW_NOTE_ID, 1, new Uint8Array([0x06]), 0, null, 78],
  );
  await raw.driver.run(
    'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, ?, ?)',
    [NEW_NOTE_ID, 1, 1, new Uint8Array([0x07]), 0, 0],
  );
  await raw.driver.run(
    'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts, conflict_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      '01JCMD0000000000000000001',
      NEW_NOTE_ID,
      'CREATE_NOTE',
      JSON.stringify({ commandId: '01JCMD0000000000000000001', type: 'CREATE_NOTE', workspaceId: WORKSPACE_ID, note: { id: NEW_NOTE_ID, type: 'TEXT', contentSchemaVersion: 1 } }),
      'PENDING',
      0,
      null,
    ],
  );

  // Все шесть note-scoped команд 1.1.0 + одна уже применённая (история).
  const commandTypes = [
    'DELETE_NOTE',
    'RESTORE_NOTE',
    'PUT_SCHEDULE',
    'DELETE_SCHEDULE',
    'PATCH_OCCURRENCE',
  ];
  let index = 0;
  for (const type of commandTypes) {
    await raw.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts, conflict_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        `01JCMD000000000000000000${index + 2}`,
        type === 'PATCH_OCCURRENCE' ? 'occ:v1:01JNOTE000000000000000001:1:2026-11-15' : NOTE_ID,
        type,
        JSON.stringify({ commandId: `01JCMD000000000000000000${index + 2}`, type }),
        index % 2 === 0 ? 'PENDING' : 'PARKED',
        1,
        index % 2 === 0 ? null : '{"problem":{}}',
      ],
    );
    index += 1;
  }
  await raw.driver.run(
    'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts, conflict_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ['01JCMD000000000000000009', NOTE_ID, 'DELETE_NOTE', JSON.stringify({ commandId: '01JCMD000000000000000009', type: 'DELETE_NOTE' }), 'APPLIED', 1, null],
  );

  await raw.close();
}

describe('legacy local data migration 1.1.0 (E11-S7, AC4)', () => {
  it('migrates unacked tail and outbox commands locally without losing rows', async () => {
    const path = await temporaryPath();
    await seedV8(path);

    const raw = await openNodeDatabase(path);
    opened.push(raw);
    const db = await openDatabase(raw);

    expect(db.schemaVersion).toBe(10);

    // Снапшоты и схема v1 не переписаны.
    const snapshots = await db.driver.getAll<{ note_id: string; state: Uint8Array; applied_seq: number }>(
      'SELECT note_id, state, applied_seq FROM yjs_snapshot ORDER BY note_id ASC',
    );
    expect(snapshots).toEqual([
      { note_id: NOTE_ID, state: new Uint8Array([0x01, 0x02]), applied_seq: 4 },
      { note_id: NEW_NOTE_ID, state: new Uint8Array([0x06]), applied_seq: 0 },
    ]);

    // Строки tail сохранились; неподтверждённые стали черновиком, остальные — нет.
    const tails = await db.driver.getAll<{
      note_id: string;
      seq: number;
      acked: number;
      quarantined: number;
      draft: number;
    }>(
      'SELECT note_id, seq, acked, quarantined, draft FROM yjs_updates ORDER BY note_id ASC, seq ASC',
    );
    expect(tails).toEqual([
      { note_id: NOTE_ID, seq: 1, acked: 1, quarantined: 0, draft: 0 },
      { note_id: NOTE_ID, seq: 2, acked: 0, quarantined: 0, draft: 1 },
      { note_id: NOTE_ID, seq: 3, acked: 0, quarantined: 1, draft: 0 },
      { note_id: NEW_NOTE_ID, seq: 1, acked: 0, quarantined: 0, draft: 1 },
    ]);

    const drafts = await db.driver.getAll<{
      note_id: string;
      generation: number;
      base_saved_revision: number;
      workspace_id: string;
      note_type: string;
    }>(
      'SELECT note_id, generation, base_saved_revision, workspace_id, note_type FROM note_drafts ORDER BY note_id ASC',
    );
    expect(drafts).toEqual([
      { note_id: NOTE_ID, generation: 2, base_saved_revision: -1, workspace_id: WORKSPACE_ID, note_type: 'TEXT' },
      { note_id: NEW_NOTE_ID, generation: 1, base_saved_revision: -1, workspace_id: WORKSPACE_ID, note_type: 'TEXT' },
    ]);

    // Все старые note-scoped команды сохранены durable, payload не изменён,
    // не-PENDING состояния переведены в LEGACY_UNSENT; история APPLIED цела.
    const commands = await db.driver.getAll<{
      command_id: string;
      type: string;
      state: string;
      payload_json: string;
    }>('SELECT command_id, type, state, payload_json FROM outbox ORDER BY command_id ASC');
    expect(commands).toHaveLength(7);
    for (const command of commands) {
      if (command.command_id === '01JCMD000000000000000009') {
        expect(command.state).toBe('APPLIED');
      } else {
        expect(command.state).toBe('LEGACY_UNSENT');
      }
      expect(JSON.parse(command.payload_json).commandId).toBe(command.command_id);
    }

    // Повторная обработка не дублирует записи и не меняет результат.
    const before = {
      drafts: await db.driver.getAll('SELECT * FROM note_drafts ORDER BY note_id ASC'),
      commands: await db.driver.getAll('SELECT * FROM outbox ORDER BY command_id ASC'),
      tails: await db.driver.getAll('SELECT * FROM yjs_updates ORDER BY note_id ASC, seq ASC'),
    };
    await db.driver.withExclusiveTransaction(async (tx) => {
      await migrateLegacyLocalData(tx);
    });
    expect(await db.driver.getAll('SELECT * FROM note_drafts ORDER BY note_id ASC')).toEqual(before.drafts);
    expect(await db.driver.getAll('SELECT * FROM outbox ORDER BY command_id ASC')).toEqual(before.commands);
    expect(await db.driver.getAll('SELECT * FROM yjs_updates ORDER BY note_id ASC, seq ASC')).toEqual(before.tails);

    // Миграция не импортирует сетевых/retired-путей (статический страж).
    const source = readFileSync(
      new URL('../0010_offline_drafts.ts', import.meta.url),
      'utf8',
    );
    expect(source).not.toMatch(/fetch\(|WebSocket|notespaces-yjs-v1|\/v1\//);
  });

  it('rolls back a failed migration run and keeps the 1.1.0 data intact', async () => {
    const path = await temporaryPath();
    await seedV8(path);

    const raw = await openNodeDatabase(path);
    opened.push(raw);

    // Драйвер-обёртка: падение внутри транзакции v10 при переводе outbox.
    const failing: SqlDriver = {
      exec: (sql) => raw.driver.exec(sql),
      run: (sql, params) => {
        if (sql.includes('UPDATE outbox SET state')) {
          return Promise.reject(new Error('simulated crash'));
        }
        return raw.driver.run(sql, params);
      },
      getAll: (sql, params) => raw.driver.getAll(sql, params),
      withExclusiveTransaction: (task) =>
        raw.driver.withExclusiveTransaction((tx) =>
          task({
            exec: (sql) => tx.exec(sql),
            run: (sql, params) => {
              if (sql.includes('UPDATE outbox SET state')) {
                return Promise.reject(new Error('simulated crash'));
              }
              return tx.run(sql, params);
            },
            getAll: (sql, params) => tx.getAll(sql, params),
            withExclusiveTransaction: (inner) => tx.withExclusiveTransaction(inner),
          }),
        ),
    };

    await expect(applyMigrations(failing, 8, MIGRATIONS)).rejects.toThrow('simulated crash');

    // Транзакция v10 откатилась: версия осталась 9, данные 1.1.0 на месте.
    const versions = await raw.driver.getAll<{ user_version: number }>('PRAGMA user_version');
    expect(versions[0]?.user_version).toBe(9);
    const outbox = await raw.driver.getAll<{ state: string }>(
      'SELECT state FROM outbox ORDER BY command_id ASC',
    );
    expect(outbox.map(({ state }) => state)).toContain('PENDING');
    expect(outbox.map(({ state }) => state)).not.toContain('LEGACY_UNSENT');
    const columns = await raw.driver.getAll<{ name: string }>(
      "PRAGMA table_info('yjs_updates')",
    );
    expect(columns.map(({ name }) => name)).not.toContain('draft');

    // Следующий успешный запуск доводит миграцию до конца без потери строк.
    await raw.close();
    const reopened = await openNodeDatabase(path);
    opened.push(reopened);
    const db = await openDatabase(reopened);
    expect(db.schemaVersion).toBe(10);
    const after = await db.driver.getAll<{ state: string }>(
      'SELECT state FROM outbox ORDER BY command_id ASC',
    );
    expect(after.filter(({ state }) => state === 'LEGACY_UNSENT')).toHaveLength(6);
  });
});

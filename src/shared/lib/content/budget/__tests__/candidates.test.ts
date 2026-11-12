/**
 * Кандидаты на вытеснение и порядок LRU (E2-S6, AC3, AC4; AD-35, AD-55).
 *
 * Проверяется выборка на настоящей базе: какие заметки в неё попадают, какие
 * защищены и в каком порядке они идут. Порядок — отдельная чистая функция, но
 * здесь он проверяется через SQL, потому что `ORDER BY last_used_at` и фильтр по
 * generation обязаны совпадать: правильная сортировка по неверному множеству
 * вытеснила бы не то.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_EVICTION_IDLE_AFTER_MS } from '@/shared/config';
import { insertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  OUTBOX_TABLE,
  listEvictionCandidates,
  sortEvictionCandidates,
  type EvictionCandidate,
} from '../candidates';
import { writeSnapshot } from '../../snapshot/snapshotRepository';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = 1_760_000_000_000;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Заметка в проекции: без неё снапшот не принадлежит ни одной строке списка. */
async function insertNote(
  database: Db,
  id: string,
  generation = 3,
): Promise<void> {
  await insertMany(database.driver, [
    {
      id,
      workspaceId: 'ws-test',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: generation,
      version: 1,
      updatedAt: '2026-11-01T00:00:00.000Z',
      title: `Заголовок ${id}`,
    },
  ]);
}

/** Строка снапшота заданного размера и «возраста». */
async function writeState(
  database: Db,
  id: string,
  options: { readonly generation?: number; readonly bytes?: number; readonly lastUsedAt?: number } = {},
): Promise<void> {
  await writeSnapshot(database.driver, {
    noteId: id,
    generation: options.generation ?? 3,
    state: new Uint8Array(options.bytes ?? 64),
    etag: null,
    lastUsedAt: options.lastUsedAt ?? NOW - 30 * DAY_MS,
  });
}

/** Таблица tail-апдейтов «как её создаст realtime-эпик» (AD-34); только в тесте. */
async function createUpdatesTable(database: Db): Promise<void> {
  await database.driver.exec(`
    CREATE TABLE yjs_updates (
      note_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      "update" BLOB NOT NULL,
      acked INTEGER NOT NULL DEFAULT 0,
      quarantined INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (note_id, generation, seq)
    );
  `);
}

/** Таблица outbox «как её создаст sync-эпик» (AD-29); только в тесте. */
async function createOutboxTable(database: Db): Promise<void> {
  await database.driver.exec(`
    CREATE TABLE ${OUTBOX_TABLE} (
      command_id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      type TEXT NOT NULL,
      state TEXT NOT NULL
    );
  `);
}

/** Заметки-кандидаты в виде «id → порядковый номер» для коротких ожиданий. */
function ids(candidates: readonly EvictionCandidate[]): readonly string[] {
  return candidates.map((candidate) => candidate.noteId);
}

describe('listEvictionCandidates: кто попадает в кандидаты (AC3)', () => {
  it('returns only notes that have a snapshot of the current generation', async () => {
    const database = await openDatabase();
    await insertNote(database, 'note-with-content');
    await insertNote(database, 'note-without-content');
    await writeState(database, 'note-with-content');

    expect(ids(await listEvictionCandidates(database.driver, { now: NOW }))).toEqual([
      'note-with-content',
    ]);
  });

  it('never returns a snapshot whose note row is missing from the projection', async () => {
    const database = await openDatabase();
    await writeState(database, 'orphan-snapshot');

    expect(await listEvictionCandidates(database.driver, { now: NOW })).toEqual([]);
  });

  it('excludes the window and the open note (AC3)', async () => {
    const database = await openDatabase();
    for (const id of ['note-a', 'note-b', 'note-c']) {
      await insertNote(database, id);
      await writeState(database, id);
    }

    const candidates = await listEvictionCandidates(database.driver, {
      now: NOW,
      protectedNoteIds: ['note-a', 'note-b'],
    });

    expect(ids(candidates)).toEqual(['note-c']);
  });

  it('excludes a note with an unfinished generation conflict (AD-35)', async () => {
    const database = await openDatabase();
    await insertNote(database, 'note-stale', 4);
    await writeState(database, 'note-stale', { generation: 3 });
    await writeState(database, 'note-stale', { generation: 4 });

    expect(await listEvictionCandidates(database.driver, { now: NOW })).toEqual([]);
  });

  it('excludes a snapshot of an older generation than the projection (AD-35)', async () => {
    const database = await openDatabase();
    await insertNote(database, 'note-old', 4);
    await writeState(database, 'note-old', { generation: 3 });

    expect(await listEvictionCandidates(database.driver, { now: NOW })).toEqual([]);
  });

  it('protects notes with unacknowledged or quarantined updates (AC3)', async () => {
    const database = await openDatabase();
    await createUpdatesTable(database);
    for (const id of ['note-unacked', 'note-quarantined', 'note-acked']) {
      await insertNote(database, id);
      await writeState(database, id);
    }
    await database.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, 3, 1, ?, 0, 0)',
      ['note-unacked', new Uint8Array(8)],
    );
    await database.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, 3, 1, ?, 1, 1)',
      ['note-quarantined', new Uint8Array(8)],
    );
    await database.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, 3, 1, ?, 1, 0)',
      ['note-acked', new Uint8Array(8)],
    );

    expect(ids(await listEvictionCandidates(database.driver, { now: NOW }))).toEqual([
      'note-acked',
    ]);
  });

  it('protects notes with outbox commands in unfinished states (AC3)', async () => {
    const database = await openDatabase();
    await createOutboxTable(database);
    for (const id of ['note-pending', 'note-parked', 'note-rejected']) {
      await insertNote(database, id);
      await writeState(database, id);
    }
    await database.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, state) VALUES (?, ?, ?, ?)',
      ['cmd-1', 'note-pending', 'UPDATE_NOTE', 'PENDING'],
    );
    await database.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, state) VALUES (?, ?, ?, ?)',
      ['cmd-2', 'note-parked', 'UPDATE_NOTE', 'PARKED'],
    );
    await database.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, state) VALUES (?, ?, ?, ?)',
      ['cmd-3', 'note-rejected', 'UPDATE_NOTE', 'REJECTED'],
    );

    expect(ids(await listEvictionCandidates(database.driver, { now: NOW }))).toEqual([
      'note-rejected',
    ]);
  });
});

describe('порядок вытеснения: сначала неиспользованные ≥ 7 дней (AC4)', () => {
  it('puts notes idle for at least 7 days first, ascending, with an inclusive boundary', async () => {
    const database = await openDatabase();
    const lastUsed = {
      // Ровно семь дней — уже «старая» заметка: граница включительная.
      'note-exactly-seven': NOW - CONTENT_EVICTION_IDLE_AFTER_MS,
      'note-eight-days': NOW - 8 * DAY_MS,
      'note-thirty-days': NOW - 30 * DAY_MS,
      'note-yesterday': NOW - DAY_MS,
    };

    for (const [id, lastUsedAt] of Object.entries(lastUsed)) {
      await insertNote(database, id);
      await writeState(database, id, { lastUsedAt });
    }

    expect(ids(await listEvictionCandidates(database.driver, { now: NOW }))).toEqual([
      'note-thirty-days',
      'note-eight-days',
      'note-exactly-seven',
      'note-yesterday',
    ]);
  });

  it('orders the fresh bucket by last_used_at as well, not by id', async () => {
    const database = await openDatabase();
    await insertNote(database, 'note-b');
    await insertNote(database, 'note-a');
    await writeState(database, 'note-b', { lastUsedAt: NOW - 1 * DAY_MS });
    await writeState(database, 'note-a', { lastUsedAt: NOW - 6 * DAY_MS });

    expect(ids(await listEvictionCandidates(database.driver, { now: NOW }))).toEqual([
      'note-a',
      'note-b',
    ]);
  });

  it('sorts a prepared candidate list by the same rule (pure function)', () => {
    const candidate = (noteId: string, lastUsedAt: number): EvictionCandidate => ({
      noteId,
      generation: 3,
      lastUsedAt,
      stateBytes: 10,
    });

    const sorted = sortEvictionCandidates(
      [
        candidate('fresh-yesterday', NOW - DAY_MS),
        candidate('stale-eight', NOW - 8 * DAY_MS),
        candidate('stale-boundary', NOW - CONTENT_EVICTION_IDLE_AFTER_MS),
        candidate('stale-thirty', NOW - 30 * DAY_MS),
        candidate('fresh-six', NOW - 6 * DAY_MS),
      ],
      { now: NOW },
    );

    expect(sorted.map((item) => item.noteId)).toEqual([
      'stale-thirty',
      'stale-eight',
      'stale-boundary',
      'fresh-six',
      'fresh-yesterday',
    ]);
  });
});

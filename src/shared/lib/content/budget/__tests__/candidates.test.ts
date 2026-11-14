/**
 * Кандидаты на вытеснение и порядок LRU (E2-S6, AC3, AC4; AD-35, AD-55).
 *
 * Проверяется выборка на настоящей базе: какие заметки в неё попадают, какие
 * защищены и в каком порядке они идут. Порядок — отдельная чистая функция, но
 * здесь он проверяется через SQL, потому что `ORDER BY last_used_at` и фильтр по
 * generation обязаны совпадать: правильная сортировка по неверному множеству
 * вытеснила бы не то.
 *
 * Защита от вытеснения командами очереди (AD-55) проверяется на **настоящей**
 * таблице `outbox` миграции v4, а не на схеме, созданной в тесте: до E6-S2
 * таблицы в базе не было, `tableExists('outbox')` отвечал «нет», и сторож не был
 * доказан ни разу (E6-S2, AC8). Строки ставятся реальным `enqueueCommand`, а
 * состояния — штатными переходами, поэтому тест падает, если схема, состояния
 * или выборка разойдутся.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_EVICTION_IDLE_AFTER_MS } from '@/shared/config';
import { insertMany, type Db } from '@/shared/lib/storage';
import {
  enqueueCommand,
  markInFlight,
  markParked,
  markRejected,
  markResolved,
} from '@/shared/lib/sync/outbox';
import { openTestDatabase } from '@/test/database';

import {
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

/**
 * Ставит в очередь настоящую команду заметки и доводит её до нужного состояния.
 *
 * `PENDING` — постановка; `IN_FLIGHT` — отправка; `PARKED` — конфликт; `RESOLVED`
 * — резолюция; `REJECTED` — терминальный отказ. Все переходы штатные, поэтому
 * тест держится за контракт репозитория, а не за текст SQL.
 */
async function writeCommand(
  database: Db,
  entityId: string,
  state: 'PENDING' | 'IN_FLIGHT' | 'PARKED' | 'RESOLVED' | 'REJECTED',
): Promise<void> {
  const stored = await enqueueCommand(database.driver, {
    type: 'DELETE_NOTE',
    noteId: entityId,
    baseVersion: 1,
  });

  if (state === 'PENDING') return;

  await markInFlight(database.driver, [stored.commandId]);

  if (state === 'IN_FLIGHT') return;
  if (state === 'PARKED') {
    await markParked(database.driver, stored.commandId, '{"currentVersion":2}');
    return;
  }
  if (state === 'RESOLVED') {
    await markParked(database.driver, stored.commandId, '{"currentVersion":2}');
    await markResolved(database.driver, stored.commandId);
    return;
  }

  await markRejected(database.driver, stored.commandId);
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
    for (const id of ['note-pending', 'note-parked', 'note-rejected']) {
      await insertNote(database, id);
      await writeState(database, id);
    }
    await writeCommand(database, 'note-pending', 'PENDING');
    await writeCommand(database, 'note-parked', 'PARKED');
    await writeCommand(database, 'note-rejected', 'REJECTED');

    expect(ids(await listEvictionCandidates(database.driver, { now: NOW }))).toEqual([
      'note-rejected',
    ]);
  });

  it('protects a note whose command is in flight or already resolved (AD-55)', async () => {
    const database = await openDatabase();
    for (const id of ['note-in-flight', 'note-resolved', 'note-free']) {
      await insertNote(database, id);
      await writeState(database, id);
    }
    await writeCommand(database, 'note-in-flight', 'IN_FLIGHT');
    await writeCommand(database, 'note-resolved', 'RESOLVED');

    expect(ids(await listEvictionCandidates(database.driver, { now: NOW }))).toEqual([
      'note-free',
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

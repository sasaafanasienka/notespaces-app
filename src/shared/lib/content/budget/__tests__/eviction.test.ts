/**
 * Вытеснение по бюджету: транзакция, guard'ы, восстановление (E2-S6, AC2, AC5–AC8).
 *
 * Проверяется настоящая база (`openTestDatabase`) и настоящий драйвер: бюджет —
 * это инвариант «на диске не больше N байт», и проверять его на заглушке
 * бессмысленно. Синтетические BLOB'ы вместо документов: интересует учёт байтов и
 * удаление строк, а не содержимое Yjs.
 *
 * guard'ы проверяются парами «вытеснения не было → guard снят → было»: именно
 * пара доказывает, что число байт изменилось из-за вытеснения, а не из-за
 * подготовки данных.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { createApiClient } from '@/shared/api';
import { EMPTY_DOCUMENTS } from '@/shared/api/__tests__/contractFixtures';
import { FakeTransport } from '@/shared/api/__tests__/fakeTransport';
import { insertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { loadNoteContent } from '../../bootstrap';
import { encodeBase64, decodeBase64 } from '../../codec/base64';
import { getContentDiagnostics, resetContentDiagnostics } from '../../prefetch/diagnostics';
import { writeSnapshot } from '../../snapshot/snapshotRepository';
import { readNoteContentState, resetContentAvailability } from '../../state';
import { createTitleWriter, writeNoteTitle, type TitleWriter } from '../../title/titleWriter';
import { contentBytes } from '../accounting';
import {
  enforceContentBudget,
  enforceContentBudgetInTransaction,
  evictNoteContent,
  getContentBudgetState,
  isContentBudgetExhausted,
  resetContentBudgetExhausted,
  resetContentBudgetState,
  setOpenNoteId,
  setPrefetchBatchActive,
} from '../eviction';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = 1_760_000_000_000;
const TEXT_UPDATE = decodeBase64(EMPTY_DOCUMENTS[0]?.updateBase64 ?? '');

let db: Db | undefined;
let writer: TitleWriter | undefined;

afterEach(async () => {
  resetContentBudgetState();
  resetContentDiagnostics();
  resetContentAvailability();
  writer?.dispose();
  writer = undefined;
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

async function insertNote(
  database: Db,
  id: string,
  options: { readonly generation?: number; readonly title?: string } = {},
): Promise<void> {
  await insertMany(database.driver, [
    {
      id,
      workspaceId: 'ws-test',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: options.generation ?? 3,
      version: 1,
      updatedAt: '2026-11-01T00:00:00.000Z',
      title: options.title ?? `Заголовок ${id}`,
    },
  ]);
}

async function writeState(
  database: Db,
  id: string,
  options: { readonly generation?: number; readonly bytes?: number; readonly lastUsedAt?: number } = {},
): Promise<void> {
  await writeSnapshot(database.driver, {
    noteId: id,
    generation: options.generation ?? 3,
    state: new Uint8Array(options.bytes ?? 400),
    etag: null,
    lastUsedAt: options.lastUsedAt ?? NOW - 30 * DAY_MS,
  });
}

/** Готовит `count` заметок одинакового размера: `note-01` — самая старая. */
async function seed(
  database: Db,
  count: number,
  options: { readonly bytes: number; readonly startAgeDays?: number },
): Promise<readonly string[]> {
  const ids: string[] = [];

  for (let index = 0; index < count; index += 1) {
    const id = `note-${String(index + 1).padStart(2, '0')}`;
    const ageDays = (options.startAgeDays ?? 30) + (count - index);
    await insertNote(database, id);
    await writeState(database, id, {
      bytes: options.bytes,
      lastUsedAt: NOW - ageDays * DAY_MS,
    });
    ids.push(id);
  }

  return ids;
}

async function snapshotIds(database: Db): Promise<readonly string[]> {
  const rows = await database.driver.getAll<{ note_id: string }>(
    'SELECT note_id FROM yjs_snapshot ORDER BY note_id',
  );

  return rows.map((row) => row.note_id);
}

/** Прокручивает микрозадачи: очередь писателя завершается без реального времени. */
async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 60; index += 1) {
    await Promise.resolve();
  }
}

/** AC8: инвариант «после вытеснения ≤ бюджета **или** кандидатов не осталось». */
async function expectBudgetInvariant(database: Db, budgetBytes: number): Promise<void> {
  const bytes = await contentBytes(database.driver);

  if (bytes <= budgetBytes) {
    return;
  }

  // Превышение допустимо только тогда, когда все оставшиеся строки защищены.
  const remaining = await snapshotIds(database);

  expect(remaining.length).toBe(0);
}

describe('enforceContentBudget: учёт и удаление в одной транзакции (AC2, AC5)', () => {
  it('does nothing while the volume is within the budget', async () => {
    const database = await openDatabase();
    await seed(database, 2, { bytes: 100 });

    const outcome = await enforceContentBudget(database.driver, { budgetBytes: 1000, now: NOW });

    expect(outcome.reason).toBe('within-budget');
    expect(outcome.bytesBefore).toBe(200);
    expect(outcome.bytesAfter).toBe(200);
    expect(outcome.evictedNotes).toBe(0);
    expect(await snapshotIds(database)).toHaveLength(2);
  });

  it('evicts the least recently used note and keeps the projection and title', async () => {
    const database = await openDatabase();
    const ids = await seed(database, 3, { bytes: 400 });

    const outcome = await enforceContentBudget(database.driver, { budgetBytes: 800, now: NOW });

    expect(outcome.reason).toBe('evicted');
    expect(outcome.evictedNotes).toBe(1);
    expect(outcome.evictedBytes).toBe(400);
    expect(outcome.bytesAfter).toBe(800);
    expect(outcome.exhausted).toBe(false);

    // Самый старый (`note-01`) ушёл первым, две остальные строки на месте.
    expect(await snapshotIds(database)).toEqual([ids[1], ids[2]]);
    await expectBudgetInvariant(database, 800);

    // Проекция и заголовок — последнее производное значение, они остаются (AD-26).
    const rows = await database.driver.getAll<{ id: string; title: string | null }>(
      'SELECT id, title FROM notes ORDER BY id',
    );

    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({ id: ids[0], title: `Заголовок ${ids[0]}` });
  });

  it('evicts yesterday\'s note only when the stale ones are not enough (AC4)', async () => {
    const database = await openDatabase();
    await insertNote(database, 'note-stale');
    await writeState(database, 'note-stale', { bytes: 400, lastUsedAt: NOW - 8 * DAY_MS });
    await insertNote(database, 'note-yesterday');
    await writeState(database, 'note-yesterday', { bytes: 400, lastUsedAt: NOW - DAY_MS });

    await enforceContentBudget(database.driver, { budgetBytes: 400, now: NOW });

    // Старой заметки хватило: вчерашняя не тронута.
    expect(await snapshotIds(database)).toEqual(['note-yesterday']);

    await enforceContentBudget(database.driver, { budgetBytes: 1, now: NOW });

    expect(await snapshotIds(database)).toEqual([]);
  });

  it('deletes every generation of the note in one transaction (AC5)', async () => {
    const database = await openDatabase();
    await insertNote(database, 'note-two-generations', { generation: 4 });
    await writeState(database, 'note-two-generations', { generation: 3 });
    await writeState(database, 'note-two-generations', { generation: 4 });
    await insertNote(database, 'note-untouched');
    await writeState(database, 'note-untouched');

    // Кандидатом такая заметка не становится (AD-35), поэтому правило проверяется
    // на самой инструкции: `WHERE note_id = ?` без фильтра по generation.
    await database.driver.withExclusiveTransaction(async (tx) => {
      await evictNoteContent(tx, 'note-two-generations');
    });

    expect(await snapshotIds(database)).toEqual(['note-untouched']);
    const rows = await database.driver.getAll<{ title: string | null }>(
      'SELECT title FROM notes WHERE id = ?',
      ['note-two-generations'],
    );

    expect(rows[0]?.title).toBe('Заголовок note-two-generations');
  });

  it('works at any configured budget, including 1 MiB (AC7)', async () => {
    const database = await openDatabase();
    const kib = 1024;
    await seed(database, 4, { bytes: 400 * kib });

    const outcome = await enforceContentBudget(database.driver, {
      budgetBytes: 1024 * kib,
      now: NOW,
    });

    expect(outcome.reason).toBe('evicted');
    expect(outcome.evictedNotes).toBe(2);
    expect(outcome.bytesAfter).toBe(800 * kib);
    await expectBudgetInvariant(database, 1024 * kib);
  });
});

describe('enforceContentBudget: guard\'ы (AC2)', () => {
  it('does not evict while a note is open, then evicts once it is closed', async () => {
    const database = await openDatabase();
    await seed(database, 2, { bytes: 400 });
    setOpenNoteId('note-01');

    const skipped = await enforceContentBudget(database.driver, { budgetBytes: 100, now: NOW });

    expect(skipped.skipped).toBe(true);
    expect(skipped.reason).toBe('open-note');
    expect(await contentBytes(database.driver)).toBe(800);
    expect(await snapshotIds(database)).toHaveLength(2);

    setOpenNoteId(null);

    const applied = await enforceContentBudget(database.driver, { budgetBytes: 100, now: NOW });

    expect(applied.skipped).toBe(false);
    expect(applied.evictedNotes).toBeGreaterThan(0);
    expect(await contentBytes(database.driver)).toBeLessThan(800);
  });

  it('does not evict during an unfinished prefetch batch, then evicts after it', async () => {
    const database = await openDatabase();
    await seed(database, 2, { bytes: 400 });
    setPrefetchBatchActive(true);

    const skipped = await enforceContentBudget(database.driver, { budgetBytes: 100, now: NOW });

    expect(skipped.reason).toBe('prefetch-active');
    expect(await contentBytes(database.driver)).toBe(800);

    setPrefetchBatchActive(false);

    const applied = await enforceContentBudget(database.driver, { budgetBytes: 100, now: NOW });

    expect(applied.reason).toBe('evicted');
    expect(await contentBytes(database.driver)).toBeLessThan(800);
  });

  it('waits for a foreign transaction instead of interleaving with it, then evicts', async () => {
    const database = await openDatabase();
    await seed(database, 2, { bytes: 400 });

    // Чужая транзакция держит писателя (AD-25). Вытеснение не вклинивается в
    // неё и не падает на втором `BEGIN IMMEDIATE`: оно встаёт в очередь
    // писателя и стартует после коммита чужой работы.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const foreign = database.driver.withExclusiveTransaction(async () => {
      await gate;
    });

    let resolved = false;
    const enforcement = enforceContentBudget(database.driver, {
      budgetBytes: 100,
      now: NOW,
    }).then((outcome) => {
      resolved = true;

      return outcome;
    });

    await flushMicrotasks();

    expect(resolved).toBe(false);
    expect(await contentBytes(database.driver)).toBe(800);

    release();
    await foreign;

    const applied = await enforcement;

    expect(applied.reason).toBe('evicted');
    expect(await contentBytes(database.driver)).toBeLessThan(800);
  });

  it('runs accounting and eviction inside the snapshot write transaction (AC2, AD-25)', async () => {
    const database = await openDatabase();
    await seed(database, 2, { bytes: 300 });
    const bytesBefore = await contentBytes(database.driver);

    // Падение после записи откатывает и запись, и вытеснение: они в одной
    // транзакции, поэтому «записали, но не посчитали» невозможно.
    await expect(
      writeSnapshot(
        database.driver,
        {
          noteId: 'note-new',
          generation: 3,
          state: new Uint8Array(500),
          etag: null,
          lastUsedAt: NOW,
        },
        {
          afterWrite: async (tx) => {
            // Бюджет задаётся явно: по умолчанию в этой транзакции пошло бы
            // 64 MiB, вытеснения не случилось бы, и откат было бы не на чем
            // увидеть.
            await enforceContentBudgetInTransaction(tx, { budgetBytes: 100, now: NOW });
            throw new Error('rollback after eviction');
          },
        },
      ),
    ).rejects.toThrow('rollback after eviction');

    expect(await contentBytes(database.driver)).toBe(bytesBefore);
    expect(await snapshotIds(database)).toEqual(['note-01', 'note-02']);
  });
});

describe('enforceContentBudget: кандидатов нет (AC6)', () => {
  it('keeps protected rows, raises the flag and stops growing', async () => {
    const database = await openDatabase();
    await insertNote(database, 'note-window');
    await writeState(database, 'note-window', { bytes: 400 });
    const bytesBefore = await contentBytes(database.driver);

    const outcome = await enforceContentBudget(database.driver, {
      budgetBytes: 100,
      now: NOW,
      protectedNoteIds: ['note-window'],
    });

    expect(outcome.reason).toBe('no-candidates');
    expect(outcome.exhausted).toBe(true);
    expect(outcome.evictedNotes).toBe(0);
    expect(outcome.protectedNotes).toBe(1);
    expect(await contentBytes(database.driver)).toBe(bytesBefore);
    expect(await snapshotIds(database)).toEqual(['note-window']);
    expect(isContentBudgetExhausted()).toBe(true);
    expect(getContentBudgetState().lastOutcome?.reason).toBe('no-candidates');

    resetContentBudgetExhausted();

    expect(isContentBudgetExhausted()).toBe(false);
  });
});

describe('enforceContentBudget: восстановление после вытеснения (AC5)', () => {
  it('marks the note unavailable, then GET restores the snapshot and the title', async () => {
    const database = await openDatabase();
    writer = createTitleWriter({ openDatabase: async () => ({ driver: database.driver }) });

    // Документ с заголовком — тот же, что придёт из сети при повторном `GET`.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, TEXT_UPDATE);
    doc.getText('title').insert(0, 'Заголовок из сети');
    doc.getXmlFragment('body');
    const state = Y.encodeStateAsUpdate(doc);

    await insertNote(database, 'note-1');
    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state,
      etag: '"ncb1.saved"',
      lastUsedAt: NOW - 30 * DAY_MS,
    });
    await writeNoteTitle(database.driver, 'note-1', 'Заголовок');

    await enforceContentBudget(database.driver, { budgetBytes: 1, now: NOW });

    expect(await snapshotIds(database)).toEqual([]);
    expect(await readNoteContentState(database.driver, 'note-1', 3)).toBe('unavailable');

    const transport = new FakeTransport([
      {
        status: 200,
        headers: { etag: '"ncb1.fresh"' },
        body: JSON.stringify({
          noteId: 'note-1',
          noteGeneration: 3,
          schemaVersion: 1,
          stateVector: EMPTY_DOCUMENTS[0]?.stateVectorBase64 ?? 'AQEC',
          update: encodeBase64(state),
          savedRevision: 1,
        }),
      },
    ]);
    const client = createApiClient({
      transport,
      apiOrigin: 'https://staging.invalid/v1',
      sleep: async () => undefined,
      random: () => 0,
    });

    const result = await loadNoteContent(
      {
        client,
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: writer,
        now: () => NOW,
      },
      { noteId: 'note-1', noteType: 'TEXT', noteGeneration: 3 },
    );

    expect(result.kind).toBe('applied');
    expect(await snapshotIds(database)).toEqual(['note-1']);
    expect(await readNoteContentState(database.driver, 'note-1', 3)).toBe('loaded');

    await writer.flush();

    const rows = await database.driver.getAll<{ title: string | null }>(
      'SELECT title FROM notes WHERE id = ?',
      ['note-1'],
    );

    expect(rows[0]?.title).toBe('Заголовок из сети');
  });
});

describe('enforceContentBudget: диагностика бюджета (AC9)', () => {
  it('publishes bytes, snapshot rows, the budget and the last eviction', async () => {
    const database = await openDatabase();
    await seed(database, 3, { bytes: 400 });

    await enforceContentBudget(database.driver, { budgetBytes: 800, now: NOW });

    const snapshot = getContentDiagnostics().getSnapshot();

    expect(snapshot.contentBytes).toBe(800);
    expect(snapshot.snapshotRows).toBe(2);
    expect(snapshot.contentBudgetBytes).toBe(800);
    expect(snapshot.lastEvictedNotes).toBe(1);
    expect(snapshot.budgetExhausted).toBe(false);
  });
});

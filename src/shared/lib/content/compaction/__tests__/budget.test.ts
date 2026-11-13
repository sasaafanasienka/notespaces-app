/**
 * Бюджет контента при компакции (E3-S5, AC8; AD-55).
 *
 * Компакция меняет размеры `yjs_snapshot` и `yjs_updates`, значит учёт объёма
 * обязан произойти в той же транзакции и после записи. Проверяется три вещи:
 * - при превышении бюджета вытеснение срабатывает в этой же транзакции, и
 *   инвариант «≤ бюджета **или** кандидатов нет» держится;
 * - открытая заметка и строки `acked = 0` защищены: компакция не может вытеснить
 *   то, что только что подтвердила, и не может тронуть непокрытое;
 * - падение учёта объёма откатывает всю компакцию, а не оставляет её
 *   «наполовину применённой».
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';
import { writeSnapshot } from '../../snapshot/snapshotRepository';

import { contentBytes } from '../../budget/accounting';
import { enforceContentBudget, resetContentBudgetState } from '../../budget/eviction';
import { appendUpdate } from '../../tail/tailRepository';
import {
  appendIncrements,
  buildDeleteSetFixture,
  buildIncrementAfter,
  failingDriver,
  insertingAfterPendingDriver,
  readSnapshotRow,
  readTailRows,
  runCompaction,
  seedCompactionScenario,
  seedNote,
  seedSnapshot,
  NOW,
  GENERATION,
  NOTE_ID,
} from './support';

const NOTE_BYTES = 32 * 1024;
const BUDGET_BYTES = 40 * 1024;

let db: Db | undefined;

afterEach(async () => {
  resetContentBudgetState();
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Соседние заметки со «старыми» снапшотами: материал для вытеснения по LRU. */
async function seedStaleNotes(
  database: Db,
  ids: readonly string[],
): Promise<void> {
  for (const [index, noteId] of ids.entries()) {
    await seedNote(database, { noteId });
    await writeSnapshot(database.driver, {
      noteId,
      generation: GENERATION,
      state: new Uint8Array(NOTE_BYTES),
      etag: null,
      lastUsedAt: NOW - 10_000 - index * 1000,
    });
  }
}

async function snapshotNoteIds(database: Db): Promise<readonly string[]> {
  const rows = await database.driver.getAll<{ note_id: string }>(
    'SELECT note_id FROM yjs_snapshot ORDER BY note_id ASC',
  );

  return rows.map(({ note_id }) => note_id);
}

describe('AC8: учёт бюджета в той же транзакции', () => {
  it('evicts down to the budget after the merge and keeps the compacted note', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    await seedStaleNotes(database, ['note-2', 'note-3']);

    const bytesBefore = await contentBytes(database.driver);
    expect(bytesBefore).toBeGreaterThan(BUDGET_BYTES);

    const result = await runCompaction(database, fixture.stateVector, {
      budget: { budgetBytes: BUDGET_BYTES, now: NOW },
    });

    expect(result.compacted).toBe(true);
    expect(result.eviction).not.toBeNull();
    expect(result.eviction?.reason).toBe('evicted');
    expect(result.eviction?.evictedNotes).toBeGreaterThan(0);
    // Инвариант AC8: уложились в бюджет.
    expect(result.eviction?.bytesAfter).toBeLessThanOrEqual(BUDGET_BYTES);
    expect(await contentBytes(database.driver)).toBeLessThanOrEqual(BUDGET_BYTES);

    // Компактная заметка — самая свежая (`last_used_at = now`), её не вытеснили.
    const compacted = await readSnapshotRow(database);

    expect(compacted?.appliedSeq).toBe(3);
    expect((await readTailRows(database))).toEqual([]);
    expect(await snapshotNoteIds(database)).toContain(NOTE_ID);
  });

  it('keeps the open note and unacked rows untouched under a tiny budget', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);
    const late = buildIncrementAfter(fixture, 'Непокрытое');

    const result = await runCompaction(database, fixture.stateVector, {
      // Открытая заметка — эта же: guard E2-S6 запрещает вытеснение вовсе.
      budget: { budgetBytes: 1, now: NOW, openNoteId: NOTE_ID },
      driver: insertingAfterPendingDriver(database.driver, async () => {
        await appendUpdate(database.driver, {
          noteId: NOTE_ID,
          generation: GENERATION,
          update: late,
        });
      }),
    });

    expect(result.compacted).toBe(true);
    expect(result.eviction?.skipped).toBe(true);
    expect(result.eviction?.reason).toBe('open-note');

    // Бюджет превышен, но защищённое не тронуто: снапшот на месте, непокрытая
    // строка осталась `acked = 0`, как и была.
    expect(await contentBytes(database.driver)).toBeGreaterThan(1);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(3);
    expect((await readTailRows(database)).map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 4, acked: 0 },
    ]);
  });

  it('stops when every candidate is protected and leaves the budget exceeded', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    await seedStaleNotes(database, ['note-2']);

    const result = await runCompaction(database, fixture.stateVector, {
      budget: {
        budgetBytes: 1024,
        now: NOW,
        protectedNoteIds: [NOTE_ID, 'note-2'],
      },
    });

    expect(result.compacted).toBe(true);
    expect(result.eviction?.reason).toBe('no-candidates');
    expect(result.eviction?.evictedNotes).toBe(0);
    expect(result.eviction?.exhausted).toBe(true);
    // Кандидатов нет — бюджет может быть превышен, но защищённое цело.
    expect(await snapshotNoteIds(database)).toEqual([NOTE_ID, 'note-2']);
  });

  it('never evicts the note it has just compacted (AC8)', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    // Единственная заметка и бюджет меньше её: кандидатов нет, если компакция
    // защищает то, что только что подтвердила.
    const result = await runCompaction(database, fixture.stateVector, {
      budget: { budgetBytes: 1, now: NOW },
    });

    expect(result.compacted).toBe(true);
    expect(result.eviction?.reason).toBe('no-candidates');
    expect(result.eviction?.evictedNotes).toBe(0);
    expect(result.eviction?.exhausted).toBe(true);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(3);
    expect(await snapshotNoteIds(database)).toEqual([NOTE_ID]);
  });

  it('rolls back the whole compaction when the budget step throws (AC4, AC8)', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    await expect(
      runCompaction(database, fixture.stateVector, {
        budget: { budgetBytes: BUDGET_BYTES, now: NOW },
        driver: failingDriver(database.driver, /SUM\(length\(state\)\)/),
      }),
    ).rejects.toThrow('injected compaction failure');

    // Учёт объёма был внутри транзакции — значит откатилось всё: и acked, и
    // снапшот, и удаление.
    expect((await readTailRows(database)).map(({ acked }) => acked)).toEqual([0, 0, 0]);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.state).toEqual(fixture.base);
    expect(snapshot?.appliedSeq).toBe(0);
  });
});

describe('E5-S1 AC5: DS-строку не забирает вытеснение (AD-55)', () => {
  it('keeps the note with a delete set row and evicts the neighbours instead', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    // Заметка после компакции: снапшот + ровно одна pending DS-строка `acked = 0`.
    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base, lastUsedAt: NOW - 100_000 });
    await appendIncrements(database, [fixture.mixed]);
    await runCompaction(database, fixture.afterMixed);

    expect((await readTailRows(database)).map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 2, acked: 0 },
    ]);

    // Соседние старые заметки — материал для вытеснения.
    await seedStaleNotes(database, ['note-2', 'note-3']);

    // Бюджет меньше объёма пары: вытеснение запускается честно.
    const outcome = await enforceContentBudget(database.driver, {
      budgetBytes: 1,
      now: NOW,
      openNoteId: null,
      prefetchBatchActive: false,
    });

    expect(outcome.skipped).toBe(false);
    expect(outcome.reason).toBe('evicted');
    expect(outcome.evictedNotes).toBeGreaterThan(0);

    // DS-строка и снапшот на месте: работает существующий guard `acked = 0`,
    // второго guard'а под DS-строку не заведено.
    expect((await readTailRows(database)).map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 2, acked: 0 },
    ]);
    expect((await readSnapshotRow(database))?.appliedSeq).toBe(1);
    expect(await snapshotNoteIds(database)).toContain(NOTE_ID);
    // Соседей действительно вытеснили — иначе тест доказывал бы «ничего не делали».
    expect(await snapshotNoteIds(database)).not.toContain('note-2');
  });
});

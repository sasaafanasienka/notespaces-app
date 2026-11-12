/**
 * Замеры бюджета и вытеснения на синтетике (E2-S6, AC8).
 *
 * Сценарий: 1000 заметок по 100 KiB ≈ 100 MiB при бюджете устройства 64 MiB.
 * Числа печатаются строкой `[S2.6] …` и переносятся в `measurements.md` из
 * прогона, а не из головы. Тест проверяет **инвариант**, а не конкретное число
 * вытесненных заметок: «после вытеснения объём ≤ бюджета **или** кандидатов не
 * осталось» (AC8). Сколько именно заметок уйдёт, зависит от их размеров и
 * порядка — это производная, а не требование.
 *
 * Защищённые строки в сценарии настоящие:
 * - 10 заметок видимого окна (`protectedNoteIds`);
 * - 1 открытая заметка (тоже через `protectedNoteIds`: отдельный guard
 *   `openNoteId` остановил бы весь проход, а здесь важно, что именно сохраняется);
 * - 3 заметки с неотправленными апдейтами — на таблице `yjs_updates`, которую
 *   создаёт тест (в схеме приложения её нет, миграция не меняется).
 *
 * Второй сценарий — «кандидатов нет»: бюджет превышен, но вытеснять некого.
 * Проверяется, что байты не изменились, защищённые строки целы, флаг поднят.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_BUDGET_BYTES } from '@/shared/config';
import { insertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { contentBytes } from '../accounting';
import { enforceContentBudget, isContentBudgetExhausted, resetContentBudgetState } from '../eviction';

const NOTES = 1000;
const NOTE_BYTES = 100 * 1024;
const NOW = 1_760_000_000_000;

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

function noteId(index: number): string {
  return `note-${String(index).padStart(4, '0')}`;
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

/**
 * Готовит сценарий одной транзакцией.
 *
 * Одна транзакция — не оптимизация ради теста: 1000 отдельных коммитов по 100 KiB
 * на Windows дали бы минуты, а мерим мы вытеснение, а не запись.
 */
async function seed(
  database: Db,
  options: { readonly notes: number; readonly noteBytes: number },
): Promise<void> {
  const state = new Uint8Array(options.noteBytes);

  await insertMany(
    database.driver,
    Array.from({ length: options.notes }, (_, index) => ({
      id: noteId(index),
      workspaceId: 'ws-measure',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: 1,
      version: 1,
      updatedAt: '2026-11-12T00:00:00.000Z',
      title: `Заголовок ${noteId(index)}`,
    })),
  );

  await database.driver.withExclusiveTransaction(async (tx) => {
    for (let index = 0; index < options.notes; index += 1) {
      await tx.run(
        'INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at) VALUES (?, 1, ?, 0, NULL, ?)',
        [noteId(index), state, NOW - index * 1000],
      );
    }
  });
}

async function snapshotCountFor(database: Db, ids: readonly string[]): Promise<number> {
  if (ids.length === 0) {
    return 0;
  }

  const placeholders = ids.map(() => '?').join(', ');
  const rows = await database.driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM yjs_snapshot WHERE note_id IN (${placeholders})`,
    [...ids],
  );

  return rows[0]?.total ?? 0;
}

describe('S2.6 — бюджет и вытеснение: 1000 заметок ≈ 100 MiB (AC8)', () => {
  it('evicts down to the budget and keeps every protected row', async () => {
    const database = await openDatabase();
    await seed(database, { notes: NOTES, noteBytes: NOTE_BYTES });
    await createUpdatesTable(database);

    const windowIds = Array.from({ length: 10 }, (_, index) => noteId(index));
    const openNoteId = noteId(10);
    const unackedIds = [noteId(11), noteId(12), noteId(13)];

    for (const id of unackedIds) {
      await database.driver.run(
        'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, 1, 1, ?, 0, 0)',
        [id, new Uint8Array(16)],
      );
    }

    const protectedIds = [...windowIds, openNoteId];
    const allProtected = [...protectedIds, ...unackedIds];
    const bytesBefore = await contentBytes(database.driver);
    const protectedRowsBefore = await snapshotCountFor(database, allProtected);

    const outcome = await enforceContentBudget(database.driver, {
      budgetBytes: CONTENT_BUDGET_BYTES,
      now: NOW,
      protectedNoteIds: protectedIds,
    });

    const bytesAfter = await contentBytes(database.driver);
    const protectedRowsAfter = await snapshotCountFor(database, allProtected);
    const remainingRows = await database.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM yjs_snapshot',
    );

    console.log(
      `[S2.6] ${JSON.stringify({
        notes: NOTES,
        noteBytes: NOTE_BYTES,
        bytesBefore,
        bytesAfter,
        budgetBytes: CONTENT_BUDGET_BYTES,
        evictedNotes: outcome.evictedNotes,
        evictedBytes: outcome.evictedBytes,
        protectedNotes: allProtected.length,
        protectedRowsBefore,
        protectedRowsAfter,
        remainingRows: remainingRows[0]?.total ?? 0,
        durationMs: outcome.durationMs,
        exhausted: outcome.exhausted,
      })}`,
    );

    expect(bytesBefore).toBe(NOTES * NOTE_BYTES + unackedIds.length * 16);
    expect(outcome.reason).toBe('evicted');
    expect(outcome.evictedNotes).toBeGreaterThan(0);

    // Инвариант AC8: либо объём уложился в бюджет, либо кандидатов не осталось.
    expect(bytesAfter <= CONTENT_BUDGET_BYTES || outcome.evictedNotes === 0).toBe(true);
    expect(bytesAfter).toBeLessThan(bytesBefore);

    // Защищённые строки не тронуты — ни окно, ни открытая заметка, ни правки.
    expect(protectedRowsAfter).toBe(protectedRowsBefore);
    expect(protectedRowsAfter).toBe(allProtected.length);
    // Проекция и заголовки остаются у всех, включая вытесненные (AD-26).
    const notes = await database.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM notes WHERE title IS NOT NULL',
    );

    expect(notes[0]?.total).toBe(NOTES);
    // Сценарий пишет ~100 MiB на диск: на загруженной машине это дольше
    // стандартных пяти секунд, а мерим мы вытеснение, а не скорость диска.
  }, 120_000);

  it('stops without deleting anything when there are no candidates left (AC6, AC8)', async () => {
    const database = await openDatabase();
    await seed(database, { notes: 3, noteBytes: NOTE_BYTES });

    const allIds = [noteId(0), noteId(1), noteId(2)];
    const bytesBefore = await contentBytes(database.driver);

    const outcome = await enforceContentBudget(database.driver, {
      // Бюджет меньше одной заметки: превышение гарантировано.
      budgetBytes: 1024,
      now: NOW,
      protectedNoteIds: allIds,
    });

    const bytesAfter = await contentBytes(database.driver);

    console.log(
      `[S2.6-empty] ${JSON.stringify({
        notes: 3,
        noteBytes: NOTE_BYTES,
        bytesBefore,
        bytesAfter,
        budgetBytes: 1024,
        reason: outcome.reason,
        evictedNotes: outcome.evictedNotes,
        protectedNotes: allIds.length,
        exhausted: outcome.exhausted,
        budgetExhaustedFlag: isContentBudgetExhausted(),
        durationMs: outcome.durationMs,
      })}`,
    );

    expect(outcome.reason).toBe('no-candidates');
    expect(outcome.evictedNotes).toBe(0);
    expect(bytesAfter).toBe(bytesBefore);
    expect(outcome.exhausted).toBe(true);
    expect(isContentBudgetExhausted()).toBe(true);
    expect(await snapshotCountFor(database, allIds)).toBe(3);
  }, 120_000);
});

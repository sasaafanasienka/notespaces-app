import { describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '../../../../../test/database';
import { readTailCounters, resolveTailCountersView } from '../tailCounters';
import { appendUpdate } from '../tailRepository';

/**
 * Счётчики хвоста открытой заметки (E3H-S4, AC3).
 *
 * Стенд — настоящая SQLite (`openTestDatabase`: та же схема, та же миграция v3),
 * сети нет (её запрещает `src/test/setup.ts`). Числа проверяются по строкам,
 * которые тест сам положил в `yjs_updates`: счётчик обязан отвечать на «сколько
 * строк и сколько байт `length(update)`», а не на что-то рядом.
 */

const NOTE = 'note-tail-a';
const OTHER_NOTE = 'note-tail-b';

function bytes(length: number): Uint8Array {
  return new Uint8Array(length).fill(7);
}

async function withDatabase(task: (db: Db) => Promise<void>): Promise<void> {
  const db = await openTestDatabase();

  try {
    await task(db);
  } finally {
    await db.close();
  }
}

describe('readTailCounters (AC3)', () => {
  it('returns two zeros for a note without tail rows', async () => {
    await withDatabase(async (db) => {
      expect(await readTailCounters(db.driver, NOTE)).toEqual({ rows: 0, bytes: 0 });
    });
  });

  it('counts rows and the sum of length(update) for the note', async () => {
    await withDatabase(async (db) => {
      await appendUpdate(db.driver, { noteId: NOTE, generation: 1, update: bytes(10) });
      await appendUpdate(db.driver, { noteId: NOTE, generation: 1, update: bytes(25) });

      expect(await readTailCounters(db.driver, NOTE)).toEqual({ rows: 2, bytes: 35 });
    });
  });

  it('counts every generation of the same note and nothing of the neighbours', async () => {
    await withDatabase(async (db) => {
      await appendUpdate(db.driver, { noteId: NOTE, generation: 1, update: bytes(4) });
      await appendUpdate(db.driver, { noteId: NOTE, generation: 2, update: bytes(6) });
      await appendUpdate(db.driver, { noteId: OTHER_NOTE, generation: 1, update: bytes(100) });

      expect(await readTailCounters(db.driver, NOTE)).toEqual({ rows: 2, bytes: 10 });
      expect(await readTailCounters(db.driver, OTHER_NOTE)).toEqual({ rows: 1, bytes: 100 });
    });
  });

  it('counts quarantined rows too: they still occupy the tail', async () => {
    await withDatabase(async (db) => {
      await appendUpdate(db.driver, {
        noteId: NOTE,
        generation: 1,
        update: bytes(12),
        quarantined: true,
      });

      expect(await readTailCounters(db.driver, NOTE)).toEqual({ rows: 1, bytes: 12 });
    });
  });
});

describe('resolveTailCountersView (AC3)', () => {
  it('says there is nothing to count when no note is open', () => {
    expect(resolveTailCountersView({ openNoteId: null, counters: { rows: 3, bytes: 90 } })).toEqual({
      kind: 'no-open-note',
    });
  });

  it('shows only the two numbers of the open note', () => {
    const view = resolveTailCountersView({ openNoteId: NOTE, counters: { rows: 3, bytes: 90 } });

    expect(view).toEqual({ kind: 'counters', rowsText: '3', bytesText: '90' });

    if (view.kind === 'counters') {
      // Ни текста заметки, ни её id, ни байтов апдейта в подписи числа нет.
      expect(view.rowsText).toMatch(/^\d+$/);
      expect(view.bytesText).toMatch(/^\d+$/);
      expect(view.rowsText).not.toContain(NOTE);
      expect(view.bytesText).not.toContain(NOTE);
    }
  });

  it('shows the failure instead of "nothing to count" when reading failed', () => {
    expect(
      resolveTailCountersView({ openNoteId: NOTE, counters: null, failed: true }),
    ).toEqual({ kind: 'error' });

    // Без пометки об отказе отсутствие чисел — «считать не удалось», а не «ноль».
    expect(resolveTailCountersView({ openNoteId: NOTE, counters: null })).toEqual({
      kind: 'error',
    });
  });

  it('formats an empty tail as two zeros, not as an empty screen', () => {
    expect(resolveTailCountersView({ openNoteId: NOTE, counters: { rows: 0, bytes: 0 } })).toEqual({
      kind: 'counters',
      rowsText: '0',
      bytesText: '0',
    });
  });
});

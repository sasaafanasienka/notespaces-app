/**
 * Эквивалентность документа после компакции (E3-S5, AC7).
 *
 * Компакция перекладывает байты из `yjs_updates` в `yjs_snapshot` — и не имеет
 * права изменить документ. Проверяется не «байты совпали» (порядок операций Yjs
 * не обязан совпадать), а нормализованное представление: `title`, `body`, `meta`
 * и пустая разница состояний в обе стороны.
 *
 * Второй сценарий — с непокрытой строкой в tail'е: документ собран из
 * «снапшот + оставшийся tail» и обязан совпасть с эталоном, собранным применением
 * всех апдейтов к основе.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { TITLE_DEBOUNCE_MS } from '@/shared/config';
import { openTestDatabase } from '@/test/database';

import { openNoteDocument } from '../../document/open';
import { appendUpdate } from '../../tail/tailRepository';
import { createTitleWriter } from '../../title/titleWriter';
import { isCoveredByDurableStateVector } from '../durableStateVector';
import {
  buildIncrementAfter,
  insertingAfterPendingDriver,
  openFrom,
  readNoteTitle,
  runCompaction,
  seedCompactionScenario,
  GENERATION,
  NOTE_ID,
} from './support';

let db: Db | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

function readDocument(database: Db) {
  return openNoteDocument(
    { noteId: NOTE_ID, generation: GENERATION, noteType: 'TEXT' },
    { openDatabase: openFrom(database) },
  );
}

/** Нормализованное представление документа: без байтов и без порядка операций. */
function normalized(doc: Y.Doc): unknown {
  return {
    title: doc.getText('title').toString(),
    body: doc.getXmlFragment('body').toString(),
    meta: doc.getMap('meta').toJSON(),
  };
}

describe('AC7: документ до и после компакции совпадает', () => {
  it('keeps title, body and meta identical and both state diffs empty', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    const before = await readDocument(database);
    const result = await runCompaction(database, fixture.stateVector);

    expect(result).toMatchObject({ compacted: true, deletedRows: 3 });

    const after = await readDocument(database);

    // tail пуст, документ целиком в снапшоте.
    expect(after.tailCount).toBe(0);
    expect(after.appliedSeq).toBe(3);
    expect(normalized(after.doc)).toEqual(normalized(before.doc));
    expect(after.doc.getText('title').toString()).toBe(fixture.title);
    expect(after.doc.getXmlFragment('body').toString()).toBe(
      before.doc.getXmlFragment('body').toString(),
    );

    // Эквивалентность состояния: разница пуста в обе стороны.
    const beforeState = Y.encodeStateAsUpdate(before.doc);
    const afterState = Y.encodeStateAsUpdate(after.doc);

    expect(
      isCoveredByDurableStateVector(beforeState, Y.encodeStateVector(after.doc)),
    ).toBe(true);
    expect(
      isCoveredByDurableStateVector(afterState, Y.encodeStateVector(before.doc)),
    ).toBe(true);

    before.doc.destroy();
    after.doc.destroy();
  });

  it('keeps equivalence when an uncovered update stays in the tail', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);
    const late = buildIncrementAfter(fixture, 'Поздний');

    const result = await runCompaction(database, fixture.stateVector, {
      driver: insertingAfterPendingDriver(database.driver, async () => {
        await appendUpdate(database.driver, {
          noteId: NOTE_ID,
          generation: GENERATION,
          update: late,
        });
      }),
    });

    // Строка, пришедшая после DV, осталась в tail'е: документ — «снапшот + tail».
    expect(result).toMatchObject({ coveredUpdates: 3, appliedSeqAfter: 3 });
    expect((await readNoteTitle(database))).toBeNull();

    const after = await readDocument(database);

    expect(after.tailCount).toBe(1);
    expect(after.appliedSeq).toBe(4);

    // Эталон: все апдейты применены к основе вручную, в порядке `seq`.
    const reference = new Y.Doc();

    Y.applyUpdate(reference, fixture.base);
    for (const increment of fixture.increments) {
      Y.applyUpdate(reference, increment);
    }
    Y.applyUpdate(reference, late);

    expect(normalized(after.doc)).toEqual(normalized(reference));
    expect(
      isCoveredByDurableStateVector(
        Y.encodeStateAsUpdate(reference),
        Y.encodeStateVector(after.doc),
      ),
    ).toBe(true);

    after.doc.destroy();
    reference.destroy();
  });
});

describe('AC7: заголовок после компакции пересчитан писателем с дебаунсом 300 мс', () => {
  it('writes notes.title from the document after compaction, not before 300 ms', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    const result = await runCompaction(database, fixture.stateVector);

    expect(result.compacted).toBe(true);
    // Компакция не пишет `title`: это делает единственный писатель (AD-26).
    expect(await readNoteTitle(database)).toBeNull();

    const opened = await readDocument(database);
    const writer = createTitleWriter({
      openDatabase: openFrom(database),
      debounceMs: TITLE_DEBOUNCE_MS,
    });

    vi.useFakeTimers();
    writer.schedule(NOTE_ID, opened.doc);

    vi.advanceTimersByTime(TITLE_DEBOUNCE_MS - 1);
    expect(await readNoteTitle(database)).toBeNull();

    vi.advanceTimersByTime(1);
    await writer.flush();

    const written = await readNoteTitle(database);

    expect(written).toBe(opened.doc.getText('title').toString());
    expect(written).toBe(fixture.title);

    writer.dispose();
    opened.doc.destroy();
  });
});

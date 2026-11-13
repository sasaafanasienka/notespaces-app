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
import { isCoveredByDurableStateVector, readUpdateCoverage } from '../durableStateVector';
import {
  appendIncrements,
  buildDeleteSetFixture,
  buildIncrementAfter,
  deleteSetOf,
  insertingAfterPendingDriver,
  openFrom,
  readNoteTitle,
  readUpdateAt,
  runCompaction,
  seedCompactionScenario,
  seedNote,
  seedSnapshot,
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

describe('E5-S1 AC7: эквивалентность «снапшот + DS-строка» ≡ «снапшот + исходные строки»', () => {
  it('keeps the document and the delete set identical after a compaction with deletions', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();
    const order = [
      fixture.mixed,
      fixture.deletion,
      fixture.deletion2,
      fixture.structural1,
      fixture.structural2,
    ];

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base });
    await appendIncrements(database, order);

    // Эталон: основа и все исходные строки в порядке `seq`.
    const reference = new Y.Doc();

    Y.applyUpdate(reference, fixture.base);
    for (const update of order) {
      Y.applyUpdate(reference, update);
    }

    // Исходный delete set — объединение delete set'ов всех строк, на байтах.
    const expectedDeleteSet = Y.mergeDeleteSets(order.map((update) => deleteSetOf(update)));

    const before = await readDocument(database);
    const result = await runCompaction(database, fixture.full);

    expect(result).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      maxSeq: 5,
      coveredUpdates: 3,
      uncoveredUpdates: 0,
      deletedRows: 3,
      appliedSeqAfter: 5,
    });

    const after = await readDocument(database);

    // Документ тот же: `title`, `body` и `meta`.
    expect(normalized(after.doc)).toEqual(normalized(before.doc));
    expect(normalized(after.doc)).toEqual(normalized(reference));

    // Разница состояний пуста в обе стороны **по структурам**: delete set в
    // сравнение состояний не входит (он не часть state vector).
    const afterState = Y.encodeStateAsUpdate(after.doc);
    const referenceState = Y.encodeStateAsUpdate(reference);

    expect(
      readUpdateCoverage(afterState, Y.encodeStateVector(reference)).structuresCovered,
    ).toBe(true);
    expect(
      readUpdateCoverage(referenceState, Y.encodeStateVector(after.doc)).structuresCovered,
    ).toBe(true);

    // Delete set не потерян и не выдуман: он сверяется на байтах апдейтов, а не на
    // документах — GC документа укорачивает delete set и сделал бы проверку ложной.
    expect(after.tailCount).toBe(1);

    const carrierSeq = result.deleteSetRowSeq;

    expect(carrierSeq).not.toBeNull();

    const carrier = await readUpdateAt(database, carrierSeq ?? 0);

    expect(Y.equalDeleteSets(deleteSetOf(carrier), expectedDeleteSet)).toBe(true);
    expect(Y.decodeUpdate(carrier).structs).toHaveLength(0);

    // Повторная компакция с тем же DV документ не меняет.
    const again = await runCompaction(database, fixture.full);

    expect(again.compacted).toBe(false);
    expect(again.reason).toBe('ALREADY_COMPACTED');

    const afterAgain = await readDocument(database);

    expect(normalized(afterAgain.doc)).toEqual(normalized(after.doc));

    before.doc.destroy();
    after.doc.destroy();
    afterAgain.doc.destroy();
    reference.destroy();
  });
});

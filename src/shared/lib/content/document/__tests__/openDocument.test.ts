/**
 * Сборка документа из снапшота и tail'а (AC6; AD-27, AD-35; E5-S1, AC6).
 *
 * Проверяются четыре источника истины и их отсутствие:
 * - снапшот + tail — оба применяются, `appliedSeq` = максимум `seq` структурных строк;
 * - только снапшот — документ из него, tailCount 0;
 * - только tail — документ из tail'а, снапшота нет и он не появляется;
 * - ничего — пустой документ v1 in-memory, без записи «пустого снапшота».
 *
 * Плюс случай E5-S1: **DS-строка** (0 структур, непустой delete set) применяется
 * как обычная строка, но `appliedSeq` не поднимает — она не впитывается в снапшот
 * никогда. Пришедшая раньше структур паркуется (это делает Yjs), поэтому документ
 * сходится с эталоном «снапшот + все апдейты в порядке `seq`».
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { carriesOnlyDeleteSet } from '../../compaction/durableStateVector';
import { buildDeleteSetFixture } from '../../compaction/__tests__/support';
import { openNoteDocument } from '../open';
import { writeSnapshot } from '../../snapshot/snapshotRepository';
import { appendUpdate } from '../../tail/tailRepository';

const NOTE_ID = 'note-1';
const GENERATION = 3;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Полный state документа схемы v1 с заголовком. */
function fullDocumentState(title: string, noteType = 'TEXT'): Uint8Array {
  const doc = new Y.Doc();
  doc.getMap('meta').set('schemaVersion', 1);
  doc.getMap('meta').set('noteType', noteType);
  doc.getText('title').insert(0, title);
  if (noteType === 'TEXT') {
    doc.getXmlFragment('body');
  } else {
    doc.getArray('items');
  }

  const state = Y.encodeStateAsUpdate(doc);
  doc.destroy();

  return state;
}

/**
 * База «a» и два инкремента «b», «c» поверх неё.
 *
 * Инкременты считаются от state vector базы, поэтому применяются к документу,
 * восстановленному из снапшота, а не только к исходному.
 */
function snapshotWithIncrements(): {
  readonly base: Uint8Array;
  readonly increments: readonly Uint8Array[];
} {
  const doc = new Y.Doc();
  doc.getMap('meta').set('schemaVersion', 1);
  doc.getMap('meta').set('noteType', 'TEXT');
  doc.getText('title').insert(0, 'a');
  const base = Y.encodeStateAsUpdate(doc);
  const title = doc.getText('title');
  const increments: Uint8Array[] = [];
  let vector = Y.encodeStateVector(doc);

  for (const character of ['b', 'c']) {
    title.insert(title.length, character);
    increments.push(Y.encodeStateAsUpdate(doc, vector));
    vector = Y.encodeStateVector(doc);
  }

  doc.destroy();

  return { base, increments };
}

async function openNote(database: Db, noteType = 'TEXT') {
  return openNoteDocument(
    { noteId: NOTE_ID, generation: GENERATION, noteType },
    { openDatabase: async () => database },
  );
}

async function countSnapshots(database: Db): Promise<number> {
  const rows = await database.driver.getAll<{ total: number }>(
    'SELECT COUNT(*) AS total FROM yjs_snapshot',
  );

  return rows[0]?.total ?? 0;
}

describe('openNoteDocument: пустой документ (AC6)', () => {
  it('builds an in-memory v1 document with meta/title/body and writes nothing', async () => {
    const database = await openDatabase();

    const opened = await openNote(database);

    expect(opened.appliedSeq).toBe(0);
    expect(opened.tailCount).toBe(0);
    expect(opened.snapshotStateBytes).toBe(0);
    expect(opened.doc.getMap('meta').get('schemaVersion')).toBe(1);
    expect(opened.doc.getMap('meta').get('noteType')).toBe('TEXT');
    expect([...opened.doc.share.keys()].sort()).toEqual(['body', 'meta', 'title']);
    expect(opened.doc.getText('title').toString()).toBe('');

    // Пустой документ — отсутствие контента, а не скачанный контент: строка
    // снапшота не пишется.
    expect(await countSnapshots(database)).toBe(0);

    opened.doc.destroy();
  });

  it('materializes the checklist root for CHECKLIST', async () => {
    const database = await openDatabase();

    const opened = await openNote(database, 'CHECKLIST');

    expect(opened.doc.getMap('meta').get('noteType')).toBe('CHECKLIST');
    expect([...opened.doc.share.keys()].sort()).toEqual(['items', 'meta', 'title']);
    expect(opened.doc.getArray('items').length).toBe(0);

    opened.doc.destroy();
  });

  it('stays empty when the only tail rows are quarantined', async () => {
    const database = await openDatabase();

    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      update: fullDocumentState('stale'),
      quarantined: true,
    });

    const opened = await openNote(database);

    expect(opened.appliedSeq).toBe(0);
    expect(opened.tailCount).toBe(0);
    expect(opened.doc.getText('title').toString()).toBe('');
    expect(await countSnapshots(database)).toBe(0);

    opened.doc.destroy();
  });
});

describe('openNoteDocument: снапшот и tail (AC6)', () => {
  it('opens a note from the snapshot when there is no tail', async () => {
    const database = await openDatabase();
    const state = fullDocumentState('  Снимок  ');

    await writeSnapshot(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      state,
      etag: '"ncb1.snapshot"',
      lastUsedAt: 1,
      appliedSeq: 4,
    });

    const opened = await openNote(database);

    expect(opened.doc.getText('title').toString()).toBe('  Снимок  ');
    expect(opened.snapshotStateBytes).toBe(state.length);
    expect(opened.tailCount).toBe(0);
    // Снапшот уже впитал апдейты до seq 4: максимум применённого — 4.
    expect(opened.appliedSeq).toBe(4);

    opened.doc.destroy();
  });

  it('opens a note from the tail when there is no snapshot', async () => {
    const database = await openDatabase();

    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      update: fullDocumentState('Из tail'),
    });

    const opened = await openNote(database);

    expect(opened.doc.getMap('meta').get('schemaVersion')).toBe(1);
    expect(opened.doc.getText('title').toString()).toBe('Из tail');
    expect(opened.snapshotStateBytes).toBe(0);
    expect(opened.tailCount).toBe(1);
    expect(opened.appliedSeq).toBe(1);
    expect(await countSnapshots(database)).toBe(0);

    opened.doc.destroy();
  });

  it('applies snapshot then tail by seq and reports appliedSeq as the clean maximum', async () => {
    const database = await openDatabase();
    const { base, increments } = snapshotWithIncrements();

    await writeSnapshot(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      state: base,
      etag: '"ncb1.tail"',
      lastUsedAt: 1,
    });
    for (const increment of increments) {
      await appendUpdate(database.driver, {
        noteId: NOTE_ID,
        generation: GENERATION,
        update: increment,
      });
    }

    const opened = await openNote(database);

    expect(opened.doc.getText('title').toString()).toBe('abc');
    expect(opened.tailCount).toBe(2);
    expect(opened.snapshotStateBytes).toBe(base.length);
    // Хвост нумеруется с 1 (в снапшоте applied_seq = 0, как после bootstrap):
    // максимум применённого — 2.
    expect(opened.appliedSeq).toBe(2);

    opened.doc.destroy();
  });

  it('ignores snapshot rows of another generation (AD-35)', async () => {
    const database = await openDatabase();

    await writeSnapshot(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION + 1,
      state: fullDocumentState('Другая generation'),
      etag: null,
      lastUsedAt: 1,
    });

    const opened = await openNote(database);

    expect(opened.doc.getText('title').toString()).toBe('');
    expect(opened.snapshotStateBytes).toBe(0);
    expect(opened.appliedSeq).toBe(0);

    opened.doc.destroy();
  });
});

describe('E5-S1 AC6: DS-строка при открытии заметки', () => {
  /** Нормализованное представление документа: без байтов и без порядка операций. */
  function normalized(doc: Y.Doc): unknown {
    return {
      title: doc.getText('title').toString(),
      body: doc.getXmlFragment('body').toString(),
      meta: doc.getMap('meta').toJSON(),
    };
  }

  it('applies the delete set row but does not raise appliedSeq from it', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    // Снапшот уже впитал структуры до seq 2: DS-строка получает seq 3.
    await writeSnapshot(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      state: fixture.base,
      etag: '"ncb1.ds"',
      lastUsedAt: 1,
      appliedSeq: 2,
    });
    const seq = await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      update: fixture.deletion,
    });

    expect(seq).toBe(3);
    expect(Y.decodeUpdate(fixture.deletion).structs).toHaveLength(0);
    expect(carriesOnlyDeleteSet(fixture.deletion)).toBe(true);

    const opened = await openNote(database);
    const reference = new Y.Doc();

    Y.applyUpdate(reference, fixture.base);
    Y.applyUpdate(reference, fixture.deletion);

    // Документ тот же, что «снапшот + все апдейты по seq», а граница — 2.
    expect(normalized(opened.doc)).toEqual(normalized(reference));
    expect(opened.tailCount).toBe(1);
    expect(opened.appliedSeq).toBe(2);

    // Повторное применение тех же байтов не меняет ни один корень.
    const before = normalized(opened.doc);

    Y.applyUpdate(opened.doc, fixture.deletion);
    expect(normalized(opened.doc)).toEqual(before);

    const again = await openNote(database);

    expect(normalized(again.doc)).toEqual(before);
    expect(again.appliedSeq).toBe(2);

    opened.doc.destroy();
    again.doc.destroy();
    reference.destroy();
  });

  it('parks a delete set row that arrives before the structures it deletes', async () => {
    // Источник: клиент, который знает текст и удаляет его часть.
    const source = new Y.Doc();

    source.clientID = 777;
    const sourceTitle = source.getText('title');

    sourceTitle.insert(0, 'abcdef');
    const structureUpdate = Y.encodeStateAsUpdate(source);
    const knownVector = Y.encodeStateVector(source);

    sourceTitle.delete(0, 3);
    // 0 структур и delete set: удаление приходит раньше структур, которых касается.
    const deleteSetUpdate = Y.encodeStateAsUpdate(source, knownVector);

    expect(Y.decodeUpdate(deleteSetUpdate).structs).toHaveLength(0);
    expect(carriesOnlyDeleteSet(deleteSetUpdate)).toBe(true);

    // Приёмник: снапшот без текста, DS-строка раньше (seq 1), структуры позже (seq 2).
    const empty = new Y.Doc();

    empty.getMap('meta').set('schemaVersion', 1);
    empty.getMap('meta').set('noteType', 'TEXT');
    const emptyState = Y.encodeStateAsUpdate(empty);
    empty.destroy();

    const database = await openDatabase();

    await writeSnapshot(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      state: emptyState,
      etag: null,
      lastUsedAt: 1,
      appliedSeq: 0,
    });

    for (const update of [deleteSetUpdate, structureUpdate]) {
      await appendUpdate(database.driver, {
        noteId: NOTE_ID,
        generation: GENERATION,
        update,
      });
    }

    const opened = await openNote(database);

    expect(opened.doc.getText('title').toString()).toBe('def');
    expect(opened.tailCount).toBe(2);
    // Структура — seq 2; DS-строка seq 1 границу не поднимает.
    expect(opened.appliedSeq).toBe(2);

    const reference = new Y.Doc();

    Y.applyUpdate(reference, emptyState);
    Y.applyUpdate(reference, structureUpdate);
    Y.applyUpdate(reference, deleteSetUpdate);

    expect(normalized(opened.doc)).toEqual(normalized(reference));

    opened.doc.destroy();
    reference.destroy();
    source.destroy();
  });

  it('does not apply a quarantined delete set row and does not count it', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      update: fixture.deletion,
      quarantined: true,
    });

    const opened = await openNote(database);

    expect(opened.tailCount).toBe(0);
    expect(opened.appliedSeq).toBe(0);
    expect(opened.doc.getText('title').toString()).toBe('');

    opened.doc.destroy();
  });
});

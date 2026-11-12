/**
 * Репозиторий снапшота (AC5, AC3; AD-35, AD-55).
 *
 * Проверяется реальный SQLite (`openTestDatabase`: WAL, миграции, тот же
 * драйвер, что в приложении), а не заглушка: интересует именно то, что строка
 * одно́й пары `(note_id, generation)` одна, `state` лежит BLOB'ом, а из снапшота
 * восстанавливается тот же документ.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { EMPTY_DOCUMENTS } from '@/shared/api/__tests__/contractFixtures';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { applyNoteContent } from '../../document';
import { decodeBase64 } from '../../codec/base64';
import {
  markSnapshotAppliedInTransaction,
  readSnapshot,
  readSnapshotMeta,
  touchSnapshot,
  writeSnapshot,
  writeSnapshotStateInTransaction,
} from '../snapshotRepository';

const TEXT_UPDATE = decodeBase64(EMPTY_DOCUMENTS[0]?.updateBase64 ?? '');

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Документ с заголовком, закодированный так, как его сохранил бы контентный слой. */
function stateWithTitle(title: string): Uint8Array {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, TEXT_UPDATE);
  doc.getText('title').insert(0, title);
  doc.getXmlFragment('body');

  return Y.encodeStateAsUpdate(doc);
}

describe('snapshotRepository: write and read (AC5)', () => {
  it('writes a snapshot with etag, applied_seq 0 and last_used_at', async () => {
    const database = await openDatabase();
    const state = stateWithTitle('Первый');

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state,
      etag: '"ncb1.Jg3G3Gipzvjg5uthCr0sC5xldltxZQu7XCH58dZ4oEc"',
      lastUsedAt: 1_762_300_000_000,
    });

    const meta = await readSnapshotMeta(database.driver, 'note-1', 3);

    expect(meta).toEqual({
      noteId: 'note-1',
      generation: 3,
      stateBytes: state.length,
      etag: '"ncb1.Jg3G3Gipzvjg5uthCr0sC5xldltxZQu7XCH58dZ4oEc"',
      lastUsedAt: 1_762_300_000_000,
    });

    const snapshot = await readSnapshot(database.driver, 'note-1', 3);

    expect(snapshot?.appliedSeq).toBe(0);
    expect(Array.from(snapshot?.state ?? new Uint8Array(0))).toEqual(Array.from(state));
    expect(snapshot?.state.length).toBeGreaterThan(0);
  });

  it('keeps state as a BLOB, not as base64 text (AC5)', async () => {
    const database = await openDatabase();
    const state = stateWithTitle('BLOB');

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state,
      etag: null,
      lastUsedAt: 1,
    });

    const rows = await database.driver.getAll<{ kind: string; bytes: number }>(
      'SELECT typeof(state) AS kind, length(state) AS bytes FROM yjs_snapshot WHERE note_id = ?',
      ['note-1'],
    );

    expect(rows[0]).toEqual({ kind: 'blob', bytes: state.length });
  });

  it('returns null for a snapshot that was never written (AC7 "missing")', async () => {
    const database = await openDatabase();

    expect(await readSnapshot(database.driver, 'note-1', 3)).toBeNull();
    expect(await readSnapshotMeta(database.driver, 'note-1', 3)).toBeNull();
  });
});

describe('snapshotRepository: upsert semantics (AC5, AD-35)', () => {
  it('updates the same (note_id, generation) row instead of adding a second one', async () => {
    const database = await openDatabase();

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: stateWithTitle('Первый'),
      etag: '"ncb1.first"',
      lastUsedAt: 10,
    });
    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: stateWithTitle('Второй'),
      etag: '"ncb1.second"',
      lastUsedAt: 20,
    });

    const rows = await database.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM yjs_snapshot',
    );
    const snapshot = await readSnapshot(database.driver, 'note-1', 3);

    expect(rows[0]?.total).toBe(1);
    expect(snapshot?.etag).toBe('"ncb1.second"');
    expect(snapshot?.lastUsedAt).toBe(20);
  });

  it('keeps one row per generation so an old generation survives (AD-35)', async () => {
    const database = await openDatabase();

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: stateWithTitle('Третье поколение'),
      etag: '"ncb1.gen3"',
      lastUsedAt: 10,
    });
    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 4,
      state: stateWithTitle('Четвёртое поколение'),
      etag: '"ncb1.gen4"',
      lastUsedAt: 20,
    });

    expect((await readSnapshotMeta(database.driver, 'note-1', 3))?.etag).toBe(
      '"ncb1.gen3"',
    );
    expect((await readSnapshotMeta(database.driver, 'note-1', 4))?.etag).toBe(
      '"ncb1.gen4"',
    );
  });

  it('touches only last_used_at on a 304 (AC3)', async () => {
    const database = await openDatabase();
    const state = stateWithTitle('Не меняется');

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state,
      etag: '"ncb1.stable"',
      lastUsedAt: 10,
    });

    await touchSnapshot(database.driver, 'note-1', 3, 99);

    const snapshot = await readSnapshot(database.driver, 'note-1', 3);

    expect(snapshot?.lastUsedAt).toBe(99);
    expect(snapshot?.etag).toBe('"ncb1.stable"');
    expect(Array.from(snapshot?.state ?? new Uint8Array(0))).toEqual(Array.from(state));
  });
});

describe('snapshotRepository: шаги компакции в чужой транзакции (E3-S5, AC4)', () => {
  it('writes only state and preserves etag, applied_seq and last_used_at', async () => {
    const database = await openDatabase();
    const before = stateWithTitle('До');
    const after = stateWithTitle('После слияния');

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: before,
      appliedSeq: 4,
      etag: '"ncb1.keep"',
      lastUsedAt: 10,
    });

    await database.driver.withExclusiveTransaction(async (tx) => {
      await writeSnapshotStateInTransaction(tx, {
        noteId: 'note-1',
        generation: 3,
        state: after,
        lastUsedAt: 99,
      });
    });

    const snapshot = await readSnapshot(database.driver, 'note-1', 3);

    expect(Array.from(snapshot?.state ?? new Uint8Array(0))).toEqual(Array.from(after));
    // `etag` — валидатор bootstrap-ответа, а не производная контента (AD-54).
    expect(snapshot?.etag).toBe('"ncb1.keep"');
    expect(snapshot?.appliedSeq).toBe(4);
    expect(snapshot?.lastUsedAt).toBe(10);
  });

  it('creates a row with applied_seq 0, no etag and the given last_used_at', async () => {
    const database = await openDatabase();
    const state = stateWithTitle('Собран локально');

    await database.driver.withExclusiveTransaction(async (tx) => {
      await writeSnapshotStateInTransaction(tx, {
        noteId: 'note-1',
        generation: 3,
        state,
        lastUsedAt: 42,
      });
    });

    const snapshot = await readSnapshot(database.driver, 'note-1', 3);

    expect(snapshot?.appliedSeq).toBe(0);
    expect(snapshot?.etag).toBeNull();
    expect(snapshot?.lastUsedAt).toBe(42);
    expect(Array.from(snapshot?.state ?? new Uint8Array(0))).toEqual(Array.from(state));
  });

  it('raises applied_seq and never lowers it', async () => {
    const database = await openDatabase();

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: stateWithTitle('Граница'),
      appliedSeq: 7,
      etag: null,
      lastUsedAt: 1,
    });

    await database.driver.withExclusiveTransaction(async (tx) => {
      await markSnapshotAppliedInTransaction(tx, {
        noteId: 'note-1',
        generation: 3,
        appliedSeq: 9,
        lastUsedAt: 5,
      });
      // Устаревший DV: граница покрытия не откатывается.
      await markSnapshotAppliedInTransaction(tx, {
        noteId: 'note-1',
        generation: 3,
        appliedSeq: 3,
        lastUsedAt: 6,
      });
    });

    const snapshot = await readSnapshot(database.driver, 'note-1', 3);

    expect(snapshot?.appliedSeq).toBe(9);
    expect(snapshot?.lastUsedAt).toBe(6);
  });
});

describe('snapshotRepository: read back into a Y.Doc (AC5)', () => {
  it('restores the same title and roots from the stored state', async () => {
    const database = await openDatabase();
    const state = stateWithTitle('  Восстановленный заголовок  ');

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state,
      etag: '"ncb1.restore"',
      lastUsedAt: 10,
    });

    const snapshot = await readSnapshot(database.driver, 'note-1', 3);
    const applied = applyNoteContent({
      update: snapshot?.state ?? new Uint8Array(0),
      noteType: 'TEXT',
      noteGeneration: 3,
      content: { noteGeneration: 3, schemaVersion: 1 },
    });

    expect(applied.ok).toBe(true);

    if (applied.ok) {
      expect(applied.title).toBe('Восстановленный заголовок');
      expect([...applied.doc.share.keys()].sort()).toEqual(['body', 'meta', 'title']);
    }
  });
});

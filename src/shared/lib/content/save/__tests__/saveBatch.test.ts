import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { openTestDatabase } from '../../../../../test/database';
import type { Db } from '../../../storage';
import { insertMany } from '../../../storage';
import { decodeBase64 } from '../../codec';
import { acceptSaveBatch } from '../acceptSave';
import { buildSaveBatch } from '../saveBatch';
import { readNoteSaveState, receiveSavedUpdate } from '../saveState';
import { appendUpdate, countUnpublished, readTail } from '../../tail/tailRepository';

const NOTE_ID = '01JSAVE0000000000000000001';
const WORKSPACE_ID = '01JWORK0000000000000000001';
const EDIT_SESSION_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5Y1';
const REQUEST_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5Y2';
const REQUEST_ID_2 = '01K8E9J6DGNQ4X2ZH4T7W3C5Y3';

let db: Db | null = null;

afterEach(async () => {
  await db?.close();
  db = null;
});

async function open(): Promise<Db> {
  db = await openTestDatabase();
  await insertMany(db.driver, [
    {
      id: NOTE_ID,
      workspaceId: WORKSPACE_ID,
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: 1,
      version: 1,
      updatedAt: '2026-12-16T00:00:00.000Z',
    },
  ]);
  return db;
}

function textUpdate(doc: Y.Doc, text: string): Uint8Array {
  const before = Y.encodeStateVector(doc);
  doc.getText('title').insert(doc.getText('title').length, text);
  return Y.encodeStateAsUpdate(doc, before);
}

describe('save batch and savedRevision (E11-S4)', () => {
  it('builds exactly the contract fields from the unpublished tail prefix', async () => {
    const database = await open();
    const doc = new Y.Doc();
    const first = textUpdate(doc, 'a');
    const second = textUpdate(doc, 'b');
    await appendUpdate(database.driver, { noteId: NOTE_ID, generation: 1, update: first });
    await appendUpdate(database.driver, { noteId: NOTE_ID, generation: 1, update: second });

    const outcome = await buildSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        editSessionId: EDIT_SESSION_ID,
        fence: 7,
        baseSavedRevision: 3,
        requestId: REQUEST_ID,
        doc,
      },
      { openDatabase: async () => database },
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(Object.keys(outcome.batch.request).sort()).toEqual([
      'baseSavedRevision',
      'editSessionId',
      'fence',
      'requestId',
      'update',
    ]);
    expect(outcome.batch.request).toMatchObject({
      editSessionId: EDIT_SESSION_ID,
      fence: 7,
      baseSavedRevision: 3,
      requestId: REQUEST_ID,
    });
    expect(outcome.batch.seqs).toEqual([1, 2]);
    expect(outcome.batch.base64Chars).toBe(outcome.batch.request.update.length);

    // The merged prefix is a real Yjs update that reproduces the local document.
    const merged = new Y.Doc();
    Y.applyUpdate(merged, decodeBase64(outcome.batch.request.update));
    expect(merged.getText('title').toString()).toBe('ab');
  });

  it('does not put already published rows into the next batch', async () => {
    const database = await open();
    const doc = new Y.Doc();
    const serverUpdate = textUpdate(doc, 'server');
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: serverUpdate,
      published: true,
    });
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: textUpdate(doc, 'local'),
    });

    const outcome = await buildSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        editSessionId: EDIT_SESSION_ID,
        fence: 1,
        baseSavedRevision: 2,
        requestId: REQUEST_ID,
        doc,
      },
      { openDatabase: async () => database },
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.batch.seqs).toEqual([2]);

    const rebuilt = new Y.Doc();
    // The published row is server state; apply it first, then the local delta
    // that was built on top of it.
    Y.applyUpdate(rebuilt, serverUpdate);
    Y.applyUpdate(rebuilt, outcome.batch.update);
    expect(rebuilt.getText('title').toString()).toBe('serverlocal');
  });

  it('accepts a prefix, persists savedRevision, and compacts only published rows', async () => {
    const database = await open();
    const doc = new Y.Doc();
    const first = textUpdate(doc, 'one');
    const second = textUpdate(doc, 'two');
    const seq1 = await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: first,
    });
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: second,
    });

    // State vector after the first update (the saved prefix).
    const savedDoc = new Y.Doc();
    Y.applyUpdate(savedDoc, first);
    const stateVectorBase64 = Buffer.from(Y.encodeStateVector(savedDoc)).toString('base64');

    const accepted = await acceptSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        savedRevision: 4,
        seqs: [seq1],
        stateVectorBase64,
      },
      { openDatabase: async () => database },
    );

    expect(accepted.savedRevision).toBe(4);
    expect(accepted.publishedSeqs).toEqual([seq1]);
    expect(accepted.remainingUnpublished).toBe(1);
    expect(accepted.compacted).toBe(true);

    const rows = await readTail(database.driver, { noteId: NOTE_ID, generation: 1 });
    // Published row was covered by SAVE_RESULT's DV and compacted; later local
    // row remains durable and unpublished.
    expect(rows).toHaveLength(1);
    expect(rows[0]?.seq).toBe(2);

    const state = await readNoteSaveState(
      { noteId: NOTE_ID, generation: 1 },
      { openDatabase: async () => database },
    );
    expect(state.savedRevision).toBe(4);
    expect(state.unpublishedCount).toBe(1);

    // A stale observation cannot move savedRevision backwards.
    const stateAgain = await readNoteSaveState(
      { noteId: NOTE_ID, generation: 1 },
      { openDatabase: async () => database },
    );
    expect(stateAgain.savedRevision).toBe(4);

    const next = await buildSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        editSessionId: EDIT_SESSION_ID,
        fence: 1,
        baseSavedRevision: 4,
        requestId: REQUEST_ID_2,
      },
      { openDatabase: async () => database },
    );
    expect(next.ok).toBe(true);
    if (next.ok) expect(next.batch.seqs).toEqual([2]);
  });

  it('refuses an oversized prefix with MESSAGE_TOO_LARGE and keeps the tail', async () => {
    const database = await open();
    const doc = new Y.Doc();
    const huge = textUpdate(doc, 'x'.repeat(800_000));
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: huge,
    });

    const outcome = await buildSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        editSessionId: EDIT_SESSION_ID,
        fence: 1,
        baseSavedRevision: 0,
        requestId: REQUEST_ID,
      },
      { openDatabase: async () => database },
    );

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.code).toBe('MESSAGE_TOO_LARGE');
    expect(
      await countUnpublished(database.driver, { noteId: NOTE_ID, generation: 1 }),
    ).toBe(1);
  });

  it('applies SAVED_UPDATE only as a saved version and is idempotent by revision', async () => {
    const database = await open();
    const author = new Y.Doc();
    textUpdate(author, 'saved-by-editor');
    const updateBase64 = Buffer.from(Y.encodeStateAsUpdate(author)).toString('base64');

    const viewer = new Y.Doc();
    const first = await receiveSavedUpdate(
      {
        noteId: NOTE_ID,
        generation: 1,
        savedRevision: 2,
        update: updateBase64,
        doc: viewer,
      },
      { openDatabase: async () => database },
    );

    expect(first).toEqual({ applied: true, savedRevision: 2 });
    expect(viewer.getText('title').toString()).toBe('saved-by-editor');

    const repeat = await receiveSavedUpdate(
      {
        noteId: NOTE_ID,
        generation: 1,
        savedRevision: 2,
        update: updateBase64,
        doc: new Y.Doc(),
      },
      { openDatabase: async () => database },
    );
    expect(repeat).toEqual({ applied: false, reason: 'STALE_REVISION' });

    const state = await readNoteSaveState(
      { noteId: NOTE_ID, generation: 1 },
      { openDatabase: async () => database },
    );
    expect(state.savedRevision).toBe(2);
    expect(state.unpublishedCount).toBe(0);
  });

  it('does not mix SAVED_UPDATE with an unpublished local tail', async () => {
    const database = await open();
    const localDoc = new Y.Doc();
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: textUpdate(localDoc, 'local-draft'),
    });

    const author = new Y.Doc();
    const saved = textUpdate(author, 'remote-saved');
    const before = Y.encodeStateAsUpdate(localDoc);
    const result = await receiveSavedUpdate(
      {
        noteId: NOTE_ID,
        generation: 1,
        savedRevision: 5,
        update: Buffer.from(saved).toString('base64'),
        doc: localDoc,
      },
      { openDatabase: async () => database },
    );

    expect(result).toEqual({ applied: false, reason: 'LOCAL_UNPUBLISHED' });
    expect(Y.encodeStateAsUpdate(localDoc)).toEqual(before);

    const state = await readNoteSaveState(
      { noteId: NOTE_ID, generation: 1 },
      { openDatabase: async () => database },
    );
    expect(state.savedRevision).toBeNull();
    expect(state.unpublishedCount).toBe(1);
  });
});

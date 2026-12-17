import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { openTestDatabase } from '../../../../../test/database';
import type { Db } from '../../../storage';
import { insertMany } from '../../../storage';
import { decodeBase64 } from '../../codec';
import { acceptSaveBatch } from '../../save/acceptSave';
import { buildSaveBatch } from '../../save/saveBatch';
import { readNoteSaveState } from '../../save/saveState';
import { writeSnapshot } from '../../snapshot/snapshotRepository';
import {
  appendUpdate,
  countUnpublished,
  listDraftUpdates,
  listLocalUnpublished,
  listUnpublished,
} from '../../tail/tailRepository';
import {
  countDraftUpdates,
  enterOfflineDraft,
  readLocalUnpublishedUpdate,
  readNoteDraft,
} from '../draftRepository';

const NOTE_ID = '01JDRAFT000000000000000001';
const WORKSPACE_ID = '01JWORK0000000000000000001';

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

function documentWith(title: string): Y.Doc {
  const doc = new Y.Doc();
  doc.getText('title').insert(0, title);
  return doc;
}

function insertTitle(doc: Y.Doc, text: string): Uint8Array {
  const before = Y.encodeStateVector(doc);
  doc.getText('title').insert(doc.getText('title').length, text);
  return Y.encodeStateAsUpdate(doc, before);
}

async function seedBase(database: Db): Promise<Y.Doc> {
  const doc = documentWith('server');
  await writeSnapshot(database.driver, {
    noteId: NOTE_ID,
    generation: 1,
    state: Y.encodeStateAsUpdate(doc),
    appliedSeq: 0,
    etag: null,
    lastUsedAt: 1,
  });
  return doc;
}

describe('offline draft repository (E11-S7)', () => {
  it('enters an explicit draft, claims the regular tail, and hides it from normal saves', async () => {
    const database = await open();
    const base = await seedBase(database);
    const local = insertTitle(base, ' local');
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: local,
    });

    const outcome = await enterOfflineDraft(
      {
        noteId: NOTE_ID,
        generation: 1,
        workspaceId: WORKSPACE_ID,
        noteType: 'TEXT',
        baseSavedRevision: 4,
        now: 100,
      },
      { openDatabase: async () => database },
    );

    expect(outcome.record).toMatchObject({
      noteId: NOTE_ID,
      generation: 1,
      baseSavedRevision: 4,
      workspaceId: WORKSPACE_ID,
      noteType: 'TEXT',
      copyNoteId: null,
    });

    // Обычный неопубликованный хвост стал строками черновика.
    expect(await listUnpublished(database.driver, { noteId: NOTE_ID, generation: 1 })).toEqual([]);
    expect(await countUnpublished(database.driver, { noteId: NOTE_ID, generation: 1 })).toBe(0);
    expect(await listDraftUpdates(database.driver, { noteId: NOTE_ID, generation: 1 })).toHaveLength(1);
    expect(await countDraftUpdates(database.driver, { noteId: NOTE_ID, generation: 1 })).toBe(1);

    const state = await readNoteSaveState(
      { noteId: NOTE_ID, generation: 1 },
      { openDatabase: async () => database },
    );
    expect(state).toEqual({ savedRevision: null, unpublishedCount: 0 });

    // Обычный save-пакет не видит черновик.
    const regular = await buildSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        editSessionId: 'EDIT',
        fence: 1,
        baseSavedRevision: 4,
        requestId: 'REQ',
      },
      { openDatabase: async () => database },
    );
    expect(regular).toEqual({ ok: false, code: 'NO_UNPUBLISHED_TAIL' });

    // Пакет черновика содержит весь локальный хвост одним куском.
    const draftBatch = await buildSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        editSessionId: 'EDIT',
        fence: 1,
        baseSavedRevision: 4,
        requestId: 'REQ',
        draft: true,
      },
      { openDatabase: async () => database },
    );
    expect(draftBatch.ok).toBe(true);
    if (!draftBatch.ok) return;
    expect(draftBatch.batch.seqs).toEqual([1]);

    // Локальная версия читается для применения к документу, но не меняет базу.
    const localUpdate = await readLocalUnpublishedUpdate(
      { noteId: NOTE_ID, generation: 1 },
      { openDatabase: async () => database },
    );
    expect(localUpdate?.seqs).toEqual([1]);
    const applied = new Y.Doc();
    Y.applyUpdate(applied, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(applied, localUpdate?.update ?? new Uint8Array());
    expect(applied.getText('title').toString()).toBe('server local');
    expect(await listLocalUnpublished(database.driver, { noteId: NOTE_ID, generation: 1 })).toHaveLength(1);
  });

  it('clears the draft mark only after a SAVED draft package and keeps later edits as regular tail', async () => {
    const database = await open();
    const base = await seedBase(database);
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: insertTitle(base, ' draft'),
    });
    await enterOfflineDraft(
      {
        noteId: NOTE_ID,
        generation: 1,
        workspaceId: WORKSPACE_ID,
        noteType: 'TEXT',
        baseSavedRevision: 1,
      },
      { openDatabase: async () => database },
    );

    const batch = await buildSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        editSessionId: 'EDIT',
        fence: 1,
        baseSavedRevision: 1,
        requestId: 'REQ',
        draft: true,
      },
      { openDatabase: async () => database },
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;

    // Правка пришла после фиксации пакета: остаётся локальной, но перестаёт
    // быть черновиком (обычный хвост следующей редакции).
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: insertTitle(base, ' later'),
      draft: true,
    });

    const accepted = await acceptSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        savedRevision: 2,
        seqs: batch.batch.seqs,
        draft: true,
      },
      { openDatabase: async () => database },
    );

    expect(accepted.remainingUnpublished).toBe(1);
    expect(await readNoteDraft(database.driver, { noteId: NOTE_ID, generation: 1 })).toBeNull();
    expect(await countDraftUpdates(database.driver, { noteId: NOTE_ID, generation: 1 })).toBe(0);
    expect(await listDraftUpdates(database.driver, { noteId: NOTE_ID, generation: 1 })).toEqual([]);
    expect(
      (await listUnpublished(database.driver, { noteId: NOTE_ID, generation: 1 })).map(
        ({ seq }) => seq,
      ),
    ).toEqual([2]);
  });

  it('decodes the merged draft update as the local version', async () => {
    const database = await open();
    const base = await seedBase(database);
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      update: insertTitle(base, ' one'),
    });
    await enterOfflineDraft(
      {
        noteId: NOTE_ID,
        generation: 1,
        workspaceId: WORKSPACE_ID,
        noteType: 'TEXT',
        baseSavedRevision: 1,
      },
      { openDatabase: async () => database },
    );

    const local = await readLocalUnpublishedUpdate(
      { noteId: NOTE_ID, generation: 1 },
      { openDatabase: async () => database },
    );
    expect(local).not.toBeNull();
    if (local === null) return;

    // Содержимое совпадает с локальным документом (одинаковые байты не
    // требуются: Yjs-состояние сходится по applyUpdate).
    const merged = new Y.Doc();
    Y.applyUpdate(merged, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(merged, local.update);
    expect(merged.getText('title').toString()).toBe('server one');

    // Пакет черновика декодируется в тот же локальный текст.
    const batch = await buildSaveBatch(
      {
        noteId: NOTE_ID,
        generation: 1,
        editSessionId: 'EDIT',
        fence: 1,
        baseSavedRevision: 1,
        requestId: 'REQ',
        draft: true,
      },
      { openDatabase: async () => database },
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    const fromBatch = new Y.Doc();
    Y.applyUpdate(fromBatch, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(fromBatch, decodeBase64(batch.batch.request.update));
    expect(fromBatch.getText('title').toString()).toBe('server one');
  });
});

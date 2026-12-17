import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { openTestDatabase } from '../../../../test/database';
import { openNoteDocument } from '../../content/document/open';
import { enterOfflineDraft, readNoteDraft } from '../../content/draft/draftRepository';
import { readNoteSaveState } from '../../content/save/saveState';
import { writeSnapshot } from '../../content/snapshot/snapshotRepository';
import { appendUpdate, readTail } from '../../content/tail/tailRepository';
import type { Db } from '../../storage';
import { insertMany } from '../../storage';
import { createDraftCopy } from '../draftCopy';
import { listByEntity, OUTBOX_STATE, readCommand } from '../outbox';

const NOTE_ID = '01JDCOPY000000000000000001';
const WORKSPACE_ID = '01JWORK0000000000000000001';

let db: Db | null = null;

afterEach(async () => {
  await db?.close();
  db = null;
});

function titleUpdate(doc: Y.Doc, text: string): Uint8Array {
  const before = Y.encodeStateVector(doc);
  doc.getText('title').insert(doc.getText('title').length, text);
  return Y.encodeStateAsUpdate(doc, before);
}

async function seedDraft(): Promise<{ database: Db; localTitle: string }> {
  db = await openTestDatabase();
  const database = db;
  await insertMany(database.driver, [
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
  const doc = new Y.Doc();
  doc.getText('title').insert(0, 'server');
  await writeSnapshot(database.driver, {
    noteId: NOTE_ID,
    generation: 1,
    state: Y.encodeStateAsUpdate(doc),
    appliedSeq: 0,
    etag: null,
    lastUsedAt: 1,
  });
  await appendUpdate(database.driver, {
    noteId: NOTE_ID,
    generation: 1,
    update: titleUpdate(doc, ' local'),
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
  return { database, localTitle: 'server local' };
}

describe('draft conflict copy (E11-S7, AC3)', () => {
  it('creates an ordinary new note copy with the local version and detaches the original draft', async () => {
    const { database, localTitle } = await seedDraft();

    const result = await createDraftCopy(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      now: () => 500,
      createId: (() => {
        let counter = 0;
        return () => `ID${String(counter++).padStart(24, '0')}`;
      })(),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const copyId = result.copyNoteId;
    expect(copyId).toMatch(/^ID[0-9]{24}$/);

    // Копия — обычная новая заметка: первичный снапшот + CREATE_NOTE.
    const opened = await openNoteDocument(
      { noteId: copyId, generation: 1, noteType: 'TEXT' },
      { openDatabase: async () => database },
    );
    expect(opened.doc.getText('title').toString()).toBe(localTitle);
    opened.doc.destroy();

    const commands = await listByEntity(database.driver, copyId);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      type: 'CREATE_NOTE',
      state: OUTBOX_STATE.pending,
    });
    const payload = JSON.parse(commands[0]?.payloadJson ?? '{}') as {
      readonly workspaceId?: string;
      readonly note?: { readonly id?: string; readonly type?: string };
    };
    expect(payload.workspaceId).toBe(WORKSPACE_ID);
    expect(payload.note).toEqual({ id: copyId, type: 'TEXT', contentSchemaVersion: 1 });

    // Оригинал: локальный хвост и метка черновика отвязаны, ревизия не двинута.
    expect(await readNoteDraft(database.driver, { noteId: NOTE_ID, generation: 1 })).toBeNull();
    expect(await readTail(database.driver, { noteId: NOTE_ID, generation: 1 })).toEqual([]);
    expect(
      await readNoteSaveState(
        { noteId: NOTE_ID, generation: 1 },
        { openDatabase: async () => database },
      ),
    ).toEqual({ savedRevision: null, unpublishedCount: 0 });

    // Идемпотентность: повтор не создаёт вторую копию.
    const again = await createDraftCopy(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      now: () => 501,
      createId: () => 'ID999999999999999999999999',
    });
    expect(again).toEqual({ ok: false, reason: 'NO_DRAFT' });
  });

  it('keeps the draft and creates nothing when the atomic copy fails', async () => {
    const { database } = await seedDraft();

    // Испорченный снапшот: чтение локального документа падает до записи копии.
    await database.driver.run(
      "UPDATE yjs_snapshot SET state = ? WHERE note_id = ?",
      [new Uint8Array([0xff, 0xff, 0xff, 0xff]), NOTE_ID],
    );

    const result = await createDraftCopy(database.driver, {
      noteId: NOTE_ID,
      generation: 1,
      now: () => 500,
      createId: () => 'ID000000000000000000000001',
    });

    expect(result).toEqual({ ok: false, reason: 'COPY_FAILED' });

    // Черновик на месте: ни строки не потеряно, копии нет.
    expect(await readNoteDraft(database.driver, { noteId: NOTE_ID, generation: 1 })).not.toBeNull();
    expect(
      (await readTail(database.driver, { noteId: NOTE_ID, generation: 1 })).length,
    ).toBeGreaterThan(0);
    expect(await readCommand(database.driver, 'ID000000000000000000000001')).toBeNull();
  });
});

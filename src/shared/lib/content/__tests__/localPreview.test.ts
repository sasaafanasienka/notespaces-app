/**
 * Локальное превью снапшота: то же правило, что `304` / `readDocumentPreview`.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { insertMany, type Db, type SqlValue } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { readLocalNotePreview, readLocalNotePreviews } from '../snapshot/localPreview';
import { writeSnapshot } from '../snapshot/snapshotRepository';

const NOTE_A = '01JLOCALPREVIEW0000000000A';
const NOTE_B = '01JLOCALPREVIEW0000000000B';
const GENERATION = 1;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

function documentWithBody(text: string): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 1;
  const meta = doc.getMap<unknown>('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'TEXT');
  doc.getText('title').insert(0, 'Title');
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);

  return Y.encodeStateAsUpdate(doc);
}

async function setup(): Promise<Db> {
  db = await openTestDatabase();
  await insertMany(db.driver, [
    {
      id: NOTE_A,
      workspaceId: 'ws-local-preview',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: GENERATION,
      version: 1,
      updatedAt: '2026-11-19T00:00:00.000Z',
    },
    {
      id: NOTE_B,
      workspaceId: 'ws-local-preview',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: GENERATION,
      version: 1,
      updatedAt: '2026-11-19T00:00:01.000Z',
    },
  ]);

  return db;
}

describe('readLocalNotePreview', () => {
  it('читает превью из локального снапшота без сети', async () => {
    const database = await setup();
    await writeSnapshot(database.driver, {
      noteId: NOTE_A,
      generation: GENERATION,
      state: documentWithBody('Hello from snapshot body'),
      etag: '"ncb1.local"',
      lastUsedAt: 1,
    });

    await expect(
      readLocalNotePreview(database.driver, {
        noteId: NOTE_A,
        noteGeneration: GENERATION,
      }),
    ).resolves.toBe('Hello from snapshot body');
  });

  it('без снапшота и при битых байтах возвращает пустую строку', async () => {
    const database = await setup();

    await expect(
      readLocalNotePreview(database.driver, {
        noteId: NOTE_A,
        noteGeneration: GENERATION,
      }),
    ).resolves.toBe('');

    await writeSnapshot(database.driver, {
      noteId: NOTE_A,
      generation: GENERATION,
      state: new Uint8Array([1, 2, 3, 4, 5]),
      etag: null,
      lastUsedAt: 1,
    });

    await expect(
      readLocalNotePreview(database.driver, {
        noteId: NOTE_A,
        noteGeneration: GENERATION,
      }),
    ).resolves.toBe('');
  });
});

describe('readLocalNotePreviews', () => {
  it('кладёт в карту и найденные, и пустые preview', async () => {
    const database = await setup();
    await writeSnapshot(database.driver, {
      noteId: NOTE_A,
      generation: GENERATION,
      state: documentWithBody('Only A has body'),
      etag: '"ncb1.a"',
      lastUsedAt: 1,
    });

    const map = await readLocalNotePreviews(database.driver, [
      { noteId: NOTE_A, noteGeneration: GENERATION },
      { noteId: NOTE_B, noteGeneration: GENERATION },
    ]);

    expect(map.get(NOTE_A)).toBe('Only A has body');
    expect(map.get(NOTE_B)).toBe('');
    expect(map.size).toBe(2);
  });

  it('ошибка одного id кладёт "" и сохраняет остальной seed', async () => {
    const database = await setup();
    await writeSnapshot(database.driver, {
      noteId: NOTE_B,
      generation: GENERATION,
      state: documentWithBody('B survived'),
      etag: '"ncb1.b"',
      lastUsedAt: 1,
    });

    const driver = {
      getAll: async <T>(sql: string, params?: readonly SqlValue[]) => {
        if (params?.[0] === NOTE_A) {
          throw new Error('boom on A');
        }

        return database.driver.getAll<T>(sql, params);
      },
    };

    const map = await readLocalNotePreviews(driver as typeof database.driver, [
      { noteId: NOTE_A, noteGeneration: GENERATION },
      { noteId: NOTE_B, noteGeneration: GENERATION },
    ]);

    expect(map.get(NOTE_A)).toBe('');
    expect(map.get(NOTE_B)).toBe('B survived');
    expect(map.size).toBe(2);
  });
});

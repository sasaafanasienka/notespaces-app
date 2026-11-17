/**
 * Единственная дверь записи пунктов (E9-S1, AC5, AC7; AD-5, AD-25, AD-34, AD-35,
 * AD-38, AD-43).
 *
 * Настоящая SQLite (`openTestDatabase`) и настоящий `Y.Doc`, без сети и без
 * рендерера. Доказывается порядок и исходы:
 * - схема → поколение → предел → `applyUpdate` → `commitLocalUpdate`;
 * - одна правка — одна строка `yjs_updates`; `send === false` оставляет `acked = 0`;
 * - предел, fence, чужая generation, неизвестная схема и дубликат `id` не
 *   оставляют ни строки, ни кадра, а документ остаётся байт-в-байт прежним;
 * - мутация без изменений не пишет строку вовсе.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { PROTOCOL_LIMITS } from '@/protocol/limits';
import { TITLE_DEBOUNCE_MS } from '@/shared/config';
import {
  CHECKLIST_ERROR_CODES,
  ContentError,
  commitChecklistMutation,
  fenceNotes,
  insertItem,
  moveItem,
  readChecklistItems,
  removeItemById,
  resetFenceForTests,
  setItemChecked,
  setItemText,
  setTitleWriter,
  type CommitChecklistMutationResult,
  type TitleWriter,
} from '@/shared/lib/content';
import { createTitleWriter, writeNoteTitle } from '../../title/titleWriter';
import { openTestDatabase } from '@/test/database';
import type { Db } from '@/shared/lib/storage';

const NOTE_ID = 'note-e9-s1';
const WORKSPACE_ID = 'workspace-e9-s1';
const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';
const GENERATION = 3;

interface TailRow {
  readonly seq: number;
  readonly generation: number;
  readonly acked: number;
  readonly quarantined: number;
  readonly bytes: number;
}

/** Документ `CHECKLIST` схемы v1 с пустым `items`. */
function checklistDocument(): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'CHECKLIST');
  doc.getText('title');
  doc.getArray('items');

  return doc;
}

/** Документ с готовыми пунктами, записанными писателем стори. */
function documentWithItems(ids: readonly string[]): Y.Doc {
  const doc = checklistDocument();

  doc.transact(() => {
    for (const id of ids) {
      insertItem(doc.getArray<unknown>('items'), { id, text: `text ${id}` });
    }
  });

  return doc;
}

/** Байты документа: доказательство, что отказ ничего не изменил. */
function documentBytes(doc: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(doc);
}

/** Документ с заданными текстами пунктов (для заголовка нужен именно текст). */
function documentWithTexts(texts: readonly string[]): Y.Doc {
  const doc = checklistDocument();
  const items = doc.getArray<unknown>('items');
  const ids = [ITEM_A, ITEM_B, ITEM_C];

  doc.transact(() => {
    texts.forEach((text, index) => {
      insertItem(items, { id: ids[index], text });
    });
  });

  return doc;
}

/** Заглушка писателя: планирование без таймера и без записи. */
function inertTitleWriter(): TitleWriter {
  return {
    schedule: () => undefined,
    flush: async () => undefined,
    dispose: () => undefined,
  };
}

/*
 * С E9-S4 дверь передаёт документ в `commitLocalUpdate`, а тот планирует
 * пересчёт заголовка у общего писателя. Живой таймер 300 мс после закрытия
 * тестовой базы пытался бы писать в уже закрытую строку, поэтому по умолчанию
 * писатель — заглушка: тесты заголовка подменяют его своим.
 */
beforeEach(() => {
  setTitleWriter(inertTitleWriter());
});

afterEach(() => {
  setTitleWriter(null);
});

describe('commitChecklistMutation: durable-before-send (AC5)', () => {
  let db: Db | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    await db?.close();
    db = undefined;
  });

  async function openDatabase(): Promise<Db> {
    db = await openTestDatabase();
    await db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        NOTE_ID,
        WORKSPACE_ID,
        null,
        'CHECKLIST',
        'READY',
        GENERATION,
        1,
        JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        '2026-11-16T00:00:00.000Z',
      ],
    );

    return db;
  }

  function options(database: Db) {
    return { openDatabase: async () => ({ driver: database.driver }) };
  }

  async function tailRows(database: Db): Promise<readonly TailRow[]> {
    return database.driver.getAll<TailRow>(
      `SELECT seq, generation, acked, quarantined, length("update") AS bytes
       FROM yjs_updates ORDER BY seq ASC`,
    );
  }

  it('writes one tail row per action and sends exactly that update', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A]);
    const sent: Uint8Array[] = [];

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            insertItem(items, { id: ITEM_B, text: 'second' });
          },
          send: (update) => {
            sent.push(update);

            return true;
          },
        },
        options(database),
      );

      expect(result).toMatchObject({
        ok: true,
        sent: true,
        itemCount: 2,
        itemIds: [ITEM_A, ITEM_B],
      });

      if (!result.ok) throw new Error('expected an applied mutation');

      expect(result.seq).toBe(1);
      expect(result.bytes).toBeGreaterThan(0);
      expect(readChecklistItems(doc).map((item) => item.id)).toEqual([ITEM_A, ITEM_B]);

      const rows = await tailRows(database);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ seq: 1, generation: GENERATION, acked: 0 });
      expect(sent).toHaveLength(1);
      // Кадр несёт ровно те байты, что легли в строку.
      expect(sent[0]?.length).toBe(rows[0]?.bytes);
    } finally {
      doc.destroy();
    }
  });

  it('keeps the row acked = 0 when the socket is not there', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A]);

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            insertItem(items, { id: ITEM_B, text: 'second' });
          },
          send: () => false,
        },
        options(database),
      );

      expect(result).toMatchObject({ ok: true, sent: false, itemCount: 2 });

      const rows = await tailRows(database);

      expect(rows).toHaveLength(1);
      expect(rows[0]?.acked).toBe(0);
      expect(rows[0]?.quarantined).toBe(0);
    } finally {
      doc.destroy();
    }
  });

  it('keeps one transaction and one row for a compound action', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A, ITEM_B]);

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            const first = items.get(0) as Y.Map<unknown>;

            setItemText(first, 'renamed');
            setItemChecked(first, true);
            insertItem(items, { id: ITEM_C, text: 'third' });
          },
          send: () => true,
        },
        options(database),
      );

      expect(result).toMatchObject({ ok: true, itemCount: 3 });
      expect(await tailRows(database)).toHaveLength(1);
      expect(readChecklistItems(doc)).toEqual([
        { id: ITEM_A, text: 'renamed' },
        { id: ITEM_B, text: `text ${ITEM_B}` },
        { id: ITEM_C, text: 'third' },
      ]);
    } finally {
      doc.destroy();
    }
  });

  it('creates the items root on a document that had none and writes one row', async () => {
    const database = await openDatabase();
    // Документ без корня `items`: пустой `Y.Array` не кодируется в state, поэтому
    // после раунд-трипа корень материализует контентный слой, а не сервер.
    const doc = new Y.Doc();

    doc.getMap('meta').set('schemaVersion', 1);
    doc.getMap('meta').set('noteType', 'CHECKLIST');
    doc.getText('title');

    try {
      expect(doc.share.has('items')).toBe(false);

      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            insertItem(items, { id: ITEM_A, text: 'first' });
          },
          send: () => true,
        },
        options(database),
      );

      expect(result).toMatchObject({ ok: true, itemCount: 1, itemIds: [ITEM_A] });
      expect(doc.share.has('items')).toBe(true);
      expect(readChecklistItems(doc)).toEqual([{ id: ITEM_A, text: 'first' }]);
      expect(await tailRows(database)).toHaveLength(1);
    } finally {
      doc.destroy();
    }
  });

  it('does not write a row when the mutation changes nothing', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A]);

    try {
      const before = documentBytes(doc);
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            setItemText(items.get(0) as Y.Map<unknown>, `text ${ITEM_A}`);
          },
          send: () => true,
        },
        options(database),
      );

      expect(result).toMatchObject({ ok: true, seq: null, sent: false, bytes: 0 });
      expect(await tailRows(database)).toHaveLength(0);
      expect(documentBytes(doc)).toEqual(before);
    } finally {
      doc.destroy();
    }
  });
});

describe('commitChecklistMutation: отказы без следа (AC5)', () => {
  let db: Db | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    await db?.close();
    db = undefined;
  });

  interface SeedOptions {
    readonly noteGeneration?: number;
    readonly omitNote?: boolean;
  }

  async function openDatabase(seed: SeedOptions = {}): Promise<Db> {
    db = await openTestDatabase();

    if (seed.omitNote !== true) {
      await db.driver.run(
        `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          NOTE_ID,
          WORKSPACE_ID,
          null,
          'CHECKLIST',
          'READY',
          seed.noteGeneration ?? GENERATION,
          1,
          JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
          '2026-11-16T00:00:00.000Z',
        ],
      );
    }

    return db;
  }

  function options(database: Db) {
    return { openDatabase: async () => ({ driver: database.driver }) };
  }

  async function tailRows(database: Db): Promise<readonly TailRow[]> {
    return database.driver.getAll<TailRow>(
      `SELECT seq, generation, acked, quarantined, length("update") AS bytes
       FROM yjs_updates ORDER BY seq ASC`,
    );
  }

  /** Мутация, которая обязана быть отвергнута guard'ом, а не записана. */
  const insertItemMutation = (items: Y.Array<unknown>): void => {
    insertItem(items, { id: ITEM_B, text: 'second' });
  };

  it('refuses a document over the document limit without writing or sending', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A]);
    const sent: Uint8Array[] = [];
    const before = documentBytes(doc);

    try {
      const result: CommitChecklistMutationResult = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            insertItem(items, {
              id: ITEM_B,
              text: 'x'.repeat(PROTOCOL_LIMITS.maxEncodedDocumentBytes),
            });
          },
          send: (update) => {
            sent.push(update);

            return true;
          },
        },
        options(database),
      );

      expect(result).toMatchObject({ ok: false, code: 'DOCUMENT_TOO_LARGE' });

      if (result.ok) throw new Error('expected a limit refusal');

      // Один предел и одно измерение: число — из `readLocalDocumentLimit`.
      expect(result.limitBytes).toBe(PROTOCOL_LIMITS.maxEncodedDocumentBytes);
      expect(result.documentBytes).toBeGreaterThan(PROTOCOL_LIMITS.maxEncodedDocumentBytes);
      expect(documentBytes(doc)).toEqual(before);
      expect(readChecklistItems(doc)).toHaveLength(1);
      expect(sent).toHaveLength(0);
      expect(await tailRows(database)).toHaveLength(0);
    } finally {
      doc.destroy();
    }
  });

  it('throws ACCESS_REVOKED before encoding a frame or writing a row when fenced', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A]);
    const sent: Uint8Array[] = [];
    const before = documentBytes(doc);

    fenceNotes([NOTE_ID]);

    try {
      await expect(
        commitChecklistMutation(
          {
            noteId: NOTE_ID,
            generation: GENERATION,
            doc,
            mutation: insertItemMutation,
            send: (update) => {
              sent.push(update);

              return true;
            },
          },
          options(database),
        ),
      ).rejects.toMatchObject({ code: 'ACCESS_REVOKED' });

      await expect(
        commitChecklistMutation(
          {
            noteId: NOTE_ID,
            generation: GENERATION,
            doc,
            mutation: insertItemMutation,
            send: () => true,
          },
          options(database),
        ),
      ).rejects.toBeInstanceOf(ContentError);

      expect(documentBytes(doc)).toEqual(before);
      expect(sent).toHaveLength(0);
      expect(await tailRows(database)).toHaveLength(0);
    } finally {
      doc.destroy();
    }
  });

  it('refuses a foreign generation and a missing projection row', async () => {
    const foreign = await openDatabase({ noteGeneration: GENERATION + 1 });
    const doc = documentWithItems([ITEM_A]);
    const before = documentBytes(doc);

    try {
      const stale = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: insertItemMutation,
          send: () => true,
        },
        options(foreign),
      );

      expect(stale).toMatchObject({ ok: false, code: 'GENERATION_MISMATCH' });
      expect(documentBytes(doc)).toEqual(before);
      expect(await tailRows(foreign)).toHaveLength(0);

      await foreign.close();
      db = undefined;

      const empty = await openDatabase({ omitNote: true });
      const missing = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: insertItemMutation,
          send: () => true,
        },
        options(empty),
      );

      expect(missing).toMatchObject({ ok: false, code: 'GENERATION_MISMATCH' });
      expect(documentBytes(doc)).toEqual(before);
      expect(await tailRows(empty)).toHaveLength(0);
    } finally {
      doc.destroy();
    }
  });

  it('refuses an unknown schema version, a wrong shape and a non-checklist note', async () => {
    const database = await openDatabase();

    const newer = checklistDocument();
    newer.getMap('meta').set('schemaVersion', 2);

    const unknown = await commitChecklistMutation(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        doc: newer,
        mutation: insertItemMutation,
        send: () => true,
      },
      options(database),
    );

    expect(unknown).toMatchObject({ ok: false, code: 'SCHEMA_UNSUPPORTED' });
    newer.destroy();

    const broken = checklistDocument();
    broken.getText('body');

    const wrongShape = await commitChecklistMutation(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        doc: broken,
        mutation: insertItemMutation,
        send: () => true,
      },
      options(database),
    );

    expect(wrongShape).toMatchObject({ ok: false, code: 'DOCUMENT_SCHEMA_INVALID' });
    broken.destroy();

    const textNote = new Y.Doc();
    textNote.getMap('meta').set('schemaVersion', 1);
    textNote.getMap('meta').set('noteType', 'TEXT');
    textNote.getText('title');
    textNote.getXmlFragment('body');

    const wrongType = await commitChecklistMutation(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        doc: textNote,
        mutation: insertItemMutation,
        send: () => true,
      },
      options(database),
    );

    expect(wrongType).toMatchObject({ ok: false, code: 'NOTE_TYPE_UNSUPPORTED' });
    textNote.destroy();

    expect(await tailRows(database)).toHaveLength(0);
  });

  it('refuses a duplicate id, a document with a string text and never writes a row', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A]);
    const before = documentBytes(doc);

    try {
      const duplicate = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            insertItem(items, { id: ITEM_A, text: 'again' });
          },
          send: () => true,
        },
        options(database),
      );

      expect(duplicate).toMatchObject({
        ok: false,
        code: CHECKLIST_ERROR_CODES.duplicateItemId,
      });
      expect(documentBytes(doc)).toEqual(before);
      expect(await tailRows(database)).toHaveLength(0);

      const legacy = checklistDocument();
      const legacyItem = new Y.Map<unknown>();
      legacyItem.set('id', ITEM_B);
      legacyItem.set('text', 'legacy string');
      legacy.getArray<unknown>('items').push([legacyItem]);

      const legacyBefore = documentBytes(legacy);

      const unsupported = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc: legacy,
          mutation: (items) => {
            insertItem(items, { id: ITEM_C, text: 'third' });
          },
          send: () => true,
        },
        options(database),
      );

      expect(unsupported).toMatchObject({
        ok: false,
        code: CHECKLIST_ERROR_CODES.unsupportedText,
      });
      expect(documentBytes(legacy)).toEqual(legacyBefore);
      legacy.destroy();
      expect(await tailRows(database)).toHaveLength(0);

      // Лишнее поле в уже лежащем пункте — тот же отказ при записи: документ,
      // который сервер отвергнет целиком, не пополняется новым пунктом.
      const withExtra = checklistDocument();
      const extraItem = new Y.Map<unknown>();

      extraItem.set('id', ITEM_B);
      extraItem.set('text', new Y.Text());
      extraItem.set('extra', true);
      withExtra.getArray<unknown>('items').push([extraItem]);

      const extraBefore = documentBytes(withExtra);

      const unknown = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc: withExtra,
          mutation: (items) => {
            insertItem(items, { id: ITEM_C, text: 'third' });
          },
          send: () => true,
        },
        options(database),
      );

      expect(unknown).toMatchObject({
        ok: false,
        code: CHECKLIST_ERROR_CODES.unsupportedItem,
      });
      expect(documentBytes(withExtra)).toEqual(extraBefore);
      withExtra.destroy();
      expect(await tailRows(database)).toHaveLength(0);
    } finally {
      doc.destroy();
    }
  });
});

describe('commitChecklistMutation: правка и удаление не пересоздают пункт (AC4)', () => {
  let db: Db | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    await db?.close();
    db = undefined;
  });

  it('keeps the same Y.Map and Y.Text when the text changes through the door', async () => {
    db = await openTestDatabase();
    await db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        NOTE_ID,
        WORKSPACE_ID,
        null,
        'CHECKLIST',
        'READY',
        GENERATION,
        1,
        JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        '2026-11-16T00:00:00.000Z',
      ],
    );

    const doc = documentWithItems([ITEM_A]);
    const mapBefore = doc.getArray<unknown>('items').get(0) as Y.Map<unknown>;
    const textBefore = mapBefore.get('text');

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            setItemText(items.get(0) as Y.Map<unknown>, 'abXc');
          },
          send: () => true,
        },
        { openDatabase: async () => ({ driver: db!.driver }) },
      );

      expect(result).toMatchObject({ ok: true, itemCount: 1, itemIds: [ITEM_A] });

      const mapAfter = doc.getArray<unknown>('items').get(0);

      // Тот же объект `Y.Map` и тот же объект `Y.Text` (===), а не «равное значение».
      expect(mapAfter).toBe(mapBefore);
      expect(mapBefore.get('text')).toBe(textBefore);
      expect((textBefore as Y.Text).toString()).toBe('abXc');
      expect((textBefore as Y.Text).length).toBe(4);
    } finally {
      doc.destroy();
    }
  });

  it('removes one item and keeps the order of the rest', async () => {
    db = await openTestDatabase();
    await db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        NOTE_ID,
        WORKSPACE_ID,
        null,
        'CHECKLIST',
        'READY',
        GENERATION,
        1,
        JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        '2026-11-16T00:00:00.000Z',
      ],
    );

    const doc = documentWithItems([ITEM_A, ITEM_B, ITEM_C]);

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            removeItemById(items, ITEM_B);
          },
          send: () => true,
        },
        { openDatabase: async () => ({ driver: db!.driver }) },
      );

      expect(result).toMatchObject({ ok: true, itemCount: 2, itemIds: [ITEM_A, ITEM_C] });
    } finally {
      doc.destroy();
    }
  });

  it('removes the last item and keeps the document a valid empty checklist', async () => {
    db = await openTestDatabase();
    await db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        NOTE_ID,
        WORKSPACE_ID,
        null,
        'CHECKLIST',
        'READY',
        GENERATION,
        1,
        JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        '2026-11-16T00:00:00.000Z',
      ],
    );

    const doc = documentWithItems([ITEM_A]);

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            removeItemById(items, ITEM_A);
          },
          send: () => true,
        },
        { openDatabase: async () => ({ driver: db!.driver }) },
      );

      expect(result).toMatchObject({ ok: true, itemCount: 0, itemIds: [] });
      expect(doc.getArray<unknown>('items').length).toBe(0);

      // Пустой `items` — валидный CHECKLIST-документ: читатель отвечает пустым
      // списком, а не отказом (AC6).
      expect(readChecklistItems(doc)).toEqual([]);
    } finally {
      doc.destroy();
    }
  });
});

describe('commitChecklistMutation: заголовок чек-листа (E9-S4, AC2, AC3)', () => {
  let db: Db | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    vi.useRealTimers();
    resetFenceForTests();
    await db?.close();
    db = undefined;
  });

  async function openDatabase(): Promise<Db> {
    db = await openTestDatabase();
    await db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        NOTE_ID,
        WORKSPACE_ID,
        null,
        'CHECKLIST',
        'READY',
        GENERATION,
        1,
        JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        '2026-11-16T00:00:00.000Z',
      ],
    );

    return db;
  }

  function options(database: Db, titleWriter?: TitleWriter) {
    return {
      openDatabase: async () => ({ driver: database.driver }),
      ...(titleWriter === undefined ? {} : { titleWriter }),
    };
  }

  async function storedTitle(database: Db): Promise<string | null> {
    const rows = await database.driver.getAll<{ title: string | null }>(
      'SELECT title FROM notes WHERE id = ?',
      [NOTE_ID],
    );

    return rows[0]?.title ?? null;
  }

  it('правка пункта планирует пересчёт заголовка: ровно один вызов с тем же документом', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A]);
    const scheduled: Array<{ noteId: string; doc: Y.Doc }> = [];
    const writer: TitleWriter = {
      schedule: (noteId, scheduledDoc) => {
        scheduled.push({ noteId, doc: scheduledDoc });
      },
      flush: async () => undefined,
      dispose: () => undefined,
    };

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            setItemText(items.get(0) as Y.Map<unknown>, 'хлеб');
          },
          send: () => true,
        },
        options(database, writer),
      );

      expect(result.ok).toBe(true);
      // Один вызов и тот же документ: второго окна и второго окна дебаунса нет
      // (заголовок планируется существующим путём `commitLocalUpdate`).
      expect(scheduled).toHaveLength(1);
      expect(scheduled[0]?.noteId).toBe(NOTE_ID);
      expect(scheduled[0]?.doc).toBe(doc);
    } finally {
      doc.destroy();
    }
  });

  it('«первый непустой пункт» появляется в `notes.title` после окна дебаунса', async () => {
    const database = await openDatabase();
    const doc = documentWithTexts(['', 'молоко']);
    const writer = createTitleWriter({ openDatabase: async () => ({ driver: database.driver }) });

    try {
      vi.useFakeTimers();
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          // Первый пункт становится первым непустым — заголовок меняется вместе
          // с документом, без второго прохода (AC3).
          mutation: (items) => {
            setItemText(items.get(0) as Y.Map<unknown>, '  хлеб  ');
          },
          send: () => true,
        },
        options(database, writer),
      );

      expect(result.ok).toBe(true);
      expect(await storedTitle(database)).toBeNull();

      vi.advanceTimersByTime(TITLE_DEBOUNCE_MS);
      await writer.flush();

      expect(await storedTitle(database)).toBe('хлеб');
    } finally {
      writer.dispose();
      doc.destroy();
    }
  });

  it('удаление всех непустых пунктов возвращает `NULL` (плейсхолдер, AD-47)', async () => {
    const database = await openDatabase();
    await writeNoteTitle(database.driver, NOTE_ID, 'хлеб');

    const doc = documentWithTexts(['хлеб']);
    const writer = createTitleWriter({ openDatabase: async () => ({ driver: database.driver }) });

    try {
      vi.useFakeTimers();
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            removeItemById(items, ITEM_A);
          },
          send: () => true,
        },
        options(database, writer),
      );

      expect(result.ok).toBe(true);
      expect(await storedTitle(database)).toBe('хлеб');

      vi.advanceTimersByTime(TITLE_DEBOUNCE_MS);
      await writer.flush();

      expect(await storedTitle(database)).toBeNull();
    } finally {
      writer.dispose();
      doc.destroy();
    }
  });

  it('правка, не изменившая документ, не планирует пересчёт вовсе', async () => {
    const database = await openDatabase();
    const doc = documentWithTexts(['хлеб']);
    const scheduled: string[] = [];
    const writer: TitleWriter = {
      schedule: (noteId) => {
        scheduled.push(noteId);
      },
      flush: async () => undefined,
      dispose: () => undefined,
    };

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            setItemText(items.get(0) as Y.Map<unknown>, 'хлеб');
          },
          send: () => true,
        },
        options(database, writer),
      );

      // Строки `yjs_updates` нет — значит и пересчитывать нечего: окно дебаунса
      // не открывается (AC2: одна запись на окно, а окна здесь нет).
      expect(result).toMatchObject({ ok: true, seq: null });
      expect(scheduled).toEqual([]);
    } finally {
      doc.destroy();
    }
  });
});

describe('E10-S3: политика перестановки в двери (AC1, AC3, AC4)', () => {
  let db: Db | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    await db?.close();
    db = undefined;
  });

  async function openDatabase(): Promise<Db> {
    db = await openTestDatabase();
    await db.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        NOTE_ID,
        WORKSPACE_ID,
        null,
        'CHECKLIST',
        'READY',
        GENERATION,
        1,
        JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        '2026-11-17T00:00:00.000Z',
      ],
    );

    return db;
  }

  function options(database: Db) {
    return { openDatabase: async () => ({ driver: database.driver }) };
  }

  async function tailRows(database: Db): Promise<readonly TailRow[]> {
    return database.driver.getAll<TailRow>(
      `SELECT seq, generation, acked, quarantined, length("update") AS bytes
       FROM yjs_updates ORDER BY seq ASC`,
    );
  }

  /** Документ с двумя живыми пунктами одного `id`: так выглядит слияние (AD-43). */
  function duplicateIdDocument(): Y.Doc {
    const doc = checklistDocument();

    doc.transact(() => {
      for (const text of ['first', 'second']) {
        const item = new Y.Map<unknown>();
        item.set('id', ITEM_A);
        item.set('text', new Y.Text(text));
        item.set('checked', false);
        doc.getArray('items').push([item]);
      }
    });

    return doc;
  }

  it('peerCount > 0: REORDER_BLOCKED_PEER без строки, кадра и мутации', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A, ITEM_B]);
    const before = documentBytes(doc);
    const sent: Uint8Array[] = [];
    const executed: string[] = [];

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            executed.push('mutation');
            moveItem(items, ITEM_B, 0);
          },
          reorder: { peerCount: 1 },
          send: (update) => {
            sent.push(update);

            return true;
          },
        },
        options(database),
      );

      expect(result).toEqual({ ok: false, code: 'REORDER_BLOCKED_PEER' });
      // Отказ пришёл до мутации: на копии не исполнялось ничего, поэтому и
      // транзакции на клоне не было (AC3).
      expect(executed).toEqual([]);
      expect(await tailRows(database)).toHaveLength(0);
      expect(sent).toHaveLength(0);
      expect(documentBytes(doc)).toEqual(before);
      expect(readChecklistItems(doc).map((item) => item.id)).toEqual([ITEM_A, ITEM_B]);
    } finally {
      doc.destroy();
    }
  });

  it('документ вне схемы: DOCUMENT_SCHEMA_INVALID с тем же следом (AD-43)', async () => {
    const database = await openDatabase();
    const doc = duplicateIdDocument();
    const before = documentBytes(doc);
    const executed: string[] = [];
    const sent: Uint8Array[] = [];

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            executed.push('mutation');
            moveItem(items, ITEM_A, 1);
          },
          reorder: { peerCount: 0 },
          send: (update) => {
            sent.push(update);

            return true;
          },
        },
        options(database),
      );

      expect(result).toEqual({ ok: false, code: 'DOCUMENT_SCHEMA_INVALID' });
      expect(executed).toEqual([]);
      expect(await tailRows(database)).toHaveLength(0);
      expect(sent).toHaveLength(0);
      // Документ не «чинится»: байты прежние, дубликат на месте (AD-43).
      expect(documentBytes(doc)).toEqual(before);
    } finally {
      doc.destroy();
    }
  });

  it('оба нарушения: код первого правила — сначала «есть другой клиент»', async () => {
    const database = await openDatabase();
    const doc = duplicateIdDocument();

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            moveItem(items, ITEM_A, 1);
          },
          reorder: { peerCount: 1 },
          send: () => true,
        },
        options(database),
      );

      expect(result).toEqual({ ok: false, code: 'REORDER_BLOCKED_PEER' });
      expect(await tailRows(database)).toHaveLength(0);
    } finally {
      doc.destroy();
    }
  });

  it('peerCount = 0: перестановка идёт дверью — одна строка, один кадр, порядок 2,1,3', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A, ITEM_B, ITEM_C]);
    const textBefore = new Map(
      readChecklistItems(doc).map((item) => [item.id, item.text] as const),
    );
    const sent: Uint8Array[] = [];

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            moveItem(items, ITEM_B, 0);
          },
          reorder: { peerCount: 0 },
          send: (update) => {
            sent.push(update);

            return true;
          },
        },
        options(database),
      );

      expect(result.ok).toBe(true);

      const items = readChecklistItems(doc);

      expect(items.map((item) => item.id)).toEqual([ITEM_B, ITEM_A, ITEM_C]);
      expect(new Set(items.map((item) => item.id)).size).toBe(3);

      for (const item of items) {
        expect(item.text).toBe(textBefore.get(item.id));
      }

      const rows = await tailRows(database);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ generation: GENERATION, acked: 0, quarantined: 0 });
      expect(sent).toHaveLength(1);
      // Кадр несёт ровно те байты, что легли в строку: durable-before-send.
      expect(sent[0]?.length).toBe(rows[0]?.bytes);

      // Раунд-трип даёт тот же порядок и те же `id` (AC4).
      const replica = new Y.Doc();

      try {
        Y.applyUpdate(replica, Y.encodeStateAsUpdate(doc));
        expect(readChecklistItems(replica).map((item) => item.id)).toEqual([
          ITEM_B,
          ITEM_A,
          ITEM_C,
        ]);
      } finally {
        replica.destroy();
      }
    } finally {
      doc.destroy();
    }
  });

  it('peerCount = 0 и send === false: строка durable и ждёт соединения (acked = 0)', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A, ITEM_B]);

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            moveItem(items, ITEM_B, 0);
          },
          reorder: { peerCount: 0 },
          send: () => false,
        },
        options(database),
      );

      expect(result).toMatchObject({ ok: true, sent: false });

      const rows = await tailRows(database);

      expect(rows).toHaveLength(1);
      expect(rows[0]?.acked).toBe(0);
      expect(readChecklistItems(doc).map((item) => item.id)).toEqual([ITEM_B, ITEM_A]);
    } finally {
      doc.destroy();
    }
  });

  it('перестановка за границы остаётся существующим кодом (AC4)', async () => {
    const database = await openDatabase();
    const doc = documentWithItems([ITEM_A, ITEM_B]);
    const before = documentBytes(doc);

    try {
      const result = await commitChecklistMutation(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          doc,
          mutation: (items) => {
            moveItem(items, ITEM_A, 5);
          },
          reorder: { peerCount: 0 },
          send: () => true,
        },
        options(database),
      );

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe(CHECKLIST_ERROR_CODES.moveOutOfBounds);
      expect(await tailRows(database)).toHaveLength(0);
      expect(documentBytes(doc)).toEqual(before);
    } finally {
      doc.destroy();
    }
  });
});

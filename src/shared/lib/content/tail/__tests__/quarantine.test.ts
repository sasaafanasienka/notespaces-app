/**
 * Generation-карантин входящего апдейта (AC4, AC5; AD-26, AD-27, AD-35).
 *
 * Проверяется настоящая база (`openTestDatabase`) и настоящий `Y.Doc`: интересует
 * именно порядок «персист → применение», байт-в-байт неизменность снапшота при
 * карантине и то, что `notes.title` трогает только писатель заголовка.
 *
 * `NOTE_GENERATION_STALE` — self-describing `ERROR` без поля generation: решение
 * «read-only, без переподключений» принимает realtime-слой S3
 * (`closeCodes.ts`; живой статус закреплён тестом движка
 * `realtime/__tests__/engine.test.ts`). Здесь закреплена сторона контента:
 * причина входит в закрытый набор, строки сохраняются карантином,
 * автоматического rebase нет.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { encodeSyncStep2, encodeSyncUpdate } from '@/protocol/sync';
import { insertMany, type Db, type SqlDriver, type SqlValue } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { openNoteDocument } from '../../document/open';
import { readSnapshot, writeSnapshot } from '../../snapshot/snapshotRepository';
import type { TitleWriter } from '../../title/titleWriter';
import { receiveRemoteUpdate } from '../incoming';
import { readQuarantined, TAIL_QUARANTINE_REASONS } from '../quarantine';
import { deleteAcked, readTail, quarantine } from '../tailRepository';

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

/** Драйвер-обёртка: отмечает каждую эксклюзивную транзакцию как запись в tail. */
function tracingDriver(driver: SqlDriver, trace: string[]): SqlDriver {
  return {
    exec: (sql: string) => driver.exec(sql),
    run: (sql: string, params?: readonly SqlValue[]) => driver.run(sql, params),
    getAll: <T>(sql: string, params?: readonly SqlValue[]) => driver.getAll<T>(sql, params),
    withExclusiveTransaction: async <T>(task: (tx: SqlDriver) => Promise<T>) => {
      trace.push('db:append');
      return driver.withExclusiveTransaction(task);
    },
  };
}

/** Драйвер, который не может записать ни одной транзакции. */
function failingDriver(driver: SqlDriver): SqlDriver {
  return {
    ...tracingDriver(driver, []),
    withExclusiveTransaction: async <T>(): Promise<T> => {
      throw new Error('disk full');
    },
  };
}

function fakeTitleWriter(
  scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [],
): TitleWriter {
  return {
    schedule(noteId, doc) {
      scheduled.push({ noteId, doc });
    },
    async flush() {
      // Фейку нечего сбрасывать.
    },
    dispose() {
      // Фейку нечего освобождать.
    },
  };
}

async function insertNote(database: Db, generation = GENERATION): Promise<void> {
  await insertMany(database.driver, [
    {
      id: NOTE_ID,
      workspaceId: 'workspace-1',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: generation,
      version: 1,
      updatedAt: '2026-11-12T00:00:00.000Z',
    },
  ]);
}

/**
 * Готовит снапшот «ab», Yjs-апдейт «c» и его `sync-v1` сообщение.
 *
 * Апдейт построен от state vector базового документа, поэтому применяется к
 * документу, восстановленному из снапшота, как настоящий инкремент. На входе
 * `receiveRemoteUpdate` — сообщение, как его отдаёт порт `onUpdate` движка S3.
 */
function prepareDocument(): {
  readonly snapshotState: Uint8Array;
  readonly remoteUpdate: Uint8Array;
  readonly remoteMessage: Uint8Array;
} {
  const base = new Y.Doc();
  base.getMap('meta').set('schemaVersion', 1);
  base.getMap('meta').set('noteType', 'TEXT');
  base.getText('title').insert(0, 'ab');
  const snapshotState = Y.encodeStateAsUpdate(base);
  const vector = Y.encodeStateVector(base);
  base.getText('title').insert(2, 'c');
  const remoteUpdate = Y.encodeStateAsUpdate(base, vector);
  base.destroy();

  return { snapshotState, remoteUpdate, remoteMessage: encodeSyncUpdate(remoteUpdate) };
}

async function openDocFrom(
  database: Db,
  snapshotState: Uint8Array,
): Promise<{ readonly doc: Y.Doc; readonly opened: Awaited<ReturnType<typeof openNoteDocument>> }> {
  await writeSnapshot(database.driver, {
    noteId: NOTE_ID,
    generation: GENERATION,
    state: snapshotState,
    etag: '"ncb1.quarantine"',
    lastUsedAt: 1,
  });

  const opened = await openNoteDocument(
    { noteId: NOTE_ID, generation: GENERATION, noteType: 'TEXT' },
    { openDatabase: async () => database },
  );

  return { doc: opened.doc, opened };
}

describe('receiveRemoteUpdate: персист, затем применение (AC4)', () => {
  it('writes db:append before doc:apply and schedules the title', async () => {
    const database = await openDatabase();
    await insertNote(database);
    const { snapshotState, remoteMessage } = prepareDocument();
    const { doc } = await openDocFrom(database, snapshotState);
    const trace: string[] = [];
    const scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [];
    doc.on('update', () => {
      trace.push('doc:apply');
    });

    const result = await receiveRemoteUpdate(
      { noteId: NOTE_ID, generation: GENERATION, update: remoteMessage, doc },
      {
        openDatabase: async () => ({ driver: tracingDriver(database.driver, trace) }),
        titleWriter: fakeTitleWriter(scheduled),
      },
    );

    expect(result).toEqual({ applied: true, seq: 1 });
    expect(trace).toEqual(['db:append', 'doc:apply']);
    expect(doc.getText('title').toString()).toBe('abc');

    const rows = await readTail(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seq: 1, quarantined: false, acked: false });
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.noteId).toBe(NOTE_ID);
    expect(scheduled[0]?.doc).toBe(doc);

    // Контентный слой не пишет `notes` напрямую: заголовок — только через
    // писателя (здесь фейк, поэтому колонка осталась NULL).
    const notes = await database.driver.getAll<{ title: string | null }>(
      'SELECT title FROM notes WHERE id = ?',
      [NOTE_ID],
    );
    expect(notes[0]?.title).toBeNull();

    doc.destroy();
  });

  it('accepts a sync-step-2 message from the initial handshake (AC4)', async () => {
    const database = await openDatabase();
    await insertNote(database);
    const doc = new Y.Doc();
    const source = new Y.Doc();
    source.getMap('meta').set('schemaVersion', 1);
    source.getMap('meta').set('noteType', 'TEXT');
    source.getText('title').insert(0, 'Полный документ');

    const result = await receiveRemoteUpdate(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        update: encodeSyncStep2(source),
        doc,
      },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(),
      },
    );

    expect(result).toEqual({ applied: true, seq: 1 });
    expect(doc.getText('title').toString()).toBe('Полный документ');

    source.destroy();
    doc.destroy();
  });

  it('does not apply anything when the tail insert fails (AC4)', async () => {
    const database = await openDatabase();
    await insertNote(database);
    const { snapshotState, remoteMessage } = prepareDocument();
    const { doc } = await openDocFrom(database, snapshotState);
    const stateBefore = Y.encodeStateAsUpdate(doc);

    await expect(
      receiveRemoteUpdate(
        { noteId: NOTE_ID, generation: GENERATION, update: remoteMessage, doc },
        {
          openDatabase: async () => ({ driver: failingDriver(database.driver) }),
          titleWriter: fakeTitleWriter(),
        },
      ),
    ).rejects.toMatchObject({ code: 'TAIL_PERSIST_FAILED' });

    // «Персист → применение»: если персиста не было, применения тоже нет.
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);

    doc.destroy();
  });

  it('applies a duplicate idempotently without a second row at the same seq (AC4)', async () => {
    const database = await openDatabase();
    await insertNote(database);
    const { snapshotState, remoteUpdate, remoteMessage } = prepareDocument();
    const { doc } = await openDocFrom(database, snapshotState);
    const stateBefore = Y.encodeStateAsUpdate(doc);

    const first = await receiveRemoteUpdate(
      { noteId: NOTE_ID, generation: GENERATION, update: remoteMessage, doc },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(),
      },
    );
    const stateAfterFirst = Y.encodeStateAsUpdate(doc);
    const second = await receiveRemoteUpdate(
      { noteId: NOTE_ID, generation: GENERATION, update: remoteMessage, doc },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(),
      },
    );

    expect(first).toEqual({ applied: true, seq: 1 });
    expect(second).toEqual({ applied: true, seq: 2 });
    expect(stateAfterFirst).not.toEqual(stateBefore);
    // Повторный апдейт не меняет состояние: тот же документ байт-в-байт.
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stateAfterFirst);
    expect(doc.getText('title').toString()).toBe('abc');

    const rows = await readTail(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
    });

    expect(rows.map(({ seq }) => seq)).toEqual([1, 2]);
    // В tail лежит голый Yjs-апдейт, а не конверт `sync-v1`: кадр разобран до
    // записи, поэтому открытие заметки применяет строки напрямую.
    expect(rows[0]?.update).toEqual(remoteUpdate);
    expect(rows[1]?.update).toEqual(remoteUpdate);

    doc.destroy();
  });
});

describe('receiveRemoteUpdate: битый конверт (AC4)', () => {
  it('rejects a message without an update payload before writing anything', async () => {
    const database = await openDatabase();
    await insertNote(database);
    const doc = new Y.Doc();
    const stateBefore = Y.encodeStateAsUpdate(doc);

    // `sync-step-1` — не апдейт: применять его к документу нельзя.
    await expect(
      receiveRemoteUpdate(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          update: new Uint8Array([0x00]),
          doc,
        },
        { openDatabase: async () => ({ driver: database.driver }) },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_CONTENT_BODY' });

    // Обрезанный `update`-конверт: длина заявлена, байтов нет.
    await expect(
      receiveRemoteUpdate(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          update: new Uint8Array([0x01, 0x05]),
          doc,
        },
        { openDatabase: async () => ({ driver: database.driver }) },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_CONTENT_BODY' });

    // Лишние байты после payload — тоже битый конверт.
    await expect(
      receiveRemoteUpdate(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          update: new Uint8Array([...encodeSyncUpdate(new Uint8Array([0x00])), 0x00]),
          doc,
        },
        { openDatabase: async () => ({ driver: database.driver }) },
      ),
    ).rejects.toMatchObject({ code: 'INVALID_CONTENT_BODY' });

    // Ни строки в tail, ни изменения документа.
    expect(
      await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION }),
    ).toEqual([]);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);

    doc.destroy();
  });

  it('quarantines a well-formed message with unreadable update bytes', async () => {
    const database = await openDatabase();
    await insertNote(database);
    const doc = new Y.Doc();
    const stateBefore = Y.encodeStateAsUpdate(doc);

    // Конверт корректен, а Yjs-апдейт внутри — мусор: применить нельзя, но
    // строка обязана остаться (и не быть чистой, иначе открытие заметки
    // упадёт на ней же).
    const result = await receiveRemoteUpdate(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        update: encodeSyncUpdate(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff])),
        doc,
      },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(),
      },
    );

    expect(result).toEqual({
      applied: false,
      quarantined: true,
      seq: 1,
      reason: 'SCHEMA_UNSUPPORTED',
    });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);

    const rows = await readTail(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seq: 1, quarantined: true, acked: false });

    doc.destroy();
  });
});

describe('receiveRemoteUpdate: generation mismatch (AC5)', () => {
  it('quarantines a foreign generation, leaves the document and snapshot untouched', async () => {
    const database = await openDatabase();
    await insertNote(database, GENERATION);
    const { snapshotState, remoteMessage } = prepareDocument();
    const { doc } = await openDocFrom(database, snapshotState);
    const snapshotBefore = await readSnapshot(database.driver, NOTE_ID, GENERATION);
    const stateBefore = Y.encodeStateAsUpdate(doc);
    const scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [];

    const result = await receiveRemoteUpdate(
      { noteId: NOTE_ID, generation: GENERATION + 1, update: remoteMessage, doc },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(scheduled),
      },
    );

    expect(result).toEqual({
      applied: false,
      quarantined: true,
      seq: 1,
      reason: 'GENERATION_MISMATCH',
    });
    // Документ не применён и не изменён.
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);
    expect(doc.getText('title').toString()).toBe('ab');
    expect(scheduled).toEqual([]);

    // Снапшот текущей generation — байт-в-байт прежний.
    const snapshotAfter = await readSnapshot(database.driver, NOTE_ID, GENERATION);
    expect(snapshotAfter?.state).toEqual(snapshotBefore?.state);
    expect(snapshotAfter?.etag).toBe('"ncb1.quarantine"');

    const rows = await readTail(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION + 1,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seq: 1, quarantined: true, acked: false });

    const quarantined = await readQuarantined(
      { noteId: NOTE_ID, generation: GENERATION + 1 },
      { openDatabase: async () => database },
    );
    expect(quarantined.map(({ seq }) => seq)).toEqual([1]);

    doc.destroy();
  });

  it('quarantines when the projection has no row for the note', async () => {
    const database = await openDatabase();
    const { snapshotState, remoteMessage } = prepareDocument();
    const { doc } = await openDocFrom(database, snapshotState);
    const stateBefore = Y.encodeStateAsUpdate(doc);

    const result = await receiveRemoteUpdate(
      { noteId: NOTE_ID, generation: GENERATION, update: remoteMessage, doc },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(),
      },
    );

    expect(result).toMatchObject({
      applied: false,
      quarantined: true,
      reason: 'GENERATION_MISMATCH',
    });
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);

    doc.destroy();
  });
});

describe('NOTE_GENERATION_STALE: read-only (S3) и сохранение карантина (AC5)', () => {
  it('names the stale generation as a quarantine reason and never rebases automatically', () => {
    expect(TAIL_QUARANTINE_REASONS).toContain('NOTE_GENERATION_STALE');
    expect(TAIL_QUARANTINE_REASONS).not.toContain('AUTO_REBASE');
  });

  it('keeps quarantined rows for every reason, even when their seq is passed to deleteAcked', async () => {
    const database = await openDatabase();

    for (const reason of TAIL_QUARANTINE_REASONS) {
      const rowsBefore = await readTail(database.driver, {
        noteId: NOTE_ID,
        generation: GENERATION,
      });
      const seq = rowsBefore.length + 1;

      await database.driver.run(
        'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, 0, 0)',
        [NOTE_ID, GENERATION, seq, new Uint8Array([0x00, seq])],
      );
      expect(
        await quarantine(database.driver, {
          noteId: NOTE_ID,
          generation: GENERATION,
          seqs: [seq],
          reason,
        }),
      ).toBe(reason);
    }

    await deleteAcked(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      seqs: [1, 2, 3],
    });

    const rows = await readTail(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
    });

    expect(rows.map(({ seq, quarantined }) => ({ seq, quarantined }))).toEqual([
      { seq: 1, quarantined: true },
      { seq: 2, quarantined: true },
      { seq: 3, quarantined: true },
    ]);
  });
});

/**
 * Порядок операций (AC3, AC6; AD-5, AD-27, AD-35).
 *
 * Два порядка, которые нельзя проверить формой вызова:
 * 1. локальная правка — сначала `yjs_updates`, потом `send`; трасса событий
 *    пишется драйвером-обёрткой и колбэком отправки, а не комментарием в коде;
 * 2. открытие заметки — апдейты применяются по `seq`, а не в порядке вставки
 *    строк; для этого `seq = 3` вставляется раньше `seq = 1`.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { PROTOCOL_LIMITS } from '@/shared/config';
import { encodeClientFrame } from '@/protocol/frames';
import { encodeSyncUpdate } from '@/protocol/sync';
import type { Db, SqlDriver, SqlValue } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { ContentError } from '../../bootstrap';
import { openNoteDocument } from '../../document/open';
import { writeSnapshot } from '../../snapshot/snapshotRepository';
import type { TitleWriter } from '../../title/titleWriter';
import { commitLocalUpdate } from '../outgoing';
import { readTail } from '../tailRepository';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Драйвер-обёртка: отмечает каждый вход в эксклюзивную транзакцию. */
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
      // Отложенной записи в фейке нет.
    },
    dispose() {
      // Фейку убирать нечего.
    },
  };
}

/** Отличимые байты локальной правки: каждый документ даёт свой clientID. */
function localUpdate(label: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText('title').insert(0, label);

  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();

  return bytes;
}

/** Базовый документ и три инкрементальных апдейта поверх него. */
function documentWithIncrements(): {
  readonly base: Uint8Array;
  readonly increments: readonly Uint8Array[];
} {
  const doc = new Y.Doc();
  doc.getMap('meta').set('schemaVersion', 1);
  doc.getMap('meta').set('noteType', 'TEXT');
  const base = Y.encodeStateAsUpdate(doc);
  const title = doc.getText('title');
  const increments: Uint8Array[] = [];
  let vector = Y.encodeStateVector(doc);

  for (const character of ['a', 'b', 'c']) {
    title.insert(title.length, character);
    increments.push(Y.encodeStateAsUpdate(doc, vector));
    vector = Y.encodeStateVector(doc);
  }

  doc.destroy();

  return { base, increments };
}

async function insertRow(
  database: Db,
  seq: number,
  update: Uint8Array,
  quarantined = 0,
): Promise<void> {
  await database.driver.run(
    'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, 0, ?)',
    ['note-1', 3, seq, update, quarantined],
  );
}

describe('commitLocalUpdate: сначала база, потом сокет (AC3)', () => {
  it('writes db:append before socket:send for every update and keeps seq order', async () => {
    const database = await openDatabase();
    const trace: string[] = [];
    const sends: Uint8Array[] = [];
    const updates = ['one', 'two', 'three'].map(localUpdate);
    const writer = fakeTitleWriter();

    for (const update of updates) {
      const result = await commitLocalUpdate(
        {
          noteId: 'note-1',
          generation: 3,
          update,
          send(bytes) {
            trace.push('socket:send');
            sends.push(bytes);
            return true;
          },
        },
        {
          openDatabase: async () => ({ driver: tracingDriver(database.driver, trace) }),
          titleWriter: writer,
        },
      );

      expect(result.sent).toBe(true);
    }

    expect(trace).toEqual([
      'db:append',
      'socket:send',
      'db:append',
      'socket:send',
      'db:append',
      'socket:send',
    ]);
    expect(sends).toEqual(updates);

    const rows = await readTail(database.driver, { noteId: 'note-1', generation: 3 });

    expect(rows.map(({ seq }) => seq)).toEqual([1, 2, 3]);
    expect(rows.map(({ update }) => update)).toEqual(updates);
    expect(rows.every(({ acked }) => !acked)).toBe(true);
  });

  it('does not call send when the insert throws (AC3)', async () => {
    const database = await openDatabase();
    const scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [];
    let sendCalls = 0;

    const commit = commitLocalUpdate(
      {
        noteId: 'note-1',
        generation: 3,
        update: localUpdate('lost'),
        send() {
          sendCalls += 1;
          return true;
        },
      },
      {
        openDatabase: async () => ({ driver: failingDriver(database.driver) }),
        titleWriter: fakeTitleWriter(scheduled),
      },
    );

    await expect(commit).rejects.toBeInstanceOf(ContentError);
    await expect(commit).rejects.toMatchObject({ code: 'TAIL_PERSIST_FAILED' });
    expect(sendCalls).toBe(0);
    expect(scheduled).toEqual([]);

    const rows = await readTail(database.driver, { noteId: 'note-1', generation: 3 });
    expect(rows).toEqual([]);
  });

  it('keeps the row unacked and undeleted when send returns false (AC3)', async () => {
    const database = await openDatabase();

    const result = await commitLocalUpdate(
      {
        noteId: 'note-1',
        generation: 3,
        update: localUpdate('unsent'),
        send: () => false,
      },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(),
      },
    );

    expect(result.sent).toBe(false);

    const rows = await readTail(database.driver, { noteId: 'note-1', generation: 3 });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seq: 1, acked: false, quarantined: false });
  });

  it('schedules the title from the provided document after the insert (AD-26)', async () => {
    const database = await openDatabase();
    const scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [];
    const doc = new Y.Doc();
    doc.getText('title').insert(0, 'Заголовок');

    await commitLocalUpdate(
      {
        noteId: 'note-1',
        generation: 3,
        update: localUpdate('with doc'),
        doc,
        send: () => true,
      },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(scheduled),
      },
    );

    expect(scheduled).toEqual([{ noteId: 'note-1', doc }]);
  });

  it('refuses an update above 900 KiB before writing or sending (AC3)', async () => {
    const database = await openDatabase();
    const trace: string[] = [];
    let sendCalls = 0;

    await expect(
      commitLocalUpdate(
        {
          noteId: 'note-1',
          generation: 3,
          update: new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes + 1),
          send() {
            sendCalls += 1;
            return true;
          },
        },
        {
          openDatabase: async () => ({ driver: tracingDriver(database.driver, trace) }),
          titleWriter: fakeTitleWriter(),
        },
      ),
    ).rejects.toMatchObject({ code: 'MESSAGE_TOO_LARGE' });

    // Ни строки в базе, ни байта в сокет.
    expect(trace).toEqual([]);
    expect(sendCalls).toBe(0);
    expect(
      await readTail(database.driver, { noteId: 'note-1', generation: 3 }),
    ).toEqual([]);
  });

  it('accepts exactly 900 KiB and the encoded frame fits 1 MiB (AC3)', async () => {
    const database = await openDatabase();
    const update = new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes);

    const result = await commitLocalUpdate(
      {
        noteId: 'note-1',
        generation: 3,
        update,
        send: () => true,
      },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(),
      },
    );

    const frame = encodeClientFrame({
      frameType: 'SYNC',
      payload: encodeSyncUpdate(update),
    });

    expect(result.sent).toBe(true);
    expect(frame.length).toBeLessThanOrEqual(PROTOCOL_LIMITS.maxInboundFrameBytes);

    const rows = await readTail(database.driver, { noteId: 'note-1', generation: 3 });

    expect(rows).toHaveLength(1);
    expect(rows[0]?.update.length).toBe(PROTOCOL_LIMITS.maxEncodedUpdateBytes);
  });
});

describe('openNoteDocument: порядок seq, а не порядок вставки (AC6)', () => {
  it('applies tail updates by seq when seq 3 was inserted before seq 1', async () => {
    const database = await openDatabase();
    const { base, increments } = documentWithIncrements();

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: base,
      etag: '"ncb1.tail"',
      lastUsedAt: 1,
    });

    await insertRow(database, 3, increments[2] as Uint8Array);
    await insertRow(database, 1, increments[0] as Uint8Array);
    await insertRow(database, 2, increments[1] as Uint8Array);

    const reference = new Y.Doc();
    Y.applyUpdate(reference, base);
    for (const increment of increments) {
      Y.applyUpdate(reference, increment);
    }

    const opened = await openNoteDocument(
      { noteId: 'note-1', generation: 3, noteType: 'TEXT' },
      { openDatabase: async () => database },
    );

    expect(opened.doc.getText('title').toString()).toBe('abc');
    expect(opened.appliedSeq).toBe(3);
    expect(opened.tailCount).toBe(3);
    expect(opened.snapshotStateBytes).toBe(base.length);
    expect([...Y.encodeStateAsUpdate(opened.doc)]).toEqual([
      ...Y.encodeStateAsUpdate(reference),
    ]);

    reference.destroy();
  });

  it('converges on duplicates and late updates without changing the document (AC6)', async () => {
    const database = await openDatabase();
    const { base, increments } = documentWithIncrements();

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: base,
      etag: null,
      lastUsedAt: 1,
    });

    await insertRow(database, 1, increments[0] as Uint8Array);
    await insertRow(database, 2, increments[1] as Uint8Array);
    await insertRow(database, 3, increments[2] as Uint8Array);
    // Дубль первого апдейта приходит позже и с большим seq: Yjs применяет его
    // идемпотентно, документ не меняется.
    await insertRow(database, 4, increments[0] as Uint8Array);

    const opened = await openNoteDocument(
      { noteId: 'note-1', generation: 3, noteType: 'TEXT' },
      { openDatabase: async () => database },
    );

    const withoutDuplicate = new Y.Doc();
    Y.applyUpdate(withoutDuplicate, base);
    for (const increment of increments) {
      Y.applyUpdate(withoutDuplicate, increment);
    }

    expect(opened.doc.getText('title').toString()).toBe('abc');
    expect(opened.appliedSeq).toBe(4);
    expect(opened.tailCount).toBe(4);
    expect([...Y.encodeStateAsUpdate(opened.doc)]).toEqual([
      ...Y.encodeStateAsUpdate(withoutDuplicate),
    ]);

    withoutDuplicate.destroy();
  });

  it('skips quarantined tail rows and keeps appliedSeq at the clean maximum (AC5)', async () => {
    const database = await openDatabase();
    const { base, increments } = documentWithIncrements();

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: base,
      etag: null,
      lastUsedAt: 1,
    });

    await insertRow(database, 1, increments[0] as Uint8Array);
    await insertRow(database, 2, increments[1] as Uint8Array, 1);

    const opened = await openNoteDocument(
      { noteId: 'note-1', generation: 3, noteType: 'TEXT' },
      { openDatabase: async () => database },
    );

    expect(opened.doc.getText('title').toString()).toBe('a');
    expect(opened.appliedSeq).toBe(1);
    expect(opened.tailCount).toBe(1);
  });
});

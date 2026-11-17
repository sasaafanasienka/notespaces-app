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
import { PROTOCOL_LIMITS } from '@/protocol/limits';
import { CHECKLIST_ERROR_CODES, readChecklistItems } from '@/shared/lib/content';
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

/*
 * Форма документа на входящем пути (E10-S4, AC1–AC3; AD-5, AD-27, AD-34, AD-38,
 * AD-43, AD-44).
 *
 * Здесь проверяется то, чего до этой стори не было: апдейт, после которого
 * документ не проходит схему v1, отвергается **целиком** до записи в tail и до
 * применения. Следствие отказа — не «нет строки в tail», а «состояние прежнее»:
 * байты `Y.encodeStateAsUpdate` совпадают, `yjs_snapshot` не тронут, заголовок не
 * пересчитан, карантина нет (это не непонятные байты, а отвергнутая форма).
 *
 * Апдейт строится так, как его построил бы второй клиент: общая база из байтов и
 * дельта, посчитанная от state vector первого. Поэтому апдейт настоящий: он
 * применяется к копии, а не «выглядит как апдейт».
 */
describe('receiveRemoteUpdate: форма документа (E10-S4, AC1, AC2)', () => {
  const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
  const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';

  /** Пункт чек-листа по контракту: `id` ULID, `text` — `Y.Text`. */
  function checklistItem(id: string, text: string): Y.Map<unknown> {
    const item = new Y.Map<unknown>();
    const ytext = new Y.Text();

    ytext.insert(0, text);
    item.set('id', id);
    item.set('text', ytext);

    return item;
  }

  /** База двух клиентов: `CHECKLIST`-документ v1 с одним живым пунктом. */
  function checklistBase(): Uint8Array {
    const base = new Y.Doc();

    base.getMap('meta').set('schemaVersion', 1);
    base.getMap('meta').set('noteType', 'CHECKLIST');
    base.getArray('items').push([checklistItem(ITEM_A, 'хлеб')]);

    const bytes = Y.encodeStateAsUpdate(base);

    base.destroy();

    return bytes;
  }

  /**
   * Документ клиента и сообщение «другого клиента»: база → правка → дельта.
   *
   * `doc` — копия базы (документ принимающей стороны), `message` — `sync-v1`
   * конверт с дельтой, `update` — сама дельта (для сравнения с записанным).
   */
  function remoteUpdate(
    edit: (doc: Y.Doc) => void,
  ): { readonly doc: Y.Doc; readonly message: Uint8Array; readonly update: Uint8Array } {
    const base = checklistBase();
    const doc = new Y.Doc();
    const remote = new Y.Doc();

    Y.applyUpdate(doc, base);
    Y.applyUpdate(remote, base);
    edit(remote);

    const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));

    remote.destroy();

    return { doc, message: encodeSyncUpdate(update), update };
  }

  /** Отказ по форме: тот же контракт, что у предела, но со своим кодом. */
  function expectRefusal(
    result: unknown,
    code: string,
  ): void {
    expect(result).toEqual({
      applied: false,
      rejected: true,
      reason: 'DOCUMENT_SCHEMA_INVALID',
      code,
    });
  }

  it('дубликат id отвергается целиком: ни строки, ни карантина, ни байта изменения (AC1)', async () => {
    const database = await openDatabase();
    await insertNote(database);
    const { doc, message } = remoteUpdate((remote) => {
      // Второй живой пункт с тем же `id` — ровно то, что даёт слияние двух
      // перестановок: `Y.Map` пересоздан, идентификатор тот же.
      remote.getArray('items').push([checklistItem(ITEM_A, 'второй')]);
    });
    const stateBefore = Y.encodeStateAsUpdate(doc);
    const scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [];

    const result = await receiveRemoteUpdate(
      { noteId: NOTE_ID, generation: GENERATION, update: message, doc },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(scheduled),
      },
    );

    expectRefusal(result, CHECKLIST_ERROR_CODES.duplicateItemId);
    expect(CHECKLIST_ERROR_CODES.duplicateItemId).toBe('CHECKLIST_DUPLICATE_ITEM_ID');
    // Состояние прежнее: документ байт-в-байт, снапшота нет вовсе.
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);
    expect(await readSnapshot(database.driver, NOTE_ID, GENERATION)).toBeNull();
    // Заголовок не пересчитывается: отказ не «применён и не сохранён» (AD-26).
    expect(scheduled).toEqual([]);
    // Свой документ валиден и не «починен»: пункт на месте, `id` не переиспользован.
    expect(readChecklistItems(doc)).toEqual([{ id: ITEM_A, text: 'хлеб' }]);
    // Ни чистой, ни карантинной строки: байты понятны, форма отвергнута.
    expect(
      await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION }),
    ).toEqual([]);

    doc.destroy();
  });

  it('неизвестное поле и строковый text дают тот же исход с кодом словаря (AC2)', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const cases: readonly { readonly code: string; readonly edit: (doc: Y.Doc) => void }[] = [
      {
        code: CHECKLIST_ERROR_CODES.unsupportedItem,
        edit: (remote) => {
          const item = checklistItem(ITEM_B, 'молоко');

          item.set('extra', true);
          remote.getArray('items').push([item]);
        },
      },
      {
        code: CHECKLIST_ERROR_CODES.unsupportedText,
        edit: (remote) => {
          const item = new Y.Map<unknown>();

          item.set('id', ITEM_B);
          item.set('text', 'просто строка');
          remote.getArray('items').push([item]);
        },
      },
    ];

    for (const { code, edit } of cases) {
      const { doc, message } = remoteUpdate(edit);
      const stateBefore = Y.encodeStateAsUpdate(doc);
      const scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [];

      const result = await receiveRemoteUpdate(
        { noteId: NOTE_ID, generation: GENERATION, update: message, doc },
        {
          openDatabase: async () => ({ driver: database.driver }),
          titleWriter: fakeTitleWriter(scheduled),
        },
      );

      // Одна ветка, разные коды: второго словаря и второй проверки формы нет.
      expectRefusal(result, code);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);
      expect(scheduled).toEqual([]);
      expect(readChecklistItems(doc)).toEqual([{ id: ITEM_A, text: 'хлеб' }]);

      doc.destroy();
    }

    expect(
      await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION }),
    ).toEqual([]);
  });

  it('предел документа проверяется раньше формы: большой апдейт даёт DOCUMENT_TOO_LARGE (AC3)', async () => {
    const database = await openDatabase();
    await insertNote(database);

    // Документ уже большой, а апдейт добавляет второй живой пункт с тем же `id` и
    // ещё текста: нарушены оба правила сразу. Порядок «размер → форма» — часть
    // контракта входящего пути (существующее ожидание `DOCUMENT_TOO_LARGE`), и этот
    // тест его закрепляет: перестановка правил дала бы код формы.
    const big = 'x'.repeat(300 * 1024);
    const base = new Y.Doc();

    base.getMap('meta').set('schemaVersion', 1);
    base.getMap('meta').set('noteType', 'CHECKLIST');
    base.getArray('items').push([checklistItem(ITEM_A, big)]);

    const baseBytes = Y.encodeStateAsUpdate(base);

    base.destroy();

    const doc = new Y.Doc();
    const remote = new Y.Doc();

    Y.applyUpdate(doc, baseBytes);
    Y.applyUpdate(remote, baseBytes);
    remote.getArray('items').push([checklistItem(ITEM_A, big)]);

    const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));
    const stateBefore = Y.encodeStateAsUpdate(doc);
    const scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [];

    remote.destroy();

    const result = await receiveRemoteUpdate(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        update: encodeSyncUpdate(update),
        doc,
      },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(scheduled),
      },
    );

    expect(result).toMatchObject({ applied: false, rejected: true, reason: 'DOCUMENT_TOO_LARGE' });

    if (result.applied || !('rejected' in result) || result.reason !== 'DOCUMENT_TOO_LARGE') {
      throw new Error('expected DOCUMENT_TOO_LARGE');
    }

    expect(result.limitBytes).toBe(PROTOCOL_LIMITS.maxEncodedDocumentBytes);
    expect(result.documentBytes).toBeGreaterThan(result.limitBytes);
    // Отказ по размеру — как прежде: ни строки, ни карантина, ни байта изменения.
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);
    expect(scheduled).toEqual([]);
    expect(
      await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION }),
    ).toEqual([]);

    doc.destroy();
  });

  it('корень items не того типа Yjs отвергается тем же исходом (AC2)', async () => {
    const database = await openDatabase();
    await insertNote(database);

    // Пустой CHECKLIST-документ: корня `items` ещё нет, и апдейт создаёт его не тем
    // типом, каким требует схема v1. Читатель формы видит в `items` не-карту и
    // отказывает кодом словаря — это тот же отказ формы, а не карантин.
    const emptyBase = (() => {
      const base = new Y.Doc();

      base.getMap('meta').set('schemaVersion', 1);
      base.getMap('meta').set('noteType', 'CHECKLIST');

      const bytes = Y.encodeStateAsUpdate(base);

      base.destroy();

      return bytes;
    })();

    const doc = new Y.Doc();
    const remote = new Y.Doc();

    Y.applyUpdate(doc, emptyBase);
    Y.applyUpdate(remote, emptyBase);
    // `items` как `Y.Text` вместо `Y.Array`: форма документа нарушена корнем, а не
    // элементом.
    remote.getText('items').insert(0, 'не массив');

    const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc));
    const stateBefore = Y.encodeStateAsUpdate(doc);
    const scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [];

    remote.destroy();

    const result = await receiveRemoteUpdate(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        update: encodeSyncUpdate(update),
        doc,
      },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: fakeTitleWriter(scheduled),
      },
    );

    // Код — из словаря читателя: в `items` лежит не элемент-карта. Catch-all
    // `DOCUMENT_SCHEMA_INVALID` остаётся для того, что читатель не может прочитать
    // вовсе (корень, материализованный другим типом в живом документе).
    expectRefusal(result, CHECKLIST_ERROR_CODES.unsupportedItem);
    expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);
    expect(scheduled).toEqual([]);
    expect(
      await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION }),
    ).toEqual([]);

    doc.destroy();
  });

  it('легитимный апдейт применяется прежним порядком: строка, затем документ (AC3)', async () => {
    const database = await openDatabase();
    await insertNote(database);
    const { doc, message, update } = remoteUpdate((remote) => {
      remote.getArray('items').push([checklistItem(ITEM_B, 'молоко')]);
    });
    const trace: string[] = [];
    const scheduled: Array<{ readonly noteId: string; readonly doc: Y.Doc }> = [];

    doc.on('update', () => {
      trace.push('doc:apply');
    });

    const result = await receiveRemoteUpdate(
      { noteId: NOTE_ID, generation: GENERATION, update: message, doc },
      {
        openDatabase: async () => ({ driver: tracingDriver(database.driver, trace) }),
        titleWriter: fakeTitleWriter(scheduled),
      },
    );

    expect(result).toEqual({ applied: true, seq: 1 });
    expect(trace).toEqual(['db:append', 'doc:apply']);
    // Документ принял чужой пункт целиком, заголовок пересчитан один раз.
    expect(readChecklistItems(doc).map((item) => item.id)).toEqual([ITEM_A, ITEM_B]);
    expect(scheduled).toHaveLength(1);

    const rows = await readTail(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seq: 1, quarantined: false, acked: false });
    expect(rows[0]?.update).toEqual(update);

    doc.destroy();
  });
});

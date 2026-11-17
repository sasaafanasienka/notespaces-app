/**
 * Порт сессии и действия чек-листа на настоящем `Y.Doc` и настоящей SQLite
 * (E9-S2, AC1–AC5; AD-5, AD-27, AD-34, AD-38, AD-43, AD-50).
 *
 * Почему так, а не через рендер. Рендерера в закреплённом стеке нет
 * (`react-test-renderer`/`@testing-library/react-native` отсутствуют), поэтому
 * доказательство — та же композиция, что вызывает хук: `createChecklistEditor`
 * поверх порта `readChecklistDocument()` контроллера открытой заметки. Хук —
 * `useMemo` над этой функцией, поэтому проверено ровно то, что работает.
 *
 * Что доказывается:
 * - строки в порядке документа, пустой текст остаётся строкой, `checked` — из ридера;
 * - добавление: один пункт (новый ULID, пустой `Y.Text`, `checked = false`) и одна
 *   строка `yjs_updates`;
 * - правка текста: тот же `Y.Map`/`Y.Text`, `id`/`checked`/порядок прежние, diff
 *   без удаления (префикс и суффикс не переписываются), `notes.title` не пишется;
 * - удаление: ровно один пункт, порядок сохранён, `acked = 0`, удалённый `id` не
 *   возвращается на документе, собранном `snapshot + tail`;
 * - `schemaVersion = 2`: правка выключена, ноль строк, ноль кадров, документ
 *   байт-в-байт прежний;
 * - документ вне v1: типизированный отказ чтения кодом как есть и read-only;
 * - закрытая сессия: отказ до записи.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { PROTOCOL_LIMITS } from '@/protocol/limits';
import {
  DOCUMENT_SCHEMA_VERSION,
  commitChecklistMutation,
  insertItem,
  readChecklistItemsWithChecked,
  resetFenceForTests,
  setTitleWriter,
  type TitleWriter,
} from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  createNoteSession,
  type NoteSessionChecklistDocument,
  type NoteSessionController,
  type NoteSessionDeps,
  type NoteSessionNote,
} from '../noteSession';
import { createChecklistEditor } from '../useChecklistEditor';

const NOTE_ID = 'note-e9-s2';
const WORKSPACE_ID = 'workspace-e9-s2';
const GENERATION = 3;
const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';

const NOTE: NoteSessionNote = { noteId: NOTE_ID, noteType: 'CHECKLIST', generation: GENERATION };

/** Заглушка писателя заголовка: планирование без таймера и без записи. */
function inertTitleWriter(): TitleWriter {
  return {
    schedule: () => undefined,
    flush: async () => undefined,
    dispose: () => undefined,
  };
}

/*
 * С E9-S4 дверь передаёт документ в `commitLocalUpdate`, и тот планирует пересчёт
 * заголовка у общего писателя процесса. В этом файле заголовок — не предмет
 * проверки, а живой таймер 300 мс после закрытия тестовой базы пытался бы писать
 * в уже закрытую строку, поэтому общий писатель подменяется заглушкой.
 */
beforeEach(() => {
  setTitleWriter(inertTitleWriter());
});

afterEach(() => {
  setTitleWriter(null);
});

/** Документ `CHECKLIST` схемы v1. */
function checklistDocument(): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
  meta.set('noteType', 'CHECKLIST');
  doc.getText('title');
  doc.getArray('items');

  return doc;
}

/** Документ с пунктами, записанными писателем S1. */
function documentWithItems(items: readonly { id: string; text: string; checked?: boolean }[]): Y.Doc {
  const doc = checklistDocument();

  doc.transact(() => {
    for (const item of items) {
      insertItem(doc.getArray<unknown>('items'), item);
    }
  });

  return doc;
}

function documentBytes(doc: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(doc);
}

interface Harness {
  readonly controller: NoteSessionController;
  readonly db: Db;
  readonly doc: Y.Doc;
  readonly sends: Uint8Array[];
  readonly port: () => NoteSessionChecklistDocument;
  /**
   * Сколько чужих клиентов видит «движок» в следующий раз (E10-S3).
   *
   * Меняется без пересоздания сессии: снимок awareness читается портом в момент
   * двери, поэтому тест проверяет именно сигнал, а не сохранённый флаг.
   */
  setPeers(peers: number): void;
  /**
   * Доставляет входящий апдейт так, как это сделал бы движок (E10-S4).
   *
   * Байты — маркер: `receiveUpdate` подменён портом теста, а проверяется исход
   * отказа и его следствия в сессии, документе и базе.
   */
  emitRemote(): Promise<void>;
  /**
   * Доставляет число чужих клиентов так, как это сделал бы движок (E10-S4).
   *
   * Обновляет и снимок `getAwareness()`: «клиент ушёл» приходит одним событием, и
   * сессия обязана снять коллизию тем же сигналом (AC6).
   */
  emitPeers(peers: number): void;
}

interface HarnessOptions {
  readonly doc?: Y.Doc;
  readonly noteType?: string;
  /** Что отвечает `sendUpdate`; по умолчанию кадр принят. */
  readonly sendResult?: () => boolean;
  /** Вид подтверждённого расписания (E9-S3): `null` по умолчанию — его нет. */
  readonly scheduleKind?: string | null;
  /** Сколько чужих клиентов видит снимок awareness (E10-S3): по умолчанию 0. */
  readonly peers?: number;
  /**
   * Исход приёма входящего апдейта (E10-S4): по умолчанию `undefined` — сессия
   * ничего не публикует, поведение E9.
   */
  readonly receiveResult?: () => unknown;
}

async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const db = await openTestDatabase();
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

  const doc = options.doc ?? checklistDocument();
  const sends: Uint8Array[] = [];
  // Снимок «чужих клиентов»: ровно то, что отдаёт `handle.getAwareness()` движка
  // (E10-S3). Своего клиента в снимке нет по определению (E10-S2).
  let peers = options.peers ?? 0;
  // Порт входящего апдейта: тест доставляет кадр так, как это сделал бы движок,
  // и подменяет только исход приёма (E10-S4).
  let deliver: ((bytes: Uint8Array, meta: { kind: 'update'; generation: number }) => void) | null =
    null;
  let deliverPeers: ((peers: number) => void) | null = null;
  const note = {
    ...NOTE,
    noteType: options.noteType ?? 'CHECKLIST',
    scheduleKind: options.scheduleKind ?? null,
  };

  const deps: NoteSessionDeps = {
    readNote: async () => note,
    readAvailability: async () => ({ state: 'loaded', reason: null }),
    openDocument: async () => doc,
    receiveUpdate: async () => options.receiveResult?.() ?? undefined,
    recordDurableStateVector: () => undefined,
    commitLocalUpdate: async () => ({ seq: 1, sent: false }),
    // Настоящая дверь записи: та же, что в приложении, с тестовой базой.
    commitChecklistMutation: (input) =>
      commitChecklistMutation(input, { openDatabase: async () => ({ driver: db.driver }) }),
    realtime: {
      open: (input) => {
        deliver = input.onUpdate;

        return {
          userId: input.userId,
          noteId: input.noteId,
          epoch: input.getEpoch(),
          generation: GENERATION,
          getStatus: () => ({ status: 'connected', attempt: 0, nextDelayMs: null, lastError: null }),
          subscribeStatus: () => () => undefined,
          statusListenerCount: 0,
          getAwareness: () =>
            new Map(
              Array.from({ length: peers }, (_, index) => [
                index + 1,
                { clock: 1, state: {} as Readonly<Record<string, unknown>> },
              ] as const),
            ),
          // E10-S2: новый метод интерфейса RealtimeHandle; заглушка обязана его
          // реализовать — иначе TypeScript не примет handle.
          subscribeAwareness: (listener) => {
            deliverPeers = listener;

            return () => undefined;
          },
          sendUpdate: (update: Uint8Array) => {
            sends.push(update);

            return options.sendResult?.() ?? true;
          },
        };
      },
      close: () => undefined,
    },
    ticketProvider: {
      request: async () => ({
        socketUrl: 'wss://realtime.test/v1/realtime?ticket=test',
        noteGeneration: GENERATION,
      }),
    },
    getEpoch: () => 1,
    setOpenNoteId: () => undefined,
  };

  const controller = createNoteSession(deps);

  await controller.activate({
    userId: 'u1',
    noteId: NOTE_ID,
    epoch: 1,
    sessionState: 'AUTHENTICATED',
  });

  return {
    controller,
    db,
    doc,
    sends,
    setPeers(next: number) {
      peers = next;
    },
    async emitRemote() {
      deliver?.(new Uint8Array([1]), { kind: 'update', generation: GENERATION });
      await controller.settle();
    },
    emitPeers(next: number) {
      peers = next;
      deliverPeers?.(next);
    },
    port: () => {
      const port = controller.readChecklistDocument();

      if (port === null) throw new Error('checklist port is missing');

      return port;
    },
  };
}

/** Метаданные строк хвоста: без байтов, поэтому достаточно одного `SELECT`. */
interface TailMeta {
  readonly seq: number;
  readonly acked: number;
  readonly quarantined: number;
}

async function tailRows(db: Db): Promise<readonly TailMeta[]> {
  return db.driver.getAll<TailMeta>(
    'SELECT seq, acked, quarantined FROM yjs_updates ORDER BY seq ASC',
  );
}

function liveIds(doc: Y.Doc): readonly string[] {
  return readChecklistItemsWithChecked(doc).map((item) => item.id);
}

describe('E9-S2: порт чек-листа (AC1)', () => {
  let harness: Harness | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    harness?.controller.dispose();
    await harness?.db.close();
    harness = undefined;
  });

  it('отдаёт строки в порядке документа, включая пустой текст и `checked`', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб' },
        { id: ITEM_B, text: '', checked: true },
        { id: ITEM_C, text: 'молоко' },
      ]),
    });

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    expect(editor.state.kind).toBe('items');
    expect(editor.state.rows.map((row) => row.id)).toEqual([ITEM_A, ITEM_B, ITEM_C]);
    expect(editor.state.rows[1]?.text).toBe('');
    expect(editor.state.rows[1]?.checked).toBe(true);
    expect(editor.state.counts).toEqual({ items: 3, checked: 1 });
  });

  it('пустой документ — состояние «добавить», а не отказ', async () => {
    harness = await createHarness();

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    expect(editor.state.kind).toBe('items');
    expect(editor.state.empty).toBe(true);
    expect(editor.state.canAdd).toBe(true);
  });

  it('для TEXT-заметки порта нет, а модель — unavailable, а не пустой список', async () => {
    harness = await createHarness({ noteType: 'TEXT' });

    expect(harness.controller.readChecklistDocument()).toBeNull();

    const editor = createChecklistEditor(null, 'TEXT');

    expect(editor.state.kind).toBe('unavailable');
    expect(editor.state.canAdd).toBe(false);
  });
});

describe('E9-S2: добавление пункта (AC2)', () => {
  let harness: Harness | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    harness?.controller.dispose();
    await harness?.db.close();
    harness = undefined;
  });

  it('одно действие — один пункт в конце и одна строка `yjs_updates`', async () => {
    harness = await createHarness({
      doc: documentWithItems([{ id: ITEM_A, text: 'хлеб' }]),
    });

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');
    const result = await editor.addItem();

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.itemCount).toBe(2);
    expect(result.seq).not.toBeNull();
    expect(result.sent).toBe(true);
    expect(harness.sends).toHaveLength(1);

    const rows = await tailRows(harness.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.acked).toBe(0);

    const items = readChecklistItemsWithChecked(harness.doc);
    const added = items.at(-1);

    expect(items.map((item) => item.id)).toEqual([ITEM_A, added?.id]);
    // Новый ULID, пустой `Y.Text`, `checked = false`: контрактная форма пункта.
    expect(added?.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(added?.id).not.toBe(ITEM_A);
    expect(added?.text).toBe('');
    expect(added?.checked).toBe(false);
  });

  it('два нажатия дают два пункта с разными `id` и две строки', async () => {
    harness = await createHarness();
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    const first = await editor.addItem();
    const second = await editor.addItem();

    expect(first.ok && second.ok).toBe(true);

    const items = readChecklistItemsWithChecked(harness.doc);

    expect(items).toHaveLength(2);
    expect(new Set(items.map((item) => item.id)).size).toBe(2);
    expect(await tailRows(harness.db)).toHaveLength(2);
  });

  it('без сети пункт добавляется, а строка ждёт соединения (`acked = 0`)', async () => {
    harness = await createHarness({ sendResult: () => false });

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');
    const result = await editor.addItem();

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.sent).toBe(false);

    const rows = await tailRows(harness.db);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.acked).toBe(0);
    expect(readChecklistItemsWithChecked(harness.doc)).toHaveLength(1);
  });
});

describe('E9-S2: правка текста пункта (AC3)', () => {
  let harness: Harness | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    harness?.controller.dispose();
    await harness?.db.close();
    harness = undefined;
  });

  it('не пересоздаёт пункт: тот же `Y.Map`/`Y.Text`, `id`/`checked`/порядок прежние', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'abc', checked: true },
        { id: ITEM_B, text: 'второй' },
      ]),
    });

    const array = harness.doc.getArray<unknown>('items');
    const itemBefore = array.get(0) as Y.Map<unknown>;
    const textBefore = itemBefore.get('text') as Y.Text;
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    const result = await editor.setItemText(ITEM_A, 'abXc');

    expect(result.ok).toBe(true);

    const itemAfter = array.get(0) as Y.Map<unknown>;
    const textAfter = itemAfter.get('text') as Y.Text;

    // Идентичность объектов — прямое требование AC3.
    expect(itemAfter).toBe(itemBefore);
    expect(textAfter).toBe(textBefore);
    expect(textAfter.toString()).toBe('abXc');
    expect(itemAfter.get('id')).toBe(ITEM_A);
    expect(itemAfter.get('checked')).toBe(true);
    expect(array.length).toBe(2);
    expect(await tailRows(harness.db)).toHaveLength(1);
  });

  it('правка одного символа — вставка без удаления: префикс и суффикс целы', async () => {
    harness = await createHarness({ doc: documentWithItems([{ id: ITEM_A, text: 'abc' }]) });
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');
    const vector = Y.encodeStateVector(harness.doc);

    await editor.setItemText(ITEM_A, 'abXc');

    // Апдейт, который дверь записала и отправила, — это и есть разница состояний.
    const update = Y.encodeStateAsUpdate(harness.doc, vector);
    const decoded = Y.decodeUpdate(update);

    // Ни одного удаления: текст не переписан целиком, вставлен один символ.
    expect(decoded.ds.clients.size).toBe(0);
    expect(readChecklistItemsWithChecked(harness.doc)[0]?.text).toBe('abXc');
    expect(await tailRows(harness.db)).toHaveLength(1);
  });

  it('пустой текст не удаляет пункт и не пишет `notes.title`', async () => {
    harness = await createHarness({ doc: documentWithItems([{ id: ITEM_A, text: 'хлеб' }]) });
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    await editor.setItemText(ITEM_A, '');

    const items = readChecklistItemsWithChecked(harness.doc);

    expect(items).toHaveLength(1);
    expect(items[0]?.text).toBe('');
    expect(await tailRows(harness.db)).toHaveLength(1);

    // Заголовок чек-листа — предмет S4: экран его не пишет (AD-26).
    const rows = await harness.db.driver.getAll<{ title: string | null }>(
      'SELECT title FROM notes WHERE id = ?',
      [NOTE_ID],
    );

    expect(rows[0]?.title).toBeNull();
  });

  it('правка в то же значение не пишет строку и не создаёт кадр', async () => {
    harness = await createHarness({ doc: documentWithItems([{ id: ITEM_A, text: 'abc' }]) });
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    const result = await editor.setItemText(ITEM_A, 'abc');

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.seq).toBeNull();
    expect(result.bytes).toBe(0);
    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);
  });
});

describe('E9-S2: удаление пункта (AC4)', () => {
  let harness: Harness | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    harness?.controller.dispose();
    await harness?.db.close();
    harness = undefined;
  });

  it('исчезает ровно один пункт, порядок остальных и `id` сохранены', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'первый' },
        { id: ITEM_B, text: 'второй' },
        { id: ITEM_C, text: 'третий' },
      ]),
    });

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');
    const result = await editor.removeItem(ITEM_B);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.itemCount).toBe(2);
    expect(liveIds(harness.doc)).toEqual([ITEM_A, ITEM_C]);

    const rows = await tailRows(harness.db);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.acked).toBe(0);
    expect(result.sent).toBe(true);
  });

  it('удалённый `id` не возвращается на документе, собранном `snapshot + tail`', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'первый' },
        { id: ITEM_B, text: 'второй' },
      ]),
    });

    // Снимок до правок — как `yjs_snapshot` на диске.
    const snapshot = documentBytes(harness.doc);
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    const vectorBeforeDelete = Y.encodeStateVector(harness.doc);
    await editor.removeItem(ITEM_B);
    const deleteUpdate = Y.encodeStateAsUpdate(harness.doc, vectorBeforeDelete);

    const vectorBeforeAdd = Y.encodeStateVector(harness.doc);
    await editor.addItem();
    const addUpdate = Y.encodeStateAsUpdate(harness.doc, vectorBeforeAdd);

    // Хвост — те же две строки, что записала дверь (по одной на действие).
    expect(await tailRows(harness.db)).toHaveLength(2);

    const rebuilt = new Y.Doc();

    Y.applyUpdate(rebuilt, snapshot);
    Y.applyUpdate(rebuilt, deleteUpdate);
    Y.applyUpdate(rebuilt, addUpdate);

    const ids = liveIds(rebuilt);

    expect(ids).not.toContain(ITEM_B);
    expect(ids).toContain(ITEM_A);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    rebuilt.destroy();
  });
});

describe('E9-S2: read-only и отказы (AC5)', () => {
  let harness: Harness | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    harness?.controller.dispose();
    await harness?.db.close();
    harness = undefined;
  });

  it('`schemaVersion = 2`: правка выключена, 0 строк, 0 кадров, документ прежний', async () => {
    const doc = documentWithItems([{ id: ITEM_A, text: 'хлеб' }]);
    doc.getMap('meta').set('schemaVersion', 2);
    harness = await createHarness({ doc });

    const before = documentBytes(doc);
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    expect(editor.state.editable).toBe(false);
    expect(editor.state.readOnlyReason).toBe('SCHEMA_UNSUPPORTED');
    expect(editor.state.canAdd).toBe(false);
    expect(editor.state.canEditText).toBe(false);
    expect(editor.state.canRemove).toBe(false);

    for (const action of [
      () => editor.addItem(),
      () => editor.setItemText(ITEM_A, 'другое'),
      () => editor.removeItem(ITEM_A),
    ]) {
      const result = await action();

      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('SCHEMA_UNSUPPORTED');
    }

    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);
    expect(documentBytes(doc)).toEqual(before);
  });

  it('документ вне v1: отказ чтения кодом как есть, правка не пишет', async () => {
    // Строковый `text` — документ вне схемы v1 (S1, AR1).
    const doc = checklistDocument();
    const item = new Y.Map<unknown>();
    item.set('id', ITEM_A);
    item.set('text', 'строка вместо Y.Text');
    item.set('checked', false);
    doc.getArray('items').push([item]);
    harness = await createHarness({ doc });

    const before = documentBytes(doc);
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    expect(editor.state.kind).toBe('refused');
    expect(editor.state.refusalCode).toBe('CHECKLIST_UNSUPPORTED_TEXT');
    expect(editor.state.refusalText).toBe('CHECKLIST_UNSUPPORTED_TEXT');
    expect(editor.state.canAdd).toBe(false);

    const result = await editor.addItem();

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CHECKLIST_UNSUPPORTED_TEXT');

    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);
    expect(documentBytes(doc)).toEqual(before);
  });

  it('предел документа: отказ `DOCUMENT_TOO_LARGE` без строки и кадра', async () => {
    harness = await createHarness();
    const port = harness.port();
    const editor = createChecklistEditor(port, 'CHECKLIST');
    const limit = PROTOCOL_LIMITS.maxEncodedDocumentBytes;

    // Мутация, раздувающая документ сверх предела: много пунктов с текстом.
    const result = await port.applyChecklistMutation((items) => {
      for (let index = 0; index < 2000; index += 1) {
        insertItem(items, { text: 'x'.repeat(400) });
      }
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('DOCUMENT_TOO_LARGE');
      expect(result.limitBytes).toBe(limit);
    }

    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);
    expect(readChecklistItemsWithChecked(harness.doc)).toHaveLength(0);
    expect(editor.state.empty).toBe(true);
  });

  it('закрытая сессия: отказ до записи', async () => {
    harness = await createHarness();
    const port = harness.port();

    harness.controller.deactivate();

    const result = await port.applyChecklistMutation((items) => {
      insertItem(items, { text: 'после закрытия' });
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('SESSION_CLOSED');

    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);
  });

  it('правка, ждавшая очереди, после закрытия сессии не применяется', async () => {
    harness = await createHarness();
    const port = harness.port();

    // Обе правки встают в очередь до закрытия, но исполняются после: гейт
    // перепроверяется в очереди, иначе вторая писала бы в уничтоженный документ.
    const first = port.applyChecklistMutation((items) => {
      insertItem(items, { text: 'первая' });
    });
    const second = port.applyChecklistMutation((items) => {
      insertItem(items, { text: 'вторая' });
    });

    harness.controller.deactivate();

    const results = await Promise.all([first, second]);

    for (const result of results) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('SESSION_CLOSED');
    }

    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);
  });
});

/*
 * E9-S3: перестановка и `checked` с одним авторитетом (AC1–AC4; AD-4, AD-20,
 * AD-49). Проверяется та же композиция, что вызывает экран: модель поверх порта
 * сессии, настоящая дверь записи, настоящая SQLite.
 */
describe('E9-S3: перестановка пунктов (AC1, AC2)', () => {
  let harness: Harness | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    harness?.controller.dispose();
    await harness?.db.close();
    harness = undefined;
  });

  it('меняет порядок, сохраняет набор `id`, тексты и `checked`, одну строку хвоста', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб', checked: true },
        { id: ITEM_B, text: 'молоко' },
        { id: ITEM_C, text: 'сыр' },
      ]),
    });

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    expect(editor.state.rows.map((row) => row.id)).toEqual([ITEM_A, ITEM_B, ITEM_C]);
    // Первый не поднимается, последний не опускается — решение модели (AC5).
    expect(editor.state.rows[0]?.canMoveUp).toBe(false);
    expect(editor.state.rows[0]?.canMoveDown).toBe(true);
    expect(editor.state.rows[2]?.canMoveDown).toBe(false);

    const result = await editor.moveUp(ITEM_B);

    expect(result.ok).toBe(true);

    const items = readChecklistItemsWithChecked(harness.doc);

    expect(items).toEqual([
      { id: ITEM_B, text: 'молоко', checked: false },
      { id: ITEM_A, text: 'хлеб', checked: true },
      { id: ITEM_C, text: 'сыр', checked: false },
    ]);
    // Живых пунктов столько же, id не переиспользованы (AC2).
    expect(new Set(items.map((item) => item.id)).size).toBe(3);
    expect(await tailRows(harness.db)).toHaveLength(1);
    expect(harness.sends).toHaveLength(1);

    const after = readChecklistItemsWithChecked(harness.doc);

    expect(after.map((item) => item.id)).toEqual([ITEM_B, ITEM_A, ITEM_C]);
  });

  it('за границы: типизированный отказ без строки, кадра и изменения документа', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб' },
        { id: ITEM_B, text: 'молоко' },
      ]),
    });

    const before = documentBytes(harness.doc);
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    const up = await editor.moveUp(ITEM_A);
    const down = await editor.moveDown(ITEM_B);

    for (const result of [up, down]) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('CHECKLIST_MOVE_OUT_OF_BOUNDS');
    }

    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);
    expect(documentBytes(harness.doc)).toEqual(before);
  });

  it('неизвестный `itemId`: за границы не ходим, документ не меняется', async () => {
    harness = await createHarness({
      doc: documentWithItems([{ id: ITEM_A, text: 'хлеб' }]),
    });

    const before = documentBytes(harness.doc);
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    const result = await editor.moveDown(ITEM_C);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('CHECKLIST_UNSUPPORTED_ITEM');

    expect(documentBytes(harness.doc)).toEqual(before);
    expect(await tailRows(harness.db)).toHaveLength(0);
  });

  it('две живые пункта с одним `id` после слияния: отказ чтения и read-only', async () => {
    // Слияние двух перестановок одного пункта может дать дубликат `id` — документ
    // отвергается целиком, а не «первый победил» (AC2, Приложение A нарезки).
    const doc = checklistDocument();

    doc.transact(() => {
      const first = new Y.Map<unknown>();
      first.set('id', ITEM_A);
      first.set('text', new Y.Text());
      first.set('checked', false);
      const second = new Y.Map<unknown>();
      second.set('id', ITEM_A);
      second.set('text', new Y.Text());
      second.set('checked', false);
      doc.getArray('items').push([first, second]);
    });

    harness = await createHarness({ doc });

    const before = documentBytes(doc);
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');

    expect(editor.state.kind).toBe('refused');
    expect(editor.state.refusalCode).toBe('CHECKLIST_DUPLICATE_ITEM_ID');
    expect(editor.state.canAdd).toBe(false);
    expect(editor.state.canEditText).toBe(false);
    expect(editor.state.canRemove).toBe(false);
    expect(editor.state.canToggle).toBe(false);

    const result = await editor.moveUp(ITEM_A);

    expect(result.ok).toBe(false);
    // Строк нет — модель отвечает «такого пункта нет», а сам отказ документа
    // виден экрану кодом чтения выше: `CHECKLIST_DUPLICATE_ITEM_ID`.
    if (!result.ok) expect(result.code).toBe('CHECKLIST_UNSUPPORTED_ITEM');

    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(documentBytes(doc)).toEqual(before);
  });
});

describe('E9-S3: `checked` с одним авторитетом (AC3, AC4)', () => {
  let harness: Harness | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    harness?.controller.dispose();
    await harness?.db.close();
    harness = undefined;
  });

  it('документный режим: `checked` в документе, без строк outbox и occurrences', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб' },
        { id: ITEM_B, text: 'молоко' },
      ]),
    });

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST', 'document');

    expect(editor.state.checkMode).toBe('document');
    expect(editor.state.canToggle).toBe(true);
    expect(editor.state.rows[0]?.nextChecked).toBe(true);

    const result = await editor.setItemChecked(ITEM_A, true);

    expect(result.ok).toBe(true);

    const items = readChecklistItemsWithChecked(harness.doc);

    expect(items.find((item) => item.id === ITEM_A)?.checked).toBe(true);
    expect(items.find((item) => item.id === ITEM_A)?.text).toBe('хлеб');
    expect(await tailRows(harness.db)).toHaveLength(1);

    // Ни команды, ни overlay-строки: отметка — контент, а не `PATCH_OCCURRENCE`.
    const outbox = await harness.db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM outbox',
    );
    const occurrences = await harness.db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM occurrences',
    );

    expect(outbox[0]?.total).toBe(0);
    expect(occurrences[0]?.total).toBe(0);
  });

  it('overlay-режим: документный `checked` не читается и документ не пишется', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб', checked: true },
        { id: ITEM_B, text: 'молоко' },
      ]),
      scheduleKind: 'RECURRING',
    });

    const port = harness.port();
    const before = documentBytes(harness.doc);
    const editor = createChecklistEditor(port, 'CHECKLIST', 'overlay');

    expect(port.scheduleKind).toBe('RECURRING');
    expect(editor.state.checkMode).toBe('overlay');
    // Авторитет — overlay дня: документное `checked` не показывается (AD-20).
    expect(editor.state.rows.map((row) => row.checked)).toEqual([false, false]);
    // Переключатель недоступен: экран заметки не имеет выбранного дня.
    expect(editor.state.canToggle).toBe(false);
    // Перестановка — правка документа и в overlay-режиме остаётся доступной.
    expect(editor.state.rows[0]?.canMoveDown).toBe(true);

    const moved = await editor.moveDown(ITEM_A);

    expect(moved.ok).toBe(true);
    expect(readChecklistItemsWithChecked(harness.doc).map((item) => item.id)).toEqual([
      ITEM_B,
      ITEM_A,
    ]);
    expect(documentBytes(harness.doc)).not.toEqual(before);
    // Ни одной команды overlay: `PATCH_OCCURRENCE` ставит экран расписания (E7-S7).
    const outbox = await harness.db.driver.getAll<{ total: number }>(
      'SELECT COUNT(*) AS total FROM outbox',
    );

    expect(outbox[0]?.total).toBe(0);
  });

  it('вид расписания приходит из подтверждённого ответа проекции', async () => {
    harness = await createHarness({ scheduleKind: 'ONE_TIME' });

    expect(harness.port().scheduleKind).toBe('ONE_TIME');

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST', 'document');

    expect(editor.state.checkMode).toBe('document');
    expect(editor.state.canToggle).toBe(true);
  });

  it('режим вне контракта: `checked` документа не читается и переключатель выключен', async () => {
    harness = await createHarness({
      doc: documentWithItems([{ id: ITEM_A, text: 'хлеб', checked: true }]),
      scheduleKind: 'UNKNOWN',
    });

    const port = harness.port();
    const before = documentBytes(harness.doc);
    const editor = createChecklistEditor(port, 'CHECKLIST', 'unsupported');

    expect(port.scheduleKind).toBe('UNKNOWN');
    expect(editor.state.checkMode).toBe('unsupported');
    // Документное `checked` в неизвестном режиме — не авторитет (AD-38, AD-20).
    expect(editor.state.rows.map((row) => row.checked)).toEqual([false]);
    expect(editor.state.canToggle).toBe(false);
    expect(documentBytes(harness.doc)).toEqual(before);
    expect(await tailRows(harness.db)).toHaveLength(0);
  });
});

describe('E10-S3: guard перестановки на порту (AC2, AC3, AC6)', () => {
  let harness: Harness | undefined;

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    harness?.controller.dispose();
    await harness?.db.close();
    harness = undefined;
  });

  it('при одном чужом клиенте: отказ без строки, кадра и изменения документа', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб' },
        { id: ITEM_B, text: 'молоко' },
        { id: ITEM_C, text: 'сыр' },
      ]),
    });

    // Сосед появился уже после того, как модель посчитала доступность: guard
    // обязан сработать в двери, а не только на кнопке (AC3).
    const editor = createChecklistEditor(harness.port(), 'CHECKLIST', 'document', false, 0);
    const before = documentBytes(harness.doc);

    harness.setPeers(1);

    const result = await editor.moveUp(ITEM_B);

    expect(result).toEqual({ ok: false, code: 'REORDER_BLOCKED_PEER' });
    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);
    expect(documentBytes(harness.doc)).toEqual(before);
    expect(liveIds(harness.doc)).toEqual([ITEM_A, ITEM_B, ITEM_C]);
  });

  it('модель при одном клиенте: перестановка выключена, остальные действия — прежние', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб' },
        { id: ITEM_B, text: 'молоко' },
      ]),
      peers: 1,
    });

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST', 'document', false, 1);

    expect(editor.state.rows.every((row) => !row.canMoveUp && !row.canMoveDown)).toBe(true);
    expect(editor.state.canReorder).toBe(false);
    expect(editor.state.canAdd).toBe(true);
    expect(editor.state.canEditText).toBe(true);
    expect(editor.state.canRemove).toBe(true);
  });

  it('клиент ушёл — перестановка снова работает без ручного сброса (AC6)', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб' },
        { id: ITEM_B, text: 'молоко' },
      ]),
      peers: 1,
    });

    expect(
      await createChecklistEditor(harness.port(), 'CHECKLIST', 'document', false, 1).moveUp(ITEM_B),
    ).toEqual({ ok: false, code: 'REORDER_BLOCKED_PEER' });

    // Сигнал снялся: следующий расчёт видит ноль клиентов и дверь пропускает.
    harness.setPeers(0);

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST', 'document', false, 0);
    const result = await editor.moveUp(ITEM_B);

    expect(result.ok).toBe(true);
    expect(liveIds(harness.doc)).toEqual([ITEM_B, ITEM_A]);
    expect(await tailRows(harness.db)).toHaveLength(1);
    expect(harness.sends).toHaveLength(1);
  });

  it('порт перестановки один, и общий порт правок остался прежним (AC5)', async () => {
    harness = await createHarness({ doc: documentWithItems([{ id: ITEM_A, text: 'хлеб' }]) });

    const port = harness.port();

    expect(typeof port.reorderChecklistItem).toBe('function');
    expect(typeof port.applyChecklistMutation).toBe('function');

    // Добавление идёт общим портом и по-прежнему пишет одну строку.
    const added = await port.applyChecklistMutation((items) => {
      insertItem(items, { text: 'молоко' });
    });

    expect(added.ok).toBe(true);
    expect(await tailRows(harness.db)).toHaveLength(1);
    expect(liveIds(harness.doc)).toHaveLength(2);
  });

  it('закрытая сессия отвергает перестановку до записи (AD-36)', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб' },
        { id: ITEM_B, text: 'молоко' },
      ]),
    });

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST');
    const before = documentBytes(harness.doc);

    harness.controller.dispose();

    const result = await editor.moveUp(ITEM_B);

    expect(result).toEqual({ ok: false, code: 'SESSION_CLOSED' });
    expect(harness.sends).toHaveLength(0);
    expect(documentBytes(harness.doc)).toEqual(before);
  });
});

/*
 * Коллизия входящего апдейта на порту (E10-S4, AC4, AC5; AD-27, AD-38, AD-43).
 *
 * Документ клиента валиден — отвергнут чужой апдейт. Поэтому проверяется, что
 * экран read-only, но строки видны, а обе правки отвергаются кодом коллизии до
 * двери: ни строки `yjs_updates`, ни кадра, ни байта изменения.
 */
describe('E10-S4: коллизия входящего апдейта на порту (AC4, AC5)', () => {
  let harness: Harness | undefined;

  /** Отказ по форме так, как его отдаёт `receiveRemoteUpdate` (AD-38). */
  function schemaRefusal(code = 'CHECKLIST_DUPLICATE_ITEM_ID') {
    return {
      applied: false as const,
      rejected: true as const,
      reason: 'DOCUMENT_SCHEMA_INVALID' as const,
      code,
    };
  }

  beforeEach(() => {
    resetFenceForTests();
  });

  afterEach(async () => {
    resetFenceForTests();
    harness?.controller.dispose();
    await harness?.db.close();
    harness = undefined;
  });

  it('отказ по форме: экран read-only, строки видимы, правка и перестановка без следа', async () => {
    harness = await createHarness({
      doc: documentWithItems([
        { id: ITEM_A, text: 'хлеб' },
        { id: ITEM_B, text: 'молоко' },
      ]),
      receiveResult: () => schemaRefusal(),
    });

    await harness.emitRemote();

    const collision = harness.controller.getView().checklistCollisionCode;

    expect(collision).toBe('CHECKLIST_DUPLICATE_ITEM_ID');

    const editor = createChecklistEditor(harness.port(), 'CHECKLIST', 'document', false, 0, collision);

    // Строки остаются в порядке документа: read-only не значит «пусто».
    expect(editor.state.kind).toBe('items');
    expect(editor.state.rows.map((row) => row.id)).toEqual([ITEM_A, ITEM_B]);
    expect(editor.state.empty).toBe(false);
    expect(editor.state.canAdd).toBe(false);
    expect(editor.state.canEditText).toBe(false);
    expect(editor.state.canRemove).toBe(false);
    expect(editor.state.canToggle).toBe(false);
    expect(editor.state.canReorder).toBe(false);
    expect(editor.state.rows.every((row) => !row.canMoveUp && !row.canMoveDown)).toBe(true);

    const before = documentBytes(harness.doc);

    // Одна ветка на все правки: код коллизии, а не «документ вне схемы».
    expect(await editor.addItem()).toEqual({ ok: false, code: 'CHECKLIST_DUPLICATE_ITEM_ID' });
    expect(await editor.setItemText(ITEM_A, 'другой')).toEqual({
      ok: false,
      code: 'CHECKLIST_DUPLICATE_ITEM_ID',
    });
    expect(await editor.removeItem(ITEM_B)).toEqual({
      ok: false,
      code: 'CHECKLIST_DUPLICATE_ITEM_ID',
    });
    expect(await editor.moveUp(ITEM_B)).toEqual({
      ok: false,
      code: 'CHECKLIST_DUPLICATE_ITEM_ID',
    });

    // Следствия отказа: ноль строк, ноль кадров, документ байт-в-байт прежний.
    expect(await tailRows(harness.db)).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);
    expect(documentBytes(harness.doc)).toEqual(before);
    expect(liveIds(harness.doc)).toEqual([ITEM_A, ITEM_B]);
    // Коллизия не снимается отказом правки.
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_DUPLICATE_ITEM_ID',
    );
  });

  it('клиент ушёл — коллизия снята, перестановка снова даёт ровно одну строку (AC6)', async () => {
    harness = await createHarness({
      doc: documentWithItems([{ id: ITEM_A, text: 'хлеб' }, { id: ITEM_B, text: 'молоко' }]),
      receiveResult: () => schemaRefusal(),
    });

    await harness.emitRemote();
    // Коллизия публикуется и запирает правку на настоящей двери.
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_DUPLICATE_ITEM_ID',
    );
    expect(
      await createChecklistEditor(harness.port(), 'CHECKLIST', 'document', false, 0, 'CHECKLIST_DUPLICATE_ITEM_ID').moveUp(ITEM_B),
    ).toEqual({ ok: false, code: 'CHECKLIST_DUPLICATE_ITEM_ID' });

    // Второго клиента больше не видно: сигнал пуст — коллизия снимается, и та же
    // перестановка проходит одной строкой и одним кадром.
    harness.emitPeers(0);
    expect(harness.controller.getView().checklistCollisionCode).toBeNull();

    const editor = createChecklistEditor(
      harness.port(),
      'CHECKLIST',
      'document',
      false,
      0,
      harness.controller.getView().checklistCollisionCode,
    );

    expect(editor.state.canReorder).toBe(true);

    const moved = await editor.moveUp(ITEM_B);

    expect(moved.ok).toBe(true);
    expect(await tailRows(harness.db)).toHaveLength(1);
    expect(harness.sends).toHaveLength(1);
    expect(liveIds(harness.doc)).toEqual([ITEM_B, ITEM_A]);
  });

  it('чистый входящий апдейт снимает коллизию, правка снова даёт строку (AC6)', async () => {
    let next: unknown = schemaRefusal();
    harness = await createHarness({
      doc: documentWithItems([{ id: ITEM_A, text: 'хлеб' }, { id: ITEM_B, text: 'молоко' }]),
      receiveResult: () => next,
    });

    await harness.emitRemote();
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_DUPLICATE_ITEM_ID',
    );

    next = { applied: true, seq: 1 };
    await harness.emitRemote();
    expect(harness.controller.getView().checklistCollisionCode).toBeNull();

    const editor = createChecklistEditor(
      harness.port(),
      'CHECKLIST',
      'document',
      false,
      0,
      harness.controller.getView().checklistCollisionCode,
    );

    expect(editor.state.canAdd).toBe(true);

    const added = await editor.addItem();

    expect(added.ok).toBe(true);
    expect(await tailRows(harness.db)).toHaveLength(1);
    expect(harness.sends).toHaveLength(1);
    expect(liveIds(harness.doc)).toHaveLength(3);
  });
});

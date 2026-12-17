/**
 * Офлайн, предел, read-only, `epoch`/fence и чужое поколение на **порту** открытой
 * заметки (E9-S5, AC3, AC4; AD-5, AD-32, AD-35, AD-36, AD-43, AD-55).
 *
 * Почему здесь, а не в срезе. Проверяются сразу три слоя, которые в продукте
 * соединены: контроллер открытой заметки, единственная дверь записи пунктов
 * (контентный слой) и настоящая SQLite. Рендерера и сети в стеке нет, поэтому
 * доказательство — те же вызовы, что делает экран: `readChecklistDocument()` →
 * `applyChecklistMutation()` → строка `yjs_updates`/кадр.
 *
 * Что доказывается:
 * - предел документа (524 288 из `PROTOCOL_LIMITS`) — существующий отказ
 *   `DOCUMENT_TOO_LARGE` с `limitBytes`: ни строки, ни кадра, документ
 *   байт-в-байт прежний, а причина доходит до **существующей** полоски
 *   (`view.documentLimit`);
 * - 100 КиБ текста в пунктах правку не пересчитывают и не запрещают;
 * - неизвестная `schemaVersion` — read-only: ноль строк, ноль кадров, документ
 *   прежний, экран получает `SCHEMA_UNSUPPORTED`;
 * - смена `epoch` и отозванный доступ — отказ **до** записи и до кадра (AD-32,
 *   AD-36);
 * - кадр чужого поколения не применяется и не персистится как применённый
 *   (AD-35): он остаётся карантинной строкой, документ не меняется.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { PROTOCOL_LIMITS } from '@/protocol/limits';
import { encodeSyncUpdate } from '@/protocol/sync';
import {
  DOCUMENT_SCHEMA_VERSION,
  commitChecklistMutation,
  fenceNotes,
  insertItem,
  readChecklistItems,
  receiveRemoteUpdate,
  removeItemById,
  resetFenceForTests,
  setTitleWriter,
  type TitleWriter,
} from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';
import type { OpenRealtimeInput } from '@/shared/lib/realtime';
import { openTestDatabase } from '@/test/database';

import {
  createNoteSession,
  type NoteSessionChecklistDocument,
  type NoteSessionController,
  type NoteSessionDeps,
  type NoteSessionNote,
} from '../../entities/note/model/noteSession';

const NOTE_ID = 'note-e9-s5-limits';
const WORKSPACE_ID = 'workspace-e9-s5-limits';
const GENERATION = 3;

/** Символы Crockford base32: 26-символьный `id` без запрещённых букв. */
const ID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * `id` пункта по номеру: префикс фиксированный, хвост — из алфавита ULID.
 *
 * Генерируется, а не перечисляется: документ у предела содержит десятки пунктов,
 * и список литералов разошёлся бы с их числом.
 */
function itemId(index: number): string {
  const high = ID_ALPHABET[Math.floor(index / ID_ALPHABET.length) % ID_ALPHABET.length];
  const low = ID_ALPHABET[index % ID_ALPHABET.length];

  return `01K8E9J6DGNQ4X2ZH4T7W3C5${high}${low}`;
}

/** Заглушка писателя заголовка: дебаунс не оставляет живых таймеров в тесте. */
function inertTitleWriter(): TitleWriter {
  return {
    schedule: () => undefined,
    flush: async () => undefined,
    dispose: () => undefined,
  };
}

beforeEach(() => {
  resetFenceForTests();
  setTitleWriter(inertTitleWriter());
});

afterEach(() => {
  resetFenceForTests();
  setTitleWriter(null);
});

/** Документ `CHECKLIST` схемы v1 (или явно заданной версии). */
function checklistDocument(schemaVersion: number = DOCUMENT_SCHEMA_VERSION): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');

  meta.set('schemaVersion', schemaVersion);
  meta.set('noteType', 'CHECKLIST');
  doc.getText('title');
  doc.getArray('items');

  return doc;
}

/**
 * Чек-лист с большим текстом в пунктах: `chars` символов суммарно.
 *
 * Текст пишется в `Y.Text` каждого пункта (`insertItem` создаёт элемент по
 * контракту), поэтому документ проходит схему v1 и предел измеряется по
 * настоящему состоянию, а не по «почти документу».
 */
function bigChecklistDocument(chars: number, chunk = 20_000): Y.Doc {
  const doc = checklistDocument();
  const items = doc.getArray<unknown>('items');
  const count = Math.ceil(chars / chunk);

  doc.transact(() => {
    for (let index = 0; index < count; index += 1) {
      insertItem(items, { id: itemId(index), text: '' });

      const item = items.get(items.length - 1) as Y.Map<unknown>;
      const text = item.get('text') as Y.Text;
      const size = Math.min(chunk, chars - index * chunk);

      text.insert(0, 'a'.repeat(size));
    }
  });

  return doc;
}

/** Байты документа: доказательство, что отказ ничего не изменил. */
function documentBytes(doc: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(doc);
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.from(left).equals(Buffer.from(right));
}

function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

interface TailRow {
  readonly seq: number;
  readonly generation: number;
  readonly acked: number;
  readonly quarantined: number;
}

interface Harness {
  readonly controller: NoteSessionController;
  readonly db: Db;
  readonly doc: Y.Doc;
  /** Что фейковый сокет получил через `sendUpdate`. */
  readonly sends: Uint8Array[];
  /** Порт чек-листа; `null` — заметка не чек-лист или документа нет. */
  readonly port: NoteSessionChecklistDocument | null;
  /** Входящий кадр `SYNC` с указанным поколением — как его отдаёт движок. */
  readonly emitUpdate: (bytes: Uint8Array, generation: number) => void;
  readonly rows: () => Promise<readonly TailRow[]>;
  readonly setSendResult: (result: () => boolean) => void;
  readonly setEpoch: (epoch: number) => void;
}

interface HarnessOptions {
  readonly doc?: Y.Doc;
  readonly sendResult?: () => boolean;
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
  let sendResult = options.sendResult ?? (() => true);
  let epoch = 1;
  const ports: OpenRealtimeInput[] = [];

  const note: NoteSessionNote = {
    noteId: NOTE_ID,
    noteType: 'CHECKLIST',
    generation: GENERATION,
  };

  const openDatabase = async () => ({ driver: db.driver });

  const deps: NoteSessionDeps = {
    readNote: async () => note,
    readAvailability: async () => ({ state: 'loaded', reason: null }),
    openDocument: async () => doc,
    // Настоящий приём входящего апдейта: карантин чужого поколения — поведение
    // контентного слоя, и тест закрепляет, что чек-лист его не обходит (AD-35).
    receiveUpdate: async (input) => receiveRemoteUpdate(input, { openDatabase }),
    recordDurableStateVector: () => undefined,
    commitLocalUpdate: async () => ({ seq: 1, sent: false }),
    commitChecklistMutation: (input) => commitChecklistMutation(input, { openDatabase }),
    // E11-S5: пункты пишутся только в подтверждённой редакции.
    acquireEditLease: async () => ({
      ok: true,
      lease: {
        editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
        fence: 1,
        expiresAt: '2026-12-16T00:00:30.000Z',
        holderUserId: 'u1',
        noteGeneration: GENERATION,
        workspaceAuthorizationEpoch: 1,
        acquiredAt: '2026-12-16T00:00:00.000Z',
      },
    }),
    releaseEditLease: async () => undefined,
    realtime: {
      open: (input) => {
        ports.push(input);

        return {
          userId: input.userId,
          noteId: input.noteId,
          epoch: input.getEpoch(),
          generation: GENERATION,
          getStatus: () => ({ status: 'offline', attempt: 0, nextDelayMs: null, lastError: null }),
          subscribeStatus: () => () => undefined,
          statusListenerCount: 0,
          // E10-S2: новый метод интерфейса RealtimeHandle; заглушка обязана его
          // реализовать — иначе TypeScript не примет handle.
          sendUpdate: (update: Uint8Array) => {
            sends.push(update);

            return sendResult();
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
    getEpoch: () => epoch,
    setOpenNoteId: () => undefined,
  };

  const controller = createNoteSession(deps);

  await controller.activate({
    userId: 'u1',
    noteId: NOTE_ID,
    epoch,
    sessionState: 'AUTHENTICATED',
  });
  await controller.requestEdit();

  return {
    controller,
    db,
    doc,
    sends,
    port: controller.readChecklistDocument(),
    emitUpdate: (bytes, generation) => {
      // Ровно то, что делает движок: кадр `SYNC` уходит в порт `onUpdate` с
      // поколением тикета.
      for (const port of ports) port.onUpdate(bytes, { kind: 'update', generation });
    },
    rows: async () =>
      db.driver.getAll<TailRow>(
        `SELECT seq, generation, acked, quarantined
         FROM yjs_updates ORDER BY seq ASC`,
      ),
    setSendResult: (next) => {
      sendResult = next;
    },
    setEpoch: (next) => {
      epoch = next;
    },
  };
}

/**
 * Входящий кадр `SYNC` от «сервера»: порт `onUpdate` движка отдаёт сообщение
 * `sync-v1` целиком, поэтому байты собираются кодеком `encodeSyncUpdate`.
 */
function emitRemoteItem(doc: Y.Doc, id: string, text: string): Uint8Array {
  const remote = new Y.Doc();

  try {
    Y.applyUpdate(remote, documentBytes(doc));
    remote.transact(() => {
      insertItem(remote.getArray<unknown>('items'), { id, text });
    });

    return encodeSyncUpdate(Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)));
  } finally {
    remote.destroy();
  }
}

describe('E9-S5: предел документа на пути пунктов (AC3)', () => {
  it('отказывает DOCUMENT_TOO_LARGE, не пишет ни строки, ни кадра и показывает существующую полоску', async () => {
    // База заметно ниже предела, правка — заметно выше: пересчёта порога нет.
    const harness = await createHarness({ doc: bigChecklistDocument(480_000) });
    const before = documentBytes(harness.doc);

    expect(before.length).toBeLessThan(PROTOCOL_LIMITS.maxEncodedDocumentBytes);

    try {
      const port = harness.port;

      if (port === null) throw new Error('expected the checklist port');

      const result = await port.applyChecklistMutation((items) => {
        insertItem(items, { id: itemId(50_000), text: 'b'.repeat(60_000) });
      });

      expect(result).toMatchObject({
        ok: false,
        code: 'DOCUMENT_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
      });
      expect(await harness.rows()).toEqual([]);
      expect(harness.sends).toEqual([]);
      // Документ байт-в-байт прежний: правка не «применена и не сохранена».
      expect(sameBytes(documentBytes(harness.doc), before)).toBe(true);
      // Причина дошла до существующей полоски: второй текст не заводится.
      expect(harness.controller.getView().documentLimit).toEqual({
        reason: 'DOCUMENT_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
      });
    } finally {
      harness.doc.destroy();
      await harness.db.close();
    }
  });

  it('пропускает правку при 100 КиБ текста в пунктах', async () => {    const harness = await createHarness({ doc: bigChecklistDocument(102_400) });
    const itemsBefore = (harness.doc.getArray('items') as Y.Array<unknown>).length;

    try {
      const port = harness.port;

      if (port === null) throw new Error('expected the checklist port');

      const result = await port.applyChecklistMutation((items) => {
        insertItem(items, { id: itemId(40_000), text: 'ok' });
      });

      expect(result).toMatchObject({ ok: true, sent: false });
      expect((harness.doc.getArray('items') as Y.Array<unknown>).length).toBe(itemsBefore + 1);
      expect(await harness.rows()).toHaveLength(1);
      expect(harness.sends).toHaveLength(0);
      // Предел не сработал — и полоски нет.
      expect(harness.controller.getView().documentLimit).toBeNull();
    } finally {
      harness.doc.destroy();
      await harness.db.close();
    }
  });

  it('снимает полоску предела первой успешной правкой', async () => {
    const harness = await createHarness({ doc: bigChecklistDocument(480_000) });

    try {
      const port = harness.port;

      if (port === null) throw new Error('expected the checklist port');

      // Отказ ставит причину — существующую полоску на экране.
      await port.applyChecklistMutation((items) => {
        insertItem(items, { id: itemId(50_000), text: 'b'.repeat(60_000) });
      });
      expect(harness.controller.getView().documentLimit).not.toBeNull();

      // Правка, которая влезает (удаление пункта уменьшает документ), снимает
      // причину: полоска живёт, пока документ не принял ни одной правки.
      const removed = await port.applyChecklistMutation((items) => {
        removeItemById(items, itemId(0));
      });

      expect(removed).toMatchObject({ ok: true });
      expect(harness.controller.getView().documentLimit).toBeNull();
    } finally {
      harness.doc.destroy();
      await harness.db.close();
    }
  });
});

describe('E9-S5: «сохранено, но не передано» на пути правки (AC1)', () => {
  it('правка без сокета оставляет строку acked = 0 и состояние «не передано»', async () => {
    const harness = await createHarness({ sendResult: () => false });

    try {
      const port = harness.port;

      if (port === null) throw new Error('expected the checklist port');

      const result = await port.applyChecklistMutation((items) => {
        insertItem(items, { id: itemId(1), text: 'offline' });
      });

      // Durable: строка есть, кадр не ушёл, исключения нет (AD-5).
      expect(result).toMatchObject({ ok: true, sent: false });
      expect(await harness.rows()).toEqual([
        { seq: 1, generation: GENERATION, acked: 0, quarantined: 0 },
      ]);
      // Экран видит это состоянием «сохранено, ждёт отправки», а не потерей.
      expect(harness.controller.getView().pendingSend).toBe(true);
      // Документ правку содержит: текст пункта не потерян.
      expect(readChecklistItems(harness.doc)).toHaveLength(1);
    } finally {
      harness.doc.destroy();
      await harness.db.close();
    }
  });
});

describe('E9-S5: read-only по схеме (AC4)', () => {
  it('schemaVersion = 2 выключает правку: ноль строк, ноль кадров, документ прежний', async () => {
    const harness = await createHarness({ doc: checklistDocument(2) });
    const before = documentBytes(harness.doc);

    try {
      const port = harness.port;

      if (port === null) throw new Error('expected the checklist port');

      const result = await port.applyChecklistMutation((items) => {
        insertItem(items, { id: itemId(1), text: 'first' });
      });

      expect(result).toEqual({ ok: false, code: 'SCHEMA_UNSUPPORTED' });
      expect(await harness.rows()).toEqual([]);
      expect(harness.sends).toEqual([]);
      expect(sameBytes(documentBytes(harness.doc), before)).toBe(true);
      // Экран получает ту же причину из существующего словаря (AD-43).
      expect(harness.controller.getView().checklistReadOnlyReason).toBe('SCHEMA_UNSUPPORTED');
    } finally {
      harness.doc.destroy();
      await harness.db.close();
    }
  });
});

describe('E9-S5: epoch и отзыв доступа (AC4)', () => {
  it('смена epoch между постановкой правки и её применением отбрасывает правку (AD-36)', async () => {
    const harness = await createHarness();
    const before = documentBytes(harness.doc);

    try {
      const port = harness.port;

      if (port === null) throw new Error('expected the checklist port');

      harness.setEpoch(2);

      const result = await port.applyChecklistMutation((items) => {
        insertItem(items, { id: itemId(1), text: 'first' });
      });

      expect(result).toEqual({ ok: false, code: 'SESSION_CLOSED' });
      expect(await harness.rows()).toEqual([]);
      expect(harness.sends).toEqual([]);
      expect(sameBytes(documentBytes(harness.doc), before)).toBe(true);
    } finally {
      harness.doc.destroy();
      await harness.db.close();
    }
  });

  it('отозванный доступ отвергает правку до кадра и до записи (AD-32)', async () => {
    const harness = await createHarness();
    const before = documentBytes(harness.doc);

    try {
      const port = harness.port;

      if (port === null) throw new Error('expected the checklist port');

      fenceNotes([NOTE_ID]);

      const result = await port.applyChecklistMutation((items) => {
        insertItem(items, { id: itemId(1), text: 'first' });
      });

      expect(result).toEqual({ ok: false, code: 'ACCESS_REVOKED' });
      expect(await harness.rows()).toEqual([]);
      expect(harness.sends).toEqual([]);
      expect(sameBytes(documentBytes(harness.doc), before)).toBe(true);
    } finally {
      harness.doc.destroy();
      await harness.db.close();
    }
  });
});

describe('E9-S5: чужое поколение кадра (AC4)', () => {
  it('не применяет кадр чужой generation и оставляет его карантинной строкой (AD-35)', async () => {
    const harness = await createHarness();
    const before = documentBytes(harness.doc);

    try {
      const frame = emitRemoteItem(harness.doc, itemId(7), 'remote');

      harness.emitUpdate(frame, GENERATION + 1);
      await flush();

      // Документ не изменился: апдейт чужого поколения не применяется.
      expect(sameBytes(documentBytes(harness.doc), before)).toBe(true);
      // Но и не потерян без следа: строка лежит карантинной, `acked = 0`, и
      // поколение у неё — пришедшее в кадре (4), а не текущее (3): строка
      // скоупится парой, и чужое поколение не смешивается с текущим (AD-35).
      expect(await harness.rows()).toEqual([
        { seq: 1, generation: GENERATION + 1, acked: 0, quarantined: 1 },
      ]);
    } finally {
      harness.doc.destroy();
      await harness.db.close();
    }
  });
});

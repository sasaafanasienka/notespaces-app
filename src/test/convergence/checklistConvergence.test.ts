/**
 * Сходимость двух независимых клиентов на **документе чек-листа** (E10-S1;
 * AD-4, AD-27, AD-34, AD-43, AD-44).
 *
 * Что доказывается здесь и чего не доказывает `convergence.test.ts`. Существующий
 * harness E3-S7 доказывает сходимость `TEXT`-документа: две правки `title`/`body`,
 * дубли, перестановки и задержки кадров. Чек-лист отличается тем, что правка — не
 * только текст, но и **порядок**: перестановка пункта пересоздаёт элемент
 * (`write.ts:380–437`), а два клиента, переставившие один пункт, дают два живых
 * пункта с одним `id` — документ, который контракт отвергает целиком.
 *
 * - **настоящее:** два `Y.Doc` с разными `clientID`, база из байтов контрактной
 *   фикстуры `yjsSchema` (пустой `CHECKLIST`) и кодек контракта — `encodeSyncUpdate`
 *   → `encodeClientFrame` → `decodeFrame` → `readIncomingUpdate` →
 *   `decodeSyncMessage`;
 * - **подменено:** только транспорт — `LoopbackTransport` с детерминированным
 *   расписанием. В harness нет сети, таймеров и второго кодека (AC5).
 *
 * Числа печатаются строкой `[E10-S1] {…}`: сценарий, кадры, дубли, перестановки,
 * задержки, байты, число пунктов. Ни текста пунктов, ни байтов апдейта в base64
 * (AD-39): печатаются только счётчики, размеры и коды.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { bytesToHex } from '../../protocol/__tests__/contractFrames';
import { CHECKLIST_ROOT } from '../../shared/lib/content/document/schema';
import { sameItemId } from '../../shared/lib/content/checklist/item';
import {
  CHECKLIST_ERROR_CODES,
  ChecklistReadError,
  readChecklistItems,
  readChecklistItemsWithChecked,
  type ChecklistItem,
} from '../../shared/lib/content/checklist/read';
import {
  ChecklistLoopbackClient,
  checklistBase,
  checklistFixture,
} from './checklistClient';
import { LoopbackTransport, type LoopbackSchedule, type LoopbackStats } from './loopback';

/** `clientID` 101/202 — те же, на которых снята проба эпика. Клиент 1 — база. */
const CLIENT_A_ID = 101;
const CLIENT_B_ID = 202;

/** ULID'ы теста: форма контрактная, значения фиксированы ради повторяемости. */
const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YQ';

interface Clients {
  readonly transport: LoopbackTransport;
  readonly a: ChecklistLoopbackClient;
  readonly b: ChecklistLoopbackClient;
}

/** Два клиента на одной базе фикстуры и один общий транспорт. */
function createClients(): Clients {
  const base = checklistBase();
  const transport = new LoopbackTransport();

  return {
    transport,
    a: new ChecklistLoopbackClient('a', CLIENT_A_ID, base, transport),
    b: new ChecklistLoopbackClient('b', CLIENT_B_ID, base, transport),
  };
}

/** Доставляет все кадры по расписанию: кадр клиента `a` идёт клиенту `b`. */
function deliver(
  { transport, a, b }: Clients,
  schedule: LoopbackSchedule = {},
): LoopbackStats {
  return transport.deliverAll((frame) => {
    const target = frame.from === 'a' ? b : a;
    target.receive(frame.bytes);
  }, schedule);
}

/**
 * Сходимость: одинаковый state vector — самое сильное утверждение о состоянии, а
 * одинаковый порядок пунктов — о содержимом. `docs` уже не «два одинаковых
 * документа»: до доставки тест утверждает различие явно.
 */
function expectConverged({ a, b }: Clients): void {
  expect(bytesToHex(Y.encodeStateVector(a.doc))).toBe(bytesToHex(Y.encodeStateVector(b.doc)));
  expect(a.items()).toEqual(b.items());
}

/** Код типизированного отказа чтения: тест видит причину, а не текст сообщения. */
function readRefusal(read: () => unknown): string {
  try {
    read();
  } catch (error) {
    if (error instanceof ChecklistReadError) {
      return error.code;
    }

    throw error;
  }

  throw new Error('Expected a checklist read refusal');
}

/** Число живых пунктов с данным `id`: у дубликата — два. */
function liveItemsWithId(doc: Y.Doc, itemId: string): number {
  return doc
    .getArray<unknown>(CHECKLIST_ROOT)
    .toArray()
    .filter((entry) => sameItemId(entry, itemId))
    .length;
}

function documentBytes(doc: Y.Doc): number {
  return Y.encodeStateAsUpdate(doc).length;
}

/**
 * Числа сценария одной строкой. В записи нет ни текста пунктов, ни `id`
 * содержимого, ни байтов апдейта — только счётчики, размеры и коды (AD-39).
 */
function printLine(record: Readonly<Record<string, string | number | boolean>>): void {
  console.log(`[E10-S1] ${JSON.stringify(record)}`);
}

/** Четыре правки AC1: каждый клиент добавляет пункт и меняет его текст. */
function applyFourEdits({ a, b }: Clients): void {
  a.addItem({ id: ITEM_A, text: 'a' });
  a.setText(ITEM_A, 'a-1');
  b.addItem({ id: ITEM_B, text: 'b' });
  b.setText(ITEM_B, 'b-1');
}

/** Пункты по `id` — чтобы «ни одна правка не потеряна» проверялось по адресу. */
function itemsById(items: readonly ChecklistItem[]): Map<string, string> {
  return new Map(items.map((item) => [item.id, item.text]));
}

interface ScenarioResult {
  readonly stats: LoopbackStats;
  readonly items: readonly ChecklistItem[];
  readonly documentBytes: number;
}

/**
 * Прогоняет сценарий AC1 под расписанием: четыре правки, доставка, проверка
 * сходимости, отсутствия потерь и печать чисел.
 */
function runScenario(name: string, schedule: LoopbackSchedule): ScenarioResult {
  const clients = createClients();
  const { transport, a, b } = clients;

  try {
    applyFourEdits(clients);

    expect(transport.pending).toBe(4);
    // До доставки документы обязаны различаться: иначе проверялась бы пустая
    // сходимость «два одинаковых документа».
    expect(a.items()).not.toEqual(b.items());
    expect(a.items()).toHaveLength(1);
    expect(b.items()).toHaveLength(1);

    const stats = deliver(clients, schedule);

    expect(transport.pending).toBe(0);
    expectConverged(clients);

    // Число пунктов — по одному на клиента; правки не потеряны.
    const items = readChecklistItems(a.doc);
    const texts = itemsById(items);
    expect(items).toHaveLength(2);
    expect(texts.get(ITEM_A)).toBe('a-1');
    expect(texts.get(ITEM_B)).toBe('b-1');

    // Каждый доставленный кадр — ровно одно применение: байты кадра не
    // переписаны расписанием, иначе разбор и применение упали бы выше.
    expect(a.updatesReceived + b.updatesReceived).toBe(stats.delivered);

    const result: ScenarioResult = { stats, items, documentBytes: documentBytes(a.doc) };

    printLine({
      scenario: name,
      frames: stats.framesSent,
      delivered: stats.delivered,
      duplicates: stats.duplicates,
      reorders: stats.reorders,
      delays: stats.delays,
      updatesReceived: a.updatesReceived + b.updatesReceived,
      bytesSent: a.bytesSent + b.bytesSent,
      bytesReceived: a.bytesReceived + b.bytesReceived,
      items: items.length,
      documentBytes: result.documentBytes,
      pending: transport.pending,
    });

    return result;
  } finally {
    a.destroy();
    b.destroy();
  }
}

/**
 * Документ с дубликатом `id`, полученный форматом перестановки: один пункт у двух
 * клиентов, оба пересоздают его (`delete` + `insert` с тем же `id`), затем обмен.
 */
function buildDuplicateDocuments(): Clients {
  const clients = createClients();
  const { transport, a, b } = clients;

  a.addItem({ id: ITEM_C, text: 'c', checked: true });
  deliver(clients);

  // Исходное состояние AC3: один пункт в документе и два клиента.
  expect(a.items()).toEqual([{ id: ITEM_C, text: 'c', checked: true }]);
  expect(b.items()).toEqual(a.items());

  a.recreateItem(ITEM_C);
  b.recreateItem(ITEM_C);

  expect(a.items()).toHaveLength(1);
  expect(b.items()).toHaveLength(1);

  deliver(clients);

  expect(transport.pending).toBe(0);

  return clients;
}

describe('AC1: два клиента сходятся на документе чек-листа', () => {
  it('converges after both clients add an item and change one text', () => {
    const clients = createClients();
    const { transport, a, b } = clients;

    try {
      // База — байты фикстуры: `items` ещё не существует, пустые корни не кодируются.
      expect(checklistFixture().noteType).toBe('CHECKLIST');
      expect(a.doc.share.has(CHECKLIST_ROOT)).toBe(false);
      expect(b.doc.share.has(CHECKLIST_ROOT)).toBe(false);

      applyFourEdits(clients);

      // AC1: до доставки состояния различаются — разные пункты и разные тексты.
      expect(a.items()).toEqual([{ id: ITEM_A, text: 'a-1', checked: false }]);
      expect(b.items()).toEqual([{ id: ITEM_B, text: 'b-1', checked: false }]);
      expect(readChecklistItems(a.doc)).not.toEqual(readChecklistItems(b.doc));
      expect(transport.pending).toBe(4);

      const stats = deliver(clients);

      expectConverged(clients);

      const items = readChecklistItems(a.doc);
      expect(items).toHaveLength(2);
      expect(items.map((item) => item.id).sort()).toEqual([ITEM_A, ITEM_B].sort());
      expect(itemsById(items).get(ITEM_A)).toBe('a-1');
      expect(itemsById(items).get(ITEM_B)).toBe('b-1');
      // `checked` тоже сошёлся: оба пункта остались неотмеченными.
      expect(a.items().every((item) => !item.checked)).toBe(true);

      printLine({
        scenario: 'base',
        frames: stats.framesSent,
        delivered: stats.delivered,
        duplicates: stats.duplicates,
        reorders: stats.reorders,
        delays: stats.delays,
        updatesReceived: a.updatesReceived + b.updatesReceived,
        bytesSent: a.bytesSent + b.bytesSent,
        bytesReceived: a.bytesReceived + b.bytesReceived,
        items: items.length,
        documentBytes: documentBytes(a.doc),
      });
    } finally {
      a.destroy();
      b.destroy();
    }
  });
});

describe('AC2: duplicate / reorder / delay и их комбинация', () => {
  it('converges when every frame is duplicated', () => {
    const result = runScenario('duplicate', { duplicateEvery: 1 });

    expect(result.stats.duplicates).toBeGreaterThan(0);
    expect(result.stats.reorders).toBe(0);
    expect(result.stats.delays).toBe(0);
    // Дубль — две доставки одного кадра, а не два разных кадра.
    expect(result.stats.delivered).toBe(result.stats.framesSent * 2);
  });

  it('converges when frames arrive out of order', () => {
    const result = runScenario('reorder', { reorderEvery: 1 });

    expect(result.stats.reorders).toBeGreaterThan(0);
    expect(result.stats.duplicates).toBe(0);
    expect(result.stats.delays).toBe(0);
    expect(result.stats.delivered).toBe(result.stats.framesSent);
  });

  it('converges when frames are delayed', () => {
    const result = runScenario('delay', { delayEvery: 2, delayDepth: 2 });

    expect(result.stats.delays).toBeGreaterThan(0);
    expect(result.stats.duplicates).toBe(0);
    expect(result.stats.reorders).toBe(0);
    expect(result.stats.delivered).toBe(result.stats.framesSent);
  });

  it('converges when duplicates, reorders and delays happen together', () => {
    const result = runScenario('combined', {
      duplicateEvery: 3,
      reorderEvery: 2,
      delayEvery: 4,
      delayDepth: 1,
    });

    expect(result.stats.duplicates).toBeGreaterThan(0);
    expect(result.stats.reorders).toBeGreaterThan(0);
    expect(result.stats.delays).toBeGreaterThan(0);
  });

  it('converges when both clients move different items (moveItem)', () => {
    const clients = createClients();
    const { transport, a, b } = clients;

    try {
      a.addItem({ id: ITEM_A, text: 'a' });
      b.addItem({ id: ITEM_B, text: 'b' });
      deliver(clients);
      expectConverged(clients);

      // Переставляются **разные** пункты, поэтому дубликата `id` быть не должно:
      // реальный `moveItem` на двух пунктах — в отличие от AC3.
      const indexA = a.items().findIndex((item) => item.id === ITEM_A);
      const indexB = b.items().findIndex((item) => item.id === ITEM_B);

      a.move(ITEM_A, indexA === 0 ? 1 : 0);
      b.move(ITEM_B, indexB === 0 ? 1 : 0);

      expect(transport.pending).toBe(2);

      const stats = deliver(clients, {
        duplicateEvery: 2,
        reorderEvery: 1,
        delayEvery: 2,
        delayDepth: 1,
      });

      expectConverged(clients);

      const items = a.items();
      expect(items).toHaveLength(2);
      expect(items.map((item) => item.id).sort()).toEqual([ITEM_A, ITEM_B].sort());
      expect(liveItemsWithId(a.doc, ITEM_A)).toBe(1);
      expect(liveItemsWithId(a.doc, ITEM_B)).toBe(1);
      expect(stats.duplicates).toBeGreaterThan(0);
      expect(stats.reorders).toBeGreaterThan(0);
      expect(stats.delays).toBeGreaterThan(0);

      printLine({
        scenario: 'move-item',
        frames: stats.framesSent,
        delivered: stats.delivered,
        duplicates: stats.duplicates,
        reorders: stats.reorders,
        delays: stats.delays,
        updatesReceived: a.updatesReceived + b.updatesReceived,
        bytesSent: a.bytesSent + b.bytesSent,
        bytesReceived: a.bytesReceived + b.bytesReceived,
        items: items.length,
        documentBytes: documentBytes(a.doc),
      });
    } finally {
      a.destroy();
      b.destroy();
    }
  });
});

describe('AC3: одновременная перестановка одного пункта', () => {
  it('gives both documents two live items with one id and a typed refusal', () => {
    const clients = buildDuplicateDocuments();
    const { a, b } = clients;

    try {
      // Оба документа сошлись в **невалидное** состояние, а не в «первый победил».
      expect(a.items()).toHaveLength(2);
      expect(b.items()).toHaveLength(2);
      expect(a.items()).toEqual(b.items());
      expect(a.items().map((item) => item.id)).toEqual([ITEM_C, ITEM_C]);
      expect(a.items().every((item) => item.text === 'c' && item.checked)).toBe(true);

      // Число живых пунктов с одним `id` — два на каждой стороне (проба эпика).
      expect(liveItemsWithId(a.doc, ITEM_C)).toBe(2);
      expect(liveItemsWithId(b.doc, ITEM_C)).toBe(2);
      expect(a.doc.getArray(CHECKLIST_ROOT).length).toBe(2);

      // Проба эпика воспроизводится: при `clientID` 101/202 и этих ULID'ах
      // документ с двумя живыми пунктами занимает ровно 223 байта.
      expect(documentBytes(a.doc)).toBe(223);

      // State vector совпадает: документы действительно сходятся, а не «похожи».
      expect(bytesToHex(Y.encodeStateVector(a.doc))).toBe(
        bytesToHex(Y.encodeStateVector(b.doc)),
      );

      // Оба клиента видят один и тот же типизированный отказ.
      expect(readRefusal(() => readChecklistItems(a.doc))).toBe(
        CHECKLIST_ERROR_CODES.duplicateItemId,
      );
      expect(readRefusal(() => readChecklistItemsWithChecked(b.doc))).toBe(
        CHECKLIST_ERROR_CODES.duplicateItemId,
      );
      // Эквивалент контрактного `DOCUMENT_SCHEMA_INVALID` — код клиента, не сервера.
      expect(CHECKLIST_ERROR_CODES.duplicateItemId).toBe('CHECKLIST_DUPLICATE_ITEM_ID');

      printLine({
        scenario: 'simultaneous-recreate',
        items: a.items().length,
        liveWithSameId: liveItemsWithId(a.doc, ITEM_C),
        documentBytes: documentBytes(a.doc),
        readCode: CHECKLIST_ERROR_CODES.duplicateItemId,
      });
    } finally {
      a.destroy();
      b.destroy();
    }
  });
});

describe('AC4: чтение не меняет документ', () => {
  it('refuses a duplicate id without changing the bytes', () => {
    const clients = buildDuplicateDocuments();
    const { a } = clients;

    try {
      const before = bytesToHex(Y.encodeStateAsUpdate(a.doc));

      expect(readRefusal(() => readChecklistItems(a.doc))).toBe(
        CHECKLIST_ERROR_CODES.duplicateItemId,
      );
      expect(readRefusal(() => readChecklistItemsWithChecked(a.doc))).toBe(
        CHECKLIST_ERROR_CODES.duplicateItemId,
      );

      // AD-43: отказ не «чинит» документ — байты те же.
      expect(bytesToHex(Y.encodeStateAsUpdate(a.doc))).toBe(before);
    } finally {
      a.destroy();
      clients.b.destroy();
    }
  });

  it('does not materialize the items root on a document that has none', () => {
    const doc = new Y.Doc();
    doc.clientID = CLIENT_A_ID;
    Y.applyUpdate(doc, checklistBase());

    try {
      expect(doc.share.has(CHECKLIST_ROOT)).toBe(false);

      // Пустой список — «пунктов нет», а не повод создать корень.
      expect(readChecklistItems(doc)).toEqual([]);
      expect(readChecklistItemsWithChecked(doc)).toEqual([]);
      expect(doc.share.has(CHECKLIST_ROOT)).toBe(false);
    } finally {
      doc.destroy();
    }
  });
});

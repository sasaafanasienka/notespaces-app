/**
 * Чтение пунктов чек-листа (E7-S4, E9-S1; AD-4, AD-20, AD-38, AD-43).
 *
 * Что доказывается на настоящем `Y.Doc` (без сети и без WebView):
 * - возвращается ровно `{ id, text }` в порядке документа: `checked` не читается
 *   вовсе (для recurring авторитетен overlay, AD-20);
 * - отсутствие корня `items` — пустой список, а не материализованный корень:
 *   читатель не пишет в документ;
 * - элемент без строкового ULID `id`, не-`Map` элемент и дубликат `id` —
 *   типизированный `Unsupported`, документ при этом не меняется ни на байт;
 * - строковый `text` и отсутствующий `text` — `CHECKLIST_UNSUPPORTED_TEXT`, а не
 *   молчаливая пустая строка: до E9-S1 читатель отдавал `''` и на контрактный
 *   документ (`text` — `Y.Text`), и на пункт без текста;
 * - порядок и текст — из документа, а не из карты (AC4).
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  CHECKLIST_ERROR_CODES,
  ChecklistReadError,
  createChecklistText,
  readChecklistItems,
  readChecklistItemsWithChecked,
} from '@/shared/lib/content';

const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';
/** Значение пустого `Y.Text`: отдельная константа, чтобы страж не читал литерал. */
const EMPTY_TEXT = '';

/** Документ `CHECKLIST` схемы v1 с корнями, как его собирает контентный слой. */
function checklistDocument(): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'CHECKLIST');
  doc.getText('title');
  doc.getArray('items');

  return doc;
}

/**
 * Вставляет пункт в контрактной форме: `text` — `Y.Text` (E9-S1).
 *
 * До E9-S1 helper писал `text` строкой: писателя не было, а читатель молча
 * отдавал `''`, поэтому такая фикстура закрепляла документ, которого контракт не
 * допускает. Строковый `text` проверяется отдельным тестом ниже — уже как отказ.
 */
function addItem(
  doc: Y.Doc,
  fields: { readonly id?: unknown; readonly text?: string; readonly checked?: unknown },
): void {
  const item = new Y.Map<unknown>();

  if ('id' in fields) item.set('id', fields.id);
  if (fields.text !== undefined) item.set('text', createChecklistText(fields.text));
  if ('checked' in fields) item.set('checked', fields.checked);

  doc.getArray<unknown>('items').push([item]);
}

/** Вставляет пункт «как есть»: нужен только для проверки отказов формы. */
function addRawItem(doc: Y.Doc, fields: Readonly<Record<string, unknown>>): void {
  const item = new Y.Map<unknown>();

  for (const [key, value] of Object.entries(fields)) {
    item.set(key, value);
  }

  doc.getArray<unknown>('items').push([item]);
}

/** Байты документа: доказательство, что чтение ничего не изменило. */
function documentBytes(doc: Y.Doc): string {
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
}

/** Код отказа чтения: тест обязан видеть причину, а не текст сообщения. */
function readError(doc: Y.Doc): ChecklistReadError {
  try {
    readChecklistItems(doc);
  } catch (error) {
    if (error instanceof ChecklistReadError) {
      return error;
    }

    throw error;
  }

  throw new Error('Expected a checklist read refusal');
}

describe('readChecklistItems: порядок и текст (AC5)', () => {
  it('returns id and text in document order and never the checked value', () => {
    const doc = checklistDocument();

    try {
      addItem(doc, { id: ITEM_B, text: 'second', checked: true });
      addItem(doc, { id: ITEM_A, text: 'first', checked: false });
      addItem(doc, { id: ITEM_C, text: 'third' });

      // Порядок — документа, а не сортировка по id: B идёт первым.
      expect(readChecklistItems(doc)).toEqual([
        { id: ITEM_B, text: 'second' },
        { id: ITEM_A, text: 'first' },
        { id: ITEM_C, text: 'third' },
      ]);
    } finally {
      doc.destroy();
    }
  });

  it('reads a contract item with an empty Y.Text as an empty string', () => {
    const doc = checklistDocument();

    try {
      addItem(doc, { id: ITEM_A, text: EMPTY_TEXT });

      expect(readChecklistItems(doc)).toEqual([{ id: ITEM_A, text: EMPTY_TEXT }]);
    } finally {
      doc.destroy();
    }
  });

  it('returns an empty list for an empty document and does not materialize the root', () => {
    const doc = new Y.Doc();

    try {
      expect(doc.share.has('items')).toBe(false);
      expect(readChecklistItems(doc)).toEqual([]);
      // Корень не появился: чтение не пишет в документ.
      expect(doc.share.has('items')).toBe(false);
    } finally {
      doc.destroy();
    }
  });

  it('returns an empty list for an empty items array', () => {
    const doc = checklistDocument();

    try {
      expect(readChecklistItems(doc)).toEqual([]);
    } finally {
      doc.destroy();
    }
  });

  it('does not change the document bytes', () => {
    const doc = checklistDocument();

    try {
      addItem(doc, { id: ITEM_A, text: 'first', checked: true });
      const before = documentBytes(doc);
      const vectorBefore = Buffer.from(Y.encodeStateVector(doc)).toString('base64');

      readChecklistItems(doc);

      expect(documentBytes(doc)).toBe(before);
      expect(Buffer.from(Y.encodeStateVector(doc)).toString('base64')).toBe(vectorBefore);
    } finally {
      doc.destroy();
    }
  });
});

describe('readChecklistItems: Unsupported вместо догадки (AC2, AC3)', () => {
  it('refuses an element that is not a map', () => {
    const doc = checklistDocument();

    try {
      doc.getArray<unknown>('items').push(['plain string']);

      expect(readError(doc).code).toBe(CHECKLIST_ERROR_CODES.unsupportedItem);
    } finally {
      doc.destroy();
    }
  });

  it.each([
    ['no id', {}],
    ['a non-string id', { id: 42 }],
    ['an empty id', { id: '' }],
    ['an id outside the ULID form', { id: 'not-a-ulid' }],
  ])('refuses an item with %s', (_name, fields) => {
    const doc = checklistDocument();

    try {
      addItem(doc, { ...fields, text: 'text' });

      expect(readError(doc).code).toBe(CHECKLIST_ERROR_CODES.unsupportedItem);
    } finally {
      doc.destroy();
    }
  });

  it('refuses a plain string text instead of reading it as an empty string', () => {
    const doc = checklistDocument();

    try {
      addRawItem(doc, { id: ITEM_A, text: 'legacy string' });
      const before = documentBytes(doc);

      const error = readError(doc);

      expect(error.code).toBe(CHECKLIST_ERROR_CODES.unsupportedText);
      // Тот же отказ на втором ридере: схема элемента одна, обход один.
      expect(() => readChecklistItemsWithChecked(doc)).toThrow(ChecklistReadError);
      // Чтение ничего не «починило»: те же байты (AD-43).
      expect(documentBytes(doc)).toBe(before);
    } finally {
      doc.destroy();
    }
  });

  it('refuses an absent text as unsupported instead of returning an empty string', () => {
    const doc = checklistDocument();

    try {
      addRawItem(doc, { id: ITEM_A });
      const before = documentBytes(doc);

      expect(readError(doc).code).toBe(CHECKLIST_ERROR_CODES.unsupportedText);
      expect(documentBytes(doc)).toBe(before);
    } finally {
      doc.destroy();
    }
  });

  it('refuses an unknown field instead of ignoring it', () => {
    const doc = checklistDocument();

    try {
      addRawItem(doc, { id: ITEM_A, text: createChecklistText('first'), extra: true });

      expect(readError(doc).code).toBe(CHECKLIST_ERROR_CODES.unsupportedItem);
    } finally {
      doc.destroy();
    }
  });

  it('refuses a duplicate item id instead of letting the first one win', () => {
    const doc = checklistDocument();

    try {
      addItem(doc, { id: ITEM_A, text: 'first' });
      addItem(doc, { id: ITEM_A, text: 'second' });
      const before = documentBytes(doc);

      expect(readError(doc).code).toBe(CHECKLIST_ERROR_CODES.duplicateItemId);
      // Отказ не «исправляет» документ: те же байты (AD-43).
      expect(documentBytes(doc)).toBe(before);
    } finally {
      doc.destroy();
    }
  });
});

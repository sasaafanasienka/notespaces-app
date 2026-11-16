/**
 * Писатели одного пункта (E9-S1, AC1, AC3, AC4; AD-4, AD-38).
 *
 * Настоящий `Y.Doc`, без сети и без рендерера:
 * - элемент создаётся ровно с `id`/`text`/`checked`, `text` — `Y.Text`, `id` — ULID;
 * - вставка с уже живым `id` отвергается и не меняет массив;
 * - правка текста не пересоздаёт `Y.Map`/`Y.Text` и не переписывает общий префикс
 *   с суффиксом (одна вставка на `"abc"` → `"abXc"`);
 * - удаление убирает ровно один пункт и сохраняет порядок остальных;
 * - лишнее поле и не-строка в `text` — типизированный отказ, а не «почти».
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  CHECKLIST_ERROR_CODES,
  CHECKLIST_ITEM_FIELDS,
  ChecklistWriteError,
  createItemMap,
  findLiveItemIndex,
  insertItem,
  removeItemById,
  setItemChecked,
  setItemText,
} from '@/shared/lib/content';
import { ULID_PATTERN } from '@/shared/lib/core/ulid';

const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';

/** Документ `CHECKLIST` с одним корнем `items`, как его собирает контентный слой. */
function checklistDocument(): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'CHECKLIST');
  doc.getText('title');
  doc.getArray('items');

  return doc;
}

/** Вставляет пункт с явным `id` (без генератора) в транзакции теста. */
function seedItem(doc: Y.Doc, id: string, text: string, checked = false): Y.Map<unknown> {
  let item: Y.Map<unknown> | null = null;

  doc.transact(() => {
    item = insertItem(doc.getArray<unknown>('items'), { id, text, checked });
  });

  if (item === null) {
    throw new Error('seed failed');
  }

  return item;
}

/** Текст пункта как строка; отсутствие `Y.Text` — ошибка теста. */
function itemText(item: Y.Map<unknown>): string {
  const text = item.get('text');

  if (!(text instanceof Y.Text)) {
    throw new Error('item text is not a Y.Text');
  }

  return text.toString();
}

describe('createItemMap: элемент ровно по контракту (AC1)', () => {
  /** Вставляет элемент в документ: до интеграции `Y.Map` не читается (Yjs). */
  function integrate(doc: Y.Doc, item: Y.Map<unknown>): Y.Map<unknown> {
    doc.getArray<unknown>('items').push([item]);

    return item;
  }

  it('sets exactly id, text and checked, with a Y.Text and a ULID id', () => {
    const doc = checklistDocument();

    try {
      const item = integrate(doc, createItemMap({ id: ITEM_A }));

      expect([...item.keys()]).toEqual([...CHECKLIST_ITEM_FIELDS]);
      expect(item.get('id')).toBe(ITEM_A);
      expect(item.get('checked')).toBe(false);
      expect(item.get('text')).toBeInstanceOf(Y.Text);
      expect(itemText(item)).toBe('');

      // Текст ставится уже интегрированному `Y.Text`.
      setItemText(item, 'first');
      expect(itemText(item)).toBe('first');
    } finally {
      doc.destroy();
    }
  });

  it('generates a ULID id and an empty Y.Text when nothing is given', () => {
    const doc = checklistDocument();

    try {
      const item = integrate(doc, createItemMap());
      const id = item.get('id');

      expect(typeof id).toBe('string');
      expect(ULID_PATTERN.test(id as string)).toBe(true);
      expect((id as string).length).toBe(26);
      expect(item.get('text')).toBeInstanceOf(Y.Text);
      expect(itemText(item)).toBe('');
      expect(item.get('checked')).toBe(false);
    } finally {
      doc.destroy();
    }
  });

  it('uses the injected id generator instead of the shared one', () => {
    const doc = checklistDocument();

    try {
      const item = integrate(doc, createItemMap({}, { createId: () => ITEM_C }));

      expect(item.get('id')).toBe(ITEM_C);
    } finally {
      doc.destroy();
    }
  });

  it('refuses an id outside the ULID form and an unknown input field', () => {
    expect(() => createItemMap({ id: 'not-a-ulid' })).toThrow(ChecklistWriteError);

    try {
      createItemMap({ id: ITEM_A, extra: true } as unknown as { id: string });
      throw new Error('Expected an unknown field refusal');
    } catch (error) {
      expect((error as ChecklistWriteError).code).toBe(
        CHECKLIST_ERROR_CODES.unsupportedItem,
      );
    }
  });

  it('refuses a non-boolean checked and a text accepted before integration', () => {
    expect(() =>
      createItemMap({ id: ITEM_A, checked: 'yes' as unknown as boolean }),
    ).toThrow(ChecklistWriteError);
    // Текст до вставки не принимается: `Y.Text` вне документа не наполнить.
    expect(() =>
      createItemMap({ id: ITEM_A, text: 'first' } as unknown as { id: string }),
    ).toThrow(ChecklistWriteError);
  });
});

describe('insertItem: вставка и запрет дубликата id (AC1, AC3)', () => {
  it('appends the item and keeps the document order', () => {
    const doc = checklistDocument();

    try {
      seedItem(doc, ITEM_B, 'second');
      seedItem(doc, ITEM_A, 'first');

      const ids = doc
        .getArray<unknown>('items')
        .toArray()
        .map((entry) => (entry as Y.Map<unknown>).get('id'));

      expect(ids).toEqual([ITEM_B, ITEM_A]);
    } finally {
      doc.destroy();
    }
  });

  it('refuses an id that is already live and does not change the array', () => {
    const doc = checklistDocument();

    try {
      seedItem(doc, ITEM_A, 'first');

      const before = Y.encodeStateAsUpdate(doc);

      try {
        insertItem(doc.getArray<unknown>('items'), { id: ITEM_A, text: 'again' });
        throw new Error('Expected a duplicate id refusal');
      } catch (error) {
        expect((error as ChecklistWriteError).code).toBe(
          CHECKLIST_ERROR_CODES.duplicateItemId,
        );
      }

      // Отказ атомарен: массив не вырос и не изменился.
      expect(doc.getArray<unknown>('items').length).toBe(1);
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    } finally {
      doc.destroy();
    }
  });

  it('gives every generated item a different id', () => {
    const doc = checklistDocument();

    try {
      const first = seedItem(doc, ITEM_A, 'a');
      const second = insertItem(doc.getArray<unknown>('items'), { text: 'b' });

      expect(second.get('id')).not.toBe(first.get('id'));
    } finally {
      doc.destroy();
    }
  });

  it('finds live items by id and ignores garbage entries', () => {
    const doc = checklistDocument();

    try {
      const items = doc.getArray<unknown>('items');
      items.push(['plain string']);
      seedItem(doc, ITEM_A, 'first');

      expect(findLiveItemIndex(items, ITEM_A)).toBe(1);
      expect(findLiveItemIndex(items, ITEM_B)).toBe(-1);
    } finally {
      doc.destroy();
    }
  });
});

describe('setItemText: минимальный diff и сохранение идентичности (AC4)', () => {
  it('inserts one character without recreating the map or the text', () => {
    const doc = checklistDocument();

    try {
      const item = seedItem(doc, ITEM_A, 'abc');
      const text = item.get('text') as Y.Text;

      setItemText(item, 'abXc');

      expect(item.get('text')).toBe(text);
      expect(text.toString()).toBe('abXc');
      expect(text.length).toBe(4);
      expect(item.get('id')).toBe(ITEM_A);
      expect(item.get('checked')).toBe(false);
    } finally {
      doc.destroy();
    }
  });

  it('replaces the whole value into the same Y.Text', () => {
    const doc = checklistDocument();

    try {
      const item = seedItem(doc, ITEM_A, 'abc');
      const text = item.get('text') as Y.Text;

      setItemText(item, 'совсем другой текст');

      expect(item.get('text')).toBe(text);
      expect(text.toString()).toBe('совсем другой текст');
    } finally {
      doc.destroy();
    }
  });

  it('shortens the value and keeps the object', () => {
    const doc = checklistDocument();

    try {
      const item = seedItem(doc, ITEM_A, 'abcdef');
      const text = item.get('text') as Y.Text;

      setItemText(item, 'abc');

      expect(item.get('text')).toBe(text);
      expect(text.toString()).toBe('abc');
      expect(text.length).toBe(3);
    } finally {
      doc.destroy();
    }
  });

  it('does not touch the document when the value is the same', () => {
    const doc = checklistDocument();

    try {
      const item = seedItem(doc, ITEM_A, 'abc');
      const before = Y.encodeStateAsUpdate(doc);

      setItemText(item, 'abc');

      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
    } finally {
      doc.destroy();
    }
  });

  it('refuses a document whose text is a plain string instead of replacing the map', () => {
    const doc = checklistDocument();

    try {
      const legacy = new Y.Map<unknown>();
      legacy.set('id', ITEM_A);
      legacy.set('text', 'legacy string');
      doc.getArray<unknown>('items').push([legacy]);

      try {
        setItemText(legacy, 'fixed');
        throw new Error('Expected an unsupported text refusal');
      } catch (error) {
        expect((error as ChecklistWriteError).code).toBe(
          CHECKLIST_ERROR_CODES.unsupportedText,
        );
      }

      // Документ не «починен»: строка осталась строкой (AD-43).
      expect(legacy.get('text')).toBe('legacy string');
    } finally {
      doc.destroy();
    }
  });
});

describe('setItemChecked и removeItemById (AC4)', () => {
  it('writes a boolean checked and refuses a non-boolean value', () => {
    const doc = checklistDocument();

    try {
      const item = seedItem(doc, ITEM_A, 'a');

      expect(setItemChecked(item, true)).toBe(true);
      expect(item.get('checked')).toBe(true);
      expect(() => setItemChecked(item, 'yes' as unknown as boolean)).toThrow(
        ChecklistWriteError,
      );
    } finally {
      doc.destroy();
    }
  });

  it('removes exactly one item and keeps the order and ids of the others', () => {
    const doc = checklistDocument();

    try {
      seedItem(doc, ITEM_A, 'a');
      seedItem(doc, ITEM_B, 'b');
      seedItem(doc, ITEM_C, 'c');

      const items = doc.getArray<unknown>('items');

      expect(removeItemById(items, ITEM_B)).toBe(true);
      expect(removeItemById(items, ITEM_B)).toBe(false);
      expect(items.length).toBe(2);
      expect(
        items.toArray().map((entry) => (entry as Y.Map<unknown>).get('id')),
      ).toEqual([ITEM_A, ITEM_C]);
    } finally {
      doc.destroy();
    }
  });

  it('does not return the removed id: the next item gets a new one', () => {
    const doc = checklistDocument();

    try {
      seedItem(doc, ITEM_A, 'a');
      const items = doc.getArray<unknown>('items');

      const removedId = (items.get(0) as Y.Map<unknown>).get('id') as string;

      removeItemById(items, removedId);

      const inserted = insertItem(items, { text: 'b' });

      expect(inserted.get('id')).not.toBe(removedId);
      expect(findLiveItemIndex(items, removedId)).toBe(-1);
    } finally {
      doc.destroy();
    }
  });
});

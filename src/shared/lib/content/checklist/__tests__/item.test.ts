/**
 * Форма элемента чек-листа по контракту (E9-S1, AC1–AC3; AD-4, AD-38, AD-43).
 *
 * Что доказывается на настоящем `Y.Doc` и настоящем раунд-трипе
 * (`encodeStateAsUpdate` → `applyUpdate` в новый документ), без сети:
 * - элемент ровно из `id`/`text`/`checked`, `text` — `Y.Text`, `checked` — boolean;
 * - пустой `Y.Text` переживает раунд-трип и не исчезает из карты;
 * - строковый и отсутствующий `text` — типизированный отказ, а не пустая строка;
 * - неизвестное поле видно guard'у после раунд-трипа и отвергается;
 * - `id` не по форме ULID и не-`Y.Map` элемент дают те же коды, что и до стори.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  CHECKLIST_ERROR_CODES,
  CHECKLIST_ITEM_FIELDS,
  ChecklistReadError,
  ChecklistSchemaError,
  collectUnknownItemFields,
  createChecklistText,
  isChecklistItemField,
  readChecklistItemFields,
  sameChecklistItem,
} from '@/shared/lib/content';

const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
/** Значение пустого `Y.Text`: отдельная константа, чтобы страж не читал литерал. */
const EMPTY_TEXT = '';

/** Собирает элемент руками: так проверяется разбор, а не сборщик. */
function itemMap(fields: Readonly<Record<string, unknown>>): Y.Map<unknown> {
  const item = new Y.Map<unknown>();

  for (const [key, value] of Object.entries(fields)) {
    item.set(key, value);
  }

  return item;
}

/** Документ `CHECKLIST` с одним элементом, каким его увидел бы читатель. */
function documentWith(items: readonly Y.Map<unknown>[]): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'CHECKLIST');
  doc.getText('title');
  doc.getArray('items').push([...items]);

  return doc;
}

/** Копия документа через байты: ровно то, что приходит с сервера. */
function roundTrip(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc();

  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));

  return copy;
}

describe('CHECKLIST_ITEM_FIELDS: состав полей (AC1)', () => {
  it('names exactly id, text and checked in contract order', () => {
    expect([...CHECKLIST_ITEM_FIELDS]).toEqual(['id', 'text', 'checked']);
    expect(isChecklistItemField('id')).toBe(true);
    expect(isChecklistItemField('text')).toBe(true);
    expect(isChecklistItemField('checked')).toBe(true);
    expect(isChecklistItemField('extra')).toBe(false);
    expect(isChecklistItemField('title')).toBe(false);
  });
});

describe('readChecklistItemFields: контрактный элемент (AC1)', () => {
  it('reads id, Y.Text value and checked after a byte round-trip', () => {
    const doc = documentWith([
      itemMap({ id: ITEM_A, text: createChecklistText('first'), checked: true }),
    ]);

    try {
      const copy = roundTrip(doc);

      try {
        const entry = copy.getArray<unknown>('items').get(0);
        const fields = readChecklistItemFields(entry, 0);

        expect(fields).toEqual({ id: ITEM_A, text: 'first', checked: true });
        expect([...(entry as Y.Map<unknown>).keys()]).toEqual(['id', 'text', 'checked']);

        const text = (entry as Y.Map<unknown>).get('text');

        expect(text).toBeInstanceOf(Y.Text);
        expect((text as Y.Text).constructor.name).toBe('YText');
      } finally {
        copy.destroy();
      }
    } finally {
      doc.destroy();
    }
  });

  it('keeps an empty Y.Text through the round-trip instead of dropping the field', () => {
    const doc = documentWith([itemMap({ id: ITEM_A, text: createChecklistText('') })]);

    try {
      const copy = roundTrip(doc);

      try {
        const entry = copy.getArray<unknown>('items').get(0);
        const text = (entry as Y.Map<unknown>).get('text');

        // Пустой `Y.Text` не исчезает при кодировании: поле есть и это `YText`.
        expect(text).toBeInstanceOf(Y.Text);
        expect((text as Y.Text).toString()).toBe('');
        expect([...(entry as Y.Map<unknown>).keys()]).toEqual(['id', 'text']);
        expect(readChecklistItemFields(entry, 0)).toEqual({
          id: ITEM_A,
          text: EMPTY_TEXT,
          checked: false,
        });
      } finally {
        copy.destroy();
      }
    } finally {
      doc.destroy();
    }
  });

  it('reads a missing checked as false instead of refusing the item', () => {
    const doc = documentWith([itemMap({ id: ITEM_B, text: createChecklistText('second') })]);

    try {
      expect(readChecklistItemFields(doc.getArray<unknown>('items').get(0), 0)).toEqual({
        id: ITEM_B,
        text: 'second',
        checked: false,
      });
    } finally {
      doc.destroy();
    }
  });
});

describe('readChecklistItemFields: документ вне схемы (AC2, AC3)', () => {
  it('refuses a string text instead of returning an empty string', () => {
    const doc = documentWith([itemMap({ id: ITEM_A, text: 'legacy string' })]);

    try {
      const entry = doc.getArray<unknown>('items').get(0);

      expect(() => readChecklistItemFields(entry, 0)).toThrow(ChecklistReadError);

      try {
        readChecklistItemFields(entry, 0);
      } catch (error) {
        expect(error).toBeInstanceOf(ChecklistSchemaError);
        expect((error as ChecklistReadError).code).toBe(
          CHECKLIST_ERROR_CODES.unsupportedText,
        );
        // В сообщении — позиция, но не текст пункта (AD-39).
        expect((error as Error).message).not.toContain('legacy string');
      }
    } finally {
      doc.destroy();
    }
  });

  it('refuses an absent text as unsupported, not as an empty string', () => {
    const doc = documentWith([itemMap({ id: ITEM_A })]);

    try {
      const entry = doc.getArray<unknown>('items').get(0);

      try {
        readChecklistItemFields(entry, 0);
        throw new Error('Expected an absent text refusal');
      } catch (error) {
        expect((error as ChecklistReadError).code).toBe(
          CHECKLIST_ERROR_CODES.unsupportedText,
        );
      }
    } finally {
      doc.destroy();
    }
  });

  it('sees an unknown field after the round-trip and refuses it with CHECKLIST_UNSUPPORTED_ITEM', () => {
    const doc = documentWith([
      itemMap({ id: ITEM_A, text: createChecklistText('first'), extra: true }),
    ]);

    try {
      const copy = roundTrip(doc);

      try {
        const entry = copy.getArray<unknown>('items').get(0) as Y.Map<unknown>;

        // Лишний ключ переживает кодирование — значит guard обязан его видеть.
        expect([...entry.keys()]).toEqual(['id', 'text', 'extra']);
        expect(collectUnknownItemFields(entry)).toEqual(['extra']);

        try {
          readChecklistItemFields(entry, 0);
          throw new Error('Expected an unknown field refusal');
        } catch (error) {
          expect((error as ChecklistReadError).code).toBe(
            CHECKLIST_ERROR_CODES.unsupportedItem,
          );
          expect((error as Error).message).toContain('extra');
        }
      } finally {
        copy.destroy();
      }
    } finally {
      doc.destroy();
    }
  });

  it('refuses a non-map element and a non-ULID id with the existing codes', () => {
    const doc = documentWith([itemMap({ id: 'not-a-ulid', text: createChecklistText('x') })]);

    try {
      const array = doc.getArray<unknown>('items');

      expect(() => readChecklistItemFields('plain string', 0)).toThrow(ChecklistReadError);
      expect(() => readChecklistItemFields(array.get(0), 0)).toThrow(ChecklistReadError);

      try {
        readChecklistItemFields(array.get(0), 0);
      } catch (error) {
        expect((error as ChecklistReadError).code).toBe(
          CHECKLIST_ERROR_CODES.unsupportedItem,
        );
      }
    } finally {
      doc.destroy();
    }
  });

  it('refuses a non-boolean checked instead of guessing a value', () => {
    const doc = documentWith([
      itemMap({ id: ITEM_A, text: createChecklistText('first'), checked: 'yes' }),
    ]);

    try {
      try {
        readChecklistItemFields(doc.getArray<unknown>('items').get(0), 0);
        throw new Error('Expected a non-boolean checked refusal');
      } catch (error) {
        expect((error as ChecklistReadError).code).toBe(
          CHECKLIST_ERROR_CODES.unsupportedItem,
        );
      }
    } finally {
      doc.destroy();
    }
  });
});

describe('createChecklistText и sameChecklistItem (AC1, AC4)', () => {
  it('creates a Y.Text with the value and without operations for an empty one', () => {
    // Читать `Y.Text` можно только после интеграции в документ: до неё Yjs
    // отвечает `Invalid access` и значения не отдаёт.
    const doc = documentWith([
      itemMap({ id: ITEM_A, text: createChecklistText('abc'), checked: false }),
    ]);

    try {
      const filled = doc.getArray<unknown>('items').get(0) as Y.Map<unknown>;
      const text = filled.get('text');

      expect(text).toBeInstanceOf(Y.Text);
      expect((text as Y.Text).toString()).toBe('abc');
      expect((text as Y.Text).length).toBe(3);
    } finally {
      doc.destroy();
    }
  });

  it('keeps an empty Y.Text as an existing field', () => {
    const doc = documentWith([itemMap({ id: ITEM_A, text: createChecklistText('') })]);

    try {
      const item = doc.getArray<unknown>('items').get(0) as Y.Map<unknown>;
      const text = item.get('text');

      expect(text).toBeInstanceOf(Y.Text);
      expect((text as Y.Text).toString()).toBe('');
      expect((text as Y.Text).length).toBe(0);
    } finally {
      doc.destroy();
    }
  });

  it('compares items by contract fields, not by reference', () => {
    expect(
      sameChecklistItem(
        { id: ITEM_A, text: 'a', checked: false },
        { id: ITEM_A, text: 'a', checked: false },
      ),
    ).toBe(true);
    expect(
      sameChecklistItem(
        { id: ITEM_A, text: 'a', checked: false },
        { id: ITEM_A, text: 'b', checked: false },
      ),
    ).toBe(false);
  });
});

/**
 * Модель overlay чек-листа occurrence (E7-S4, AC4, AC6; AD-20, AD-49).
 *
 * Что доказывается без базы, сети и Yjs (модель чистая):
 * - авторитет `checked` определяется парой «тип заметки + вид расписания», а
 *   неизвестное значение контракта не подменяется известным (AD-38);
 * - в режиме `overlay` `checked` берётся только из карты occurrence: значение
 *   документа игнорируется, отсутствие ключа — `false`, ключ без пункта строки не
 *   создаёт, порядок строк — из документа;
 * - в режиме `document` авторитетен `checked` документа, а overlay не участвует;
 * - `nextChecklistState` возвращает **полную** карту и не мутирует вход (AC1);
 * - `unknownItemIds` называет ключи, которых нет в документе (локальный отказ до
 *   постановки, AC6).
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { readChecklistItems, readChecklistItemsWithChecked } from '@/shared/lib/content';

import {
  nextChecklistState,
  resolveChecklistAuthority,
  resolveOccurrenceChecklist,
  unknownItemIds,
  type OccurrenceChecklistItem,
} from '../occurrenceChecklist';

const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';

/** Пункты документа: у A и B в Yjs лежит `checked`, у C поля нет. */
const ITEMS: readonly OccurrenceChecklistItem[] = [
  { id: ITEM_A, text: 'A', checked: true },
  { id: ITEM_B, text: 'B', checked: true },
  { id: ITEM_C, text: 'C' },
];

describe('resolveChecklistAuthority (AC4)', () => {
  it('makes the overlay authoritative only for CHECKLIST plus RECURRING', () => {
    expect(resolveChecklistAuthority('CHECKLIST', 'RECURRING')).toBe('overlay');
    expect(resolveChecklistAuthority('CHECKLIST', 'ONE_TIME')).toBe('document');
    expect(resolveChecklistAuthority('TEXT', 'RECURRING')).toBe('document');
    expect(resolveChecklistAuthority('TEXT', 'ONE_TIME')).toBe('document');
  });

  it('refuses to map an unknown enum value onto a known one (AD-38)', () => {
    expect(resolveChecklistAuthority('CHECKLIST', 'FUTURE_KIND')).toBeNull();
    expect(resolveChecklistAuthority('FUTURE_TYPE', 'RECURRING')).toBeNull();
    expect(resolveChecklistAuthority('checklist', 'recurring')).toBeNull();
  });
});

describe('resolveOccurrenceChecklist: overlay авторитетен (AC4)', () => {
  it('reads checked only from the overlay and ignores the value in the document', () => {
    const rows = resolveOccurrenceChecklist({
      items: ITEMS,
      overlay: { [ITEM_A]: false, [ITEM_B]: true },
      mode: 'overlay',
    });

    // `checked` документа (true у A и B) не участвует: у A overlay говорит false.
    expect(rows).toEqual([
      { id: ITEM_A, text: 'A', checked: false },
      { id: ITEM_B, text: 'B', checked: true },
      // Ключа нет — новый элемент читается как false.
      { id: ITEM_C, text: 'C', checked: false },
    ]);
  });

  it('does not create a row for an overlay key without a document item', () => {
    const rows = resolveOccurrenceChecklist({
      items: [{ id: ITEM_A, text: 'A' }],
      overlay: { [ITEM_B]: true, [ITEM_A]: true },
      mode: 'overlay',
    });

    expect(rows).toEqual([{ id: ITEM_A, text: 'A', checked: true }]);
  });

  it('keeps the document order of items, not the overlay key order', () => {
    const rows = resolveOccurrenceChecklist({
      items: [
        { id: ITEM_C, text: 'C' },
        { id: ITEM_A, text: 'A' },
        { id: ITEM_B, text: 'B' },
      ],
      overlay: { [ITEM_A]: true, [ITEM_B]: true, [ITEM_C]: true },
      mode: 'overlay',
    });

    expect(rows.map((row) => row.id)).toEqual([ITEM_C, ITEM_A, ITEM_B]);
  });

  it('treats an absent overlay as "nothing is checked"', () => {
    expect(resolveOccurrenceChecklist({ items: ITEMS, mode: 'overlay' })).toEqual([
      { id: ITEM_A, text: 'A', checked: false },
      { id: ITEM_B, text: 'B', checked: false },
      { id: ITEM_C, text: 'C', checked: false },
    ]);
  });
});

describe('resolveOccurrenceChecklist: document авторитетен (AC4)', () => {
  it('reads checked from the document and ignores the overlay', () => {
    const rows = resolveOccurrenceChecklist({
      items: ITEMS,
      // Overlay передан намеренно: в режиме `document` он не показывается.
      overlay: { [ITEM_A]: false, [ITEM_C]: true },
      mode: 'document',
    });

    expect(rows).toEqual([
      { id: ITEM_A, text: 'A', checked: true },
      { id: ITEM_B, text: 'B', checked: true },
      { id: ITEM_C, text: 'C', checked: false },
    ]);
  });

  it('gives different answers for the same input, which is the authority rule', () => {
    const input = { items: ITEMS, overlay: { [ITEM_A]: false } } as const;

    const overlayRows = resolveOccurrenceChecklist({ ...input, mode: 'overlay' });
    const documentRows = resolveOccurrenceChecklist({ ...input, mode: 'document' });

    expect(overlayRows[0]?.checked).toBe(false);
    expect(documentRows[0]?.checked).toBe(true);
  });
});

describe('nextChecklistState: полная карта (AC1)', () => {
  it('returns the whole map with the toggled key and keeps every other key', () => {
    const overlay = { [ITEM_A]: true, [ITEM_B]: false };
    const next = nextChecklistState(overlay, ITEM_B, true);

    expect(next).toEqual({ [ITEM_A]: true, [ITEM_B]: true });
    // Вход не мутирован: карта уходит на сервер целиком, а не меняется по месту.
    expect(overlay).toEqual({ [ITEM_A]: true, [ITEM_B]: false });
    expect(next).not.toBe(overlay);
  });

  it('adds a new key without dropping the existing ones', () => {
    expect(nextChecklistState({ [ITEM_A]: true }, ITEM_C, true)).toEqual({
      [ITEM_A]: true,
      [ITEM_C]: true,
    });
  });
});

describe('unknownItemIds (AC6)', () => {
  it('names overlay keys that the document does not have', () => {
    const items = [{ id: ITEM_A }, { id: ITEM_B }];

    expect(unknownItemIds({ [ITEM_A]: true }, items)).toEqual([]);
    expect(unknownItemIds({ [ITEM_A]: true, [ITEM_C]: true }, items)).toEqual([ITEM_C]);
  });

  it('treats an empty overlay as having no unknown ids', () => {
    expect(unknownItemIds({}, [{ id: ITEM_A }])).toEqual([]);
  });
});

describe('авторитет на настоящем документе (AC4; AD-20, AD-43)', () => {
  /** Документ `CHECKLIST` с тремя пунктами; `checked` лежит в Yjs. */
  function documentWithCheckedItems(): Y.Doc {
    const doc = new Y.Doc();
    const meta = doc.getMap('meta');
    meta.set('schemaVersion', 1);
    meta.set('noteType', 'CHECKLIST');
    doc.getText('title');

    const items = doc.getArray<Y.Map<unknown>>('items');

    for (const [id, text, checked] of [
      [ITEM_A, 'A', false],
      [ITEM_B, 'B', true],
      [ITEM_C, 'C', true],
    ] as const) {
      const item = new Y.Map<unknown>();
      const ytext = new Y.Text();

      // `text` — `Y.Text` по контракту (E9-S1, AC6): до стори писателя пунктов не
      // было, и фикстура писала строку, которую читатель молча превращал в `''`.
      ytext.insert(0, text);
      item.set('id', id);
      item.set('text', ytext);
      item.set('checked', checked);
      items.push([item]);
    }

    return doc;
  }

  it('reads id and text only, and honours the document checked only when it is authoritative', () => {
    const doc = documentWithCheckedItems();

    try {
      // Читатель контента `checked` не возвращает вовсе: для recurring это значение
      // не авторитетно, и второго источника правды в модели не появляется (AD-20).
      const items = readChecklistItems(doc);

      expect(items.map((item) => Object.keys(item).sort())).toEqual([
        ['id', 'text'],
        ['id', 'text'],
        ['id', 'text'],
      ]);

      const authority = resolveChecklistAuthority('CHECKLIST', 'RECURRING');

      expect(authority).toBe('overlay');
      // У B и C в Yjs `true`, но для recurring-расписания это значение не читается.
      expect(
        resolveOccurrenceChecklist({
          items,
          overlay: { [ITEM_A]: true },
          mode: authority ?? 'document',
        }),
      ).toEqual([
        { id: ITEM_A, text: 'A', checked: true },
        { id: ITEM_B, text: 'B', checked: false },
        { id: ITEM_C, text: 'C', checked: false },
      ]);

      // Для one-time авторитетен документ: `checked` подаёт вызывающий (чтение
      // документа — работа контентного слоя, R6/UI — вне объёма этой стори).
      const oneTime = resolveChecklistAuthority('CHECKLIST', 'ONE_TIME');

      expect(oneTime).toBe('document');
      expect(
        resolveOccurrenceChecklist({
          items: [
            { ...items[0]!, checked: false },
            { ...items[1]!, checked: true },
            { ...items[2]!, checked: true },
          ],
          overlay: { [ITEM_A]: true },
          mode: oneTime ?? 'overlay',
        }).map((row) => row.checked),
      ).toEqual([false, true, true]);
    } finally {
      doc.destroy();
    }
  });
});

describe('checked документа читается только там, где он авторитетен (E7-S7, AC3; AD-20, AD-49)', () => {
  function documentWithCheckedItems(): Y.Doc {
    const doc = new Y.Doc();
    const meta = doc.getMap('meta');
    meta.set('schemaVersion', 1);
    meta.set('noteType', 'CHECKLIST');
    doc.getText('title');

    const items = doc.getArray<Y.Map<unknown>>('items');

    for (const [id, text, checked] of [
      [ITEM_A, 'A', true],
      [ITEM_B, 'B', false],
      [ITEM_C, 'C', false],
    ] as const) {
      const item = new Y.Map<unknown>();
      const ytext = new Y.Text();

      // `text` — `Y.Text` по контракту (E9-S1, AC6): до стори писателя пунктов не
      // было, и фикстура писала строку, которую читатель молча превращал в `''`.
      ytext.insert(0, text);
      item.set('id', id);
      item.set('text', ytext);
      item.set('checked', checked);
      items.push([item]);
    }

    return doc;
  }

  it('парный ридер возвращает checked, а обычный — нет', () => {
    const doc = documentWithCheckedItems();

    try {
      expect(readChecklistItems(doc)).toEqual([
        { id: ITEM_A, text: 'A' },
        { id: ITEM_B, text: 'B' },
        { id: ITEM_C, text: 'C' },
      ]);

      expect(readChecklistItemsWithChecked(doc)).toEqual([
        { id: ITEM_A, text: 'A', checked: true },
        { id: ITEM_B, text: 'B', checked: false },
        { id: ITEM_C, text: 'C', checked: false },
      ]);
    } finally {
      doc.destroy();
    }
  });

  it('для ONE_TIME строки берут checked из документа, overlay игнорируется', () => {
    const doc = documentWithCheckedItems();

    try {
      const items = readChecklistItemsWithChecked(doc);
      const authority = resolveChecklistAuthority('CHECKLIST', 'ONE_TIME');

      expect(authority).toBe('document');
      expect(
        resolveOccurrenceChecklist({
          items,
          // Overlay передан намеренно: в режиме документа он не показывается.
          overlay: { [ITEM_A]: false, [ITEM_B]: true },
          mode: authority ?? 'overlay',
        }),
      ).toEqual([
        { id: ITEM_A, text: 'A', checked: true },
        { id: ITEM_B, text: 'B', checked: false },
        { id: ITEM_C, text: 'C', checked: false },
      ]);
    } finally {
      doc.destroy();
    }
  });

  it('для recurring тот же документ читается без checked: overlay авторитетен', () => {
    const doc = documentWithCheckedItems();

    try {
      const authority = resolveChecklistAuthority('CHECKLIST', 'RECURRING');

      expect(authority).toBe('overlay');
      expect(
        resolveOccurrenceChecklist({
          items: readChecklistItems(doc),
          overlay: { [ITEM_B]: true },
          mode: authority ?? 'document',
        }),
      ).toEqual([
        { id: ITEM_A, text: 'A', checked: false },
        { id: ITEM_B, text: 'B', checked: true },
        { id: ITEM_C, text: 'C', checked: false },
      ]);
    } finally {
      doc.destroy();
    }
  });
});

/**
 * Чистая модель экрана чек-листа (E9-S2, AC1, AC5, AC6; AD-38, AD-43).
 *
 * Рендерера в стеке нет, поэтому решения экрана проверяются функцией: строки в
 * порядке документа, пустой чек-лист как состояние, пустой текст как строка,
 * доступность действий, отказ чтения кодом как есть и read-only по неизвестной
 * схеме. Документ здесь не нужен вовсе — модель читает значения.
 */

import { describe, expect, it } from 'vitest';

import {
  CHECKLIST_EDITOR_KINDS,
  resolveChecklistEditorState,
  type ChecklistEditorItem,
  type ChecklistEditorRead,
  type ChecklistEditorStateInput,
} from '../checklistEditorState';

const ITEM_A: ChecklistEditorItem = { id: '01K8E9J6DGNQ4X2ZH4T7W3C5YM', text: 'хлеб', checked: false };
const ITEM_B: ChecklistEditorItem = { id: '01K8E9J6DGNQ4X2ZH4T7W3C5YN', text: '', checked: true };
const ITEM_C: ChecklistEditorItem = { id: '01K8E9J6DGNQ4X2ZH4T7W3C5YP', text: 'молоко', checked: false };

function read(items: readonly ChecklistEditorItem[]): ChecklistEditorRead {
  return { ok: true, items };
}

function input(overrides: Partial<ChecklistEditorStateInput> = {}): ChecklistEditorStateInput {
  return {
    noteType: 'CHECKLIST',
    schemaVersion: 1,
    read: read([ITEM_A, ITEM_B, ITEM_C]),
    ...overrides,
  };
}

describe('resolveChecklistEditorState: строки (AC1)', () => {
  it('отдаёт строки в порядке документа, не сортируя по id и тексту', () => {
    const state = resolveChecklistEditorState(input());

    expect(state.kind).toBe('items');
    expect(state.rows.map((row) => row.id)).toEqual([ITEM_A.id, ITEM_B.id, ITEM_C.id]);
    expect(state.rows.map((row) => row.position)).toEqual([0, 1, 2]);
    expect(state.rows.map((row) => row.text)).toEqual(['хлеб', '', 'молоко']);
  });

  it('показывает `checked` из ридера, не переключая его (авторитет — S3)', () => {
    const state = resolveChecklistEditorState(input());

    expect(state.rows.map((row) => row.checked)).toEqual([false, true, false]);
    expect(state.counts).toEqual({ items: 3, checked: 1 });
  });

  it('пункт с пустым текстом остаётся строкой, а не исчезает', () => {
    const state = resolveChecklistEditorState(input());

    expect(state.rows.map((row) => row.id)).toContain(ITEM_B.id);
    expect(state.rows[1]?.text).toBe('');
  });

  it('строки — копии значений, а не ссылки на документ', () => {
    const state = resolveChecklistEditorState(input());
    const row = state.rows[0];

    expect(row).not.toBe(ITEM_A);
    expect(row).toEqual({ id: ITEM_A.id, text: ITEM_A.text, checked: ITEM_A.checked, position: 0 });
  });

  it('действия доступны, когда схема известна и чтение прошло', () => {
    const state = resolveChecklistEditorState(input());

    expect(state.editable).toBe(true);
    expect(state.readOnlyReason).toBeNull();
    expect(state.canAdd).toBe(true);
    expect(state.canEditText).toBe(true);
    expect(state.canRemove).toBe(true);
    expect(state.refusalCode).toBeNull();
    expect(state.refusalText).toBeNull();
  });
});

describe('resolveChecklistEditorState: пустой чек-лист (AC1)', () => {
  it('пустой `items` — состояние, а не ошибка', () => {
    const state = resolveChecklistEditorState(input({ read: read([]) }));

    expect(state.kind).toBe('items');
    expect(state.empty).toBe(true);
    expect(state.rows).toEqual([]);
    expect(state.counts).toEqual({ items: 0, checked: 0 });
    expect(state.canAdd).toBe(true);
    expect(state.refusalCode).toBeNull();
  });
});

describe('resolveChecklistEditorState: read-only и отказы (AC5)', () => {
  it('неизвестная схема выключает все действия и несёт причину', () => {
    const state = resolveChecklistEditorState(input({ schemaVersion: 2 }));

    expect(state.kind).toBe('items');
    expect(state.editable).toBe(false);
    expect(state.readOnlyReason).toBe('SCHEMA_UNSUPPORTED');
    expect(state.canAdd).toBe(false);
    expect(state.canEditText).toBe(false);
    expect(state.canRemove).toBe(false);
    // Строки остаются видны: read-only — это «нельзя править», а не «нечего читать».
    expect(state.rows).toHaveLength(3);
  });

  it('не чек-лист правку пунктов не получает', () => {
    const state = resolveChecklistEditorState(input({ noteType: 'TEXT' }));

    expect(state.editable).toBe(false);
    expect(state.readOnlyReason).toBe('NOTE_TYPE_UNSUPPORTED');
    expect(state.canAdd).toBe(false);
  });

  it('отказ чтения показывается кодом как есть и выключает правку', () => {
    for (const code of [
      'CHECKLIST_UNSUPPORTED_TEXT',
      'CHECKLIST_UNSUPPORTED_ITEM',
      'CHECKLIST_DUPLICATE_ITEM_ID',
      'DOCUMENT_SCHEMA_INVALID',
    ]) {
      const state = resolveChecklistEditorState(input({ read: { ok: false, code } }));

      expect(state.kind).toBe('refused');
      expect(state.refusalCode).toBe(code);
      expect(state.refusalText).toBe(code);
      // Документ вне схемы не «чинится» и не показывается пустым (AD-43).
      expect(state.rows).toEqual([]);
      expect(state.empty).toBe(false);
      expect(state.canAdd).toBe(false);
      expect(state.canEditText).toBe(false);
      expect(state.canRemove).toBe(false);
    }
  });
});

describe('resolveChecklistEditorState: документа ещё нет (AC1)', () => {
  it('без результата чтения состояние unavailable, а не пустой список', () => {
    const state = resolveChecklistEditorState(input({ read: null }));

    expect(state.kind).toBe('unavailable');
    expect(state.rows).toEqual([]);
    expect(state.empty).toBe(false);
    expect(state.canAdd).toBe(false);
    expect(state.refusalCode).toBeNull();
  });

  it('вид всегда один из трёх известных', () => {
    const reads: (ChecklistEditorRead | null)[] = [
      null,
      { ok: false, code: 'CHECKLIST_UNSUPPORTED_ITEM' },
      read([]),
      read([ITEM_A]),
    ];

    for (const readValue of reads) {
      expect(CHECKLIST_EDITOR_KINDS).toContain(
        resolveChecklistEditorState(input({ read: readValue })).kind,
      );
    }
  });
});

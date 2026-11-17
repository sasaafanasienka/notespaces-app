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
    // E9-S3: строка получила доступность перестановки и следующее значение отметки
    // — это решение модели, а не `disabled`-логика в разметке (AC5).
    expect(row).toEqual({
      id: ITEM_A.id,
      text: ITEM_A.text,
      checked: ITEM_A.checked,
      position: 0,
      canMoveUp: false,
      canMoveDown: true,
      nextChecked: true,
    });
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

/*
 * E9-S3: перестановка и отметка (AC1, AC3, AC4, AC5; AD-20, AD-49). Модель решает,
 * что доступно: первый пункт не поднимается, последний не опускается, переключатель
 * работает только там, где документ авторитетен.
 */
describe('resolveChecklistEditorState: перестановка и режим отметки (AC3–AC5)', () => {
  it('доступность перестановки — по позиции: первый вверх нельзя, последний вниз нельзя', () => {
    const state = resolveChecklistEditorState(input());

    expect(state.rows.map((row) => row.canMoveUp)).toEqual([false, true, true]);
    expect(state.rows.map((row) => row.canMoveDown)).toEqual([true, true, false]);
  });

  it('перестановка выключается вместе с правкой: read-only не двигает пункты', () => {
    const state = resolveChecklistEditorState(input({ schemaVersion: 2 }));

    expect(state.rows.every((row) => !row.canMoveUp && !row.canMoveDown)).toBe(true);
  });

  it('документный режим: переключатель доступен, следующее значение — инверсия', () => {
    const state = resolveChecklistEditorState(input({ checkMode: 'document' }));

    expect(state.checkMode).toBe('document');
    expect(state.canToggle).toBe(true);
    expect(state.rows.map((row) => row.nextChecked)).toEqual([true, false, true]);
  });

  it('overlay-режим: документ не авторитетен, переключатель недоступен', () => {
    const state = resolveChecklistEditorState(input({ checkMode: 'overlay' }));

    expect(state.checkMode).toBe('overlay');
    expect(state.canToggle).toBe(false);
    // Порядок — свойство документа, поэтому перестановка остаётся доступной.
    expect(state.canEditText).toBe(true);
    expect(state.rows[1]?.canMoveUp).toBe(true);
  });

  it('режим вне контракта: переключатель недоступен, действий отметки нет', () => {
    const state = resolveChecklistEditorState(input({ checkMode: 'unsupported' }));

    expect(state.checkMode).toBe('unsupported');
    expect(state.canToggle).toBe(false);
  });

  it('без явного режима — документный, как в S2 (обратная совместимость модели)', () => {
    const state = resolveChecklistEditorState(input());

    expect(state.checkMode).toBe('document');
    expect(state.canToggle).toBe(true);
  });

  it('отказ чтения и недоступный документ переключатель не включают', () => {
    for (const readValue of [null, { ok: false as const, code: 'CHECKLIST_DUPLICATE_ITEM_ID' }]) {
      const state = resolveChecklistEditorState(input({ read: readValue, checkMode: 'document' }));

      expect(state.canToggle).toBe(false);
    }
  });
});

describe('resolveChecklistEditorState: «сохранено, но не передано» (E9-S5, AC1)', () => {
  it('передаёт флаг сессии в состояние экрана, не отбирая действий', () => {
    const state = resolveChecklistEditorState(input({ pendingSend: true }));

    // Это состояние, а не отказ: строки и действия остаются на месте (AD-47).
    expect(state.pendingSend).toBe(true);
    expect(state.kind).toBe('items');
    expect(state.rows).toHaveLength(3);
    expect(state.canAdd).toBe(true);
    expect(state.canEditText).toBe(true);
    expect(state.readOnlyReason).toBeNull();
    expect(state.refusalCode).toBeNull();
  });

  it('без флага (и на отказе чтения) состояние — «передано», поведение S2–S4', () => {
    expect(resolveChecklistEditorState(input()).pendingSend).toBe(false);
    expect(
      resolveChecklistEditorState(input({ read: null, pendingSend: false })).pendingSend,
    ).toBe(false);
    expect(
      resolveChecklistEditorState(input({ read: { ok: false, code: 'CHECKLIST_UNSUPPORTED_TEXT' } }))
        .pendingSend,
    ).toBe(false);
  });
});

describe('resolveChecklistEditorState: политика варианта A (E10-S3, AC2, AC6)', () => {
  it('при одном чужом клиенте перестановка запрещена у всех строк', () => {
    const state = resolveChecklistEditorState(input({ peerCount: 1 }));

    expect(state.rows.map((row) => row.canMoveUp)).toEqual([false, false, false]);
    expect(state.rows.map((row) => row.canMoveDown)).toEqual([false, false, false]);
    expect(state.canReorder).toBe(false);
  });

  it('совместная правка не выключает остальные действия', () => {
    const alone = resolveChecklistEditorState(input({ peerCount: 0 }));
    const withPeer = resolveChecklistEditorState(input({ peerCount: 1 }));

    expect(withPeer.canAdd).toBe(alone.canAdd);
    expect(withPeer.canEditText).toBe(alone.canEditText);
    expect(withPeer.canRemove).toBe(alone.canRemove);
    expect(withPeer.canToggle).toBe(alone.canToggle);
    expect(withPeer.editable).toBe(true);
    expect(withPeer.refusalCode).toBeNull();
  });

  it('без клиентов доступность снова по позиции, а `canReorder` истинен', () => {
    const state = resolveChecklistEditorState(input({ peerCount: 0 }));

    expect(state.rows.map((row) => row.canMoveUp)).toEqual([false, true, true]);
    expect(state.rows.map((row) => row.canMoveDown)).toEqual([true, true, false]);
    expect(state.canReorder).toBe(true);
  });

  it('поле `peerCount` необязательно: без него поведение E9', () => {
    const state = resolveChecklistEditorState(input());

    expect(state.canReorder).toBe(true);
    expect(state.rows[1]?.canMoveUp).toBe(true);
  });

  it('сигнал снялся — действие вернулось без ручного сброса (AC6)', () => {
    const blocked = resolveChecklistEditorState(input({ peerCount: 2 }));
    const released = resolveChecklistEditorState(input({ peerCount: 0 }));

    expect(blocked.canReorder).toBe(false);
    // Одна и та же модель, разные входы: состояние — следствие сигнала, а не
    // сохранённый флаг, который надо «разблокировать».
    expect(released.canReorder).toBe(true);
    expect(released.rows[1]?.canMoveUp).toBe(true);
  });

  it('read-only и отказ чтения перестановку не включают и без клиентов', () => {
    expect(resolveChecklistEditorState(input({ schemaVersion: 2 })).canReorder).toBe(false);
    expect(
      resolveChecklistEditorState(input({ read: { ok: false, code: 'CHECKLIST_DUPLICATE_ITEM_ID' } }))
        .canReorder,
    ).toBe(false);
    expect(resolveChecklistEditorState(input({ read: null })).canReorder).toBe(false);
  });

  it('peerCount не читает документ: строки прежние, `checked` не меняется', () => {
    const state = resolveChecklistEditorState(input({ peerCount: 3 }));

    expect(state.rows.map((row) => row.id)).toEqual([ITEM_A.id, ITEM_B.id, ITEM_C.id]);
    expect(state.rows.map((row) => row.checked)).toEqual([false, true, false]);
    expect(state.counts).toEqual({ items: 3, checked: 1 });
  });
});

/*
 * E10-S4: коллизия входящего апдейта (AC4, AC5; AD-38, AD-43). Документ клиента
 * валиден — отвергнут чужой апдейт, поэтому строки остаются, а правка выключена
 * целиком: read-only значит «ни одного действия», а не «кроме отметки».
 */
describe('resolveChecklistEditorState: коллизия входящего апдейта (E10-S4, AC4, AC5)', () => {
  const COLLISION = 'CHECKLIST_DUPLICATE_ITEM_ID';

  it('выключает все действия, но строки остаются видимыми', () => {
    const state = resolveChecklistEditorState(input({ collisionCode: COLLISION }));

    expect(state.kind).toBe('items');
    expect(state.collisionCode).toBe(COLLISION);
    expect(state.editable).toBe(false);
    expect(state.canAdd).toBe(false);
    expect(state.canEditText).toBe(false);
    expect(state.canRemove).toBe(false);
    expect(state.canToggle).toBe(false);
    expect(state.canReorder).toBe(false);
    expect(state.rows.every((row) => !row.canMoveUp && !row.canMoveDown)).toBe(true);
    // Пустое состояние не подменяется: пункты не исчезают из-за отказа.
    expect(state.rows.map((row) => row.id)).toEqual([ITEM_A.id, ITEM_B.id, ITEM_C.id]);
    expect(state.counts).toEqual({ items: 3, checked: 1 });
    expect(state.empty).toBe(false);
    // Причина схемы не подменяется: коллизия — не read-only по схеме.
    expect(state.readOnlyReason).toBeNull();
    expect(state.refusalCode).toBeNull();
  });

  it('снятие кода возвращает действия без ручного сброса (AC6)', () => {
    const blocked = resolveChecklistEditorState(input({ collisionCode: COLLISION }));
    const released = resolveChecklistEditorState(input({ collisionCode: null }));

    expect(blocked.editable).toBe(false);
    expect(released.collisionCode).toBeNull();
    expect(released.editable).toBe(true);
    expect(released.canAdd).toBe(true);
    expect(released.canReorder).toBe(true);
    expect(released.rows[1]?.canMoveUp).toBe(true);
  });

  it('без поля поведение E9: `collisionCode` — null, правка доступна', () => {
    const state = resolveChecklistEditorState(input());

    expect(state.collisionCode).toBeNull();
    expect(state.editable).toBe(true);
  });

  it('коллизия не включает действия и на read-only по схеме', () => {
    const state = resolveChecklistEditorState(
      input({ schemaVersion: 2, collisionCode: COLLISION }),
    );

    expect(state.editable).toBe(false);
    expect(state.readOnlyReason).toBe('SCHEMA_UNSUPPORTED');
    expect(state.canAdd).toBe(false);
    expect(state.canReorder).toBe(false);
  });
});

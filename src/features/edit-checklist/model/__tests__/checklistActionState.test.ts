/**
 * Состояние действия чек-листа (E9-S2, AC2–AC4; AD-38, AD-41).
 *
 * Чистая функция без React: три состояния (`idle|pending|failed`), разрешение
 * модели и код отказа как есть. Рендерера в стеке нет, поэтому «кнопка выключена,
 * пока запрос в полёте» и «отказ показывается кодом» проверяются здесь.
 */

import { describe, expect, it } from 'vitest';

import {
  CHECKLIST_ACTIONS,
  CHECKLIST_ACTION_STATUSES,
  CHECKLIST_ACTION_TEXTS,
  CHECKLIST_CHECK_ACTIONS,
  canRunChecklistAction,
  checklistActionStatus,
  checklistCheckAction,
  checklistReorderReason,
  resolveChecklistActionState,
} from '../checklistActionState';
import type { ChecklistEditorState, NoteChecklistMutationResult } from '@/entities/note';

/**
 * Готовое состояние экрана — тот же контракт, что отдаёт `checklistEditorState`.
 *
 * Собирается литералом, а не вызовом модели: тест проверяет срез действий, а не
 * повторно модель (она проверена своим тестом), и не тянет за собой рендер.
 */
function editorState(overrides: Partial<ChecklistEditorState> = {}): ChecklistEditorState {
  return {
    kind: 'items',
    rows: [],
    counts: { items: 0, checked: 0 },
    empty: true,
    editable: true,
    readOnlyReason: null,
    refusalCode: null,
    refusalText: null,
    canAdd: true,
    canEditText: true,
    canRemove: true,
    // E9-S3: режим авторитета и доступность отметки появились в состоянии экрана.
    // Литерал дополнен двумя полями — существующие ожидания не менялись.
    checkMode: 'document',
    canToggle: true,
    // E9-S5: состояние «ещё не передано» появилось в состоянии экрана; здесь его
    // нет (правка отправлена), и срез действий от него не зависит.
    pendingSend: false,
    // E10-S3: общий запрет перестановки появился в состоянии экрана (сосед в
    // заметке). Литерал дополнен полем — существующие ожидания не менялись:
    // по умолчанию переставлять можно, как в E9.
    canReorder: true,
    // E10-S4: код коллизии входящего апдейта появился в состоянии экрана.
    // Литерал дополнен полем (коллизии нет) — существующие ожидания не менялись.
    collisionCode: null,
    ...overrides,
  };
}

/** Правка разрешена: в документе есть пункт. */
const EDITABLE = editorState();

/** То же, но схема неизвестна: действий нет (AC5). */
const READ_ONLY = editorState({
  editable: false,
  readOnlyReason: 'SCHEMA_UNSUPPORTED',
  canAdd: false,
  canEditText: false,
  canRemove: false,
  canToggle: false,
  // E10-S3: read-only запрещает и перестановку — поле добавлено в литерал.
  canReorder: false,
});

/** Отказ чтения: документ вне v1. */
const REFUSED = editorState({
  kind: 'refused',
  empty: false,
  editable: false,
  refusalCode: 'CHECKLIST_UNSUPPORTED_TEXT',
  refusalText: 'CHECKLIST_UNSUPPORTED_TEXT',
  canAdd: false,
  canEditText: false,
  canRemove: false,
  canToggle: false,
  // E10-S3: отказ чтения запрещает и перестановку — поле добавлено в литерал.
  canReorder: false,
});

describe('resolveChecklistActionState: три состояния (AD-41)', () => {
  it('idle: действие активно ровно настолько, насколько разрешила модель', () => {
    expect(resolveChecklistActionState({ action: 'add', status: 'idle', code: null, editor: EDITABLE }).enabled).toBe(true);
    expect(resolveChecklistActionState({ action: 'add', status: 'idle', code: null, editor: READ_ONLY }).enabled).toBe(false);
    expect(resolveChecklistActionState({ action: 'add', status: 'idle', code: null, editor: REFUSED }).enabled).toBe(false);
  });

  it('pending выключает действие: одно нажатие — одно изменение (AC2, AC4)', () => {
    for (const action of CHECKLIST_ACTIONS) {
      const state = resolveChecklistActionState({ action, status: 'pending', code: null, editor: EDITABLE });

      expect(state.enabled).toBe(false);
      expect(state.failureText).toBeNull();
    }
  });

  it('failed показывает код как есть и не запрещает повтор', () => {
    const state = resolveChecklistActionState({
      action: 'add',
      status: 'failed',
      code: 'DOCUMENT_TOO_LARGE',
      editor: EDITABLE,
    });

    expect(state.code).toBe('DOCUMENT_TOO_LARGE');
    expect(state.failureText).toBe('DOCUMENT_TOO_LARGE');
    // Повтор после отказа — дело пользователя, а не запрет экрана.
    expect(state.enabled).toBe(true);
  });

  it('failed без кода не оставляет пустую строку', () => {
    const state = resolveChecklistActionState({
      action: 'remove',
      status: 'failed',
      code: null,
      editor: EDITABLE,
    });

    expect(state.failureText).toBe(CHECKLIST_ACTION_TEXTS.failed);
    expect((state.failureText ?? '').trim().length).toBeGreaterThan(0);
  });

  it('состояний ровно три, и неизвестных не бывает', () => {
    expect(CHECKLIST_ACTION_STATUSES).toEqual(['idle', 'pending', 'failed']);
  });
});

describe('canRunChecklistAction: разрешение модели (AC2–AC5)', () => {
  it('три действия читают три boolean модели', () => {
    expect(canRunChecklistAction(EDITABLE, 'add')).toBe(EDITABLE.canAdd);
    expect(canRunChecklistAction(EDITABLE, 'editText')).toBe(EDITABLE.canEditText);
    expect(canRunChecklistAction(EDITABLE, 'remove')).toBe(EDITABLE.canRemove);
  });

  it('неизвестная схема и отказ чтения выключают всё', () => {
    for (const editor of [READ_ONLY, REFUSED]) {
      for (const action of CHECKLIST_ACTIONS) {
        expect(canRunChecklistAction(editor, action)).toBe(false);
      }
    }
  });
});

describe('checklistActionStatus: исход порта (AD-38)', () => {
  it('успех — idle без кода', () => {
    const result: NoteChecklistMutationResult = {
      ok: true,
      seq: 7,
      sent: true,
      itemIds: ['01K8E9J6DGNQ4X2ZH4T7W3C5YM'],
      itemCount: 1,
      bytes: 12,
    };

    expect(checklistActionStatus(result)).toEqual({ status: 'idle', code: null });
  });

  it('отказ — failed с кодом как есть, без маппинга', () => {
    for (const code of [
      'SCHEMA_UNSUPPORTED',
      'DOCUMENT_TOO_LARGE',
      'CHECKLIST_DUPLICATE_ITEM_ID',
      'SESSION_CLOSED',
    ] as const) {
      expect(checklistActionStatus({ ok: false, code })).toEqual({ status: 'failed', code });
    }
  });
});

describe('подписи действий (AC2, AC4, AC6)', () => {
  it('кнопки подписаны словарём, а не литералами', () => {
    expect(resolveChecklistActionState({ action: 'add', status: 'idle', code: null, editor: EDITABLE }).label).toBe(
      CHECKLIST_ACTION_TEXTS.add,
    );
    expect(
      resolveChecklistActionState({ action: 'remove', status: 'idle', code: null, editor: EDITABLE }).label,
    ).toBe(CHECKLIST_ACTION_TEXTS.remove);
    // У поля ввода подписи-кнопки нет: словарь даёт accessibilityLabel.
    expect(
      resolveChecklistActionState({ action: 'editText', status: 'idle', code: null, editor: EDITABLE }).label,
    ).toBe(CHECKLIST_ACTION_TEXTS.textLabel);
    expect(
      resolveChecklistActionState({ action: 'moveUp', status: 'idle', code: null, editor: EDITABLE }).label,
    ).toBe(CHECKLIST_ACTION_TEXTS.moveUp);
    expect(
      resolveChecklistActionState({ action: 'moveDown', status: 'idle', code: null, editor: EDITABLE }).label,
    ).toBe(CHECKLIST_ACTION_TEXTS.moveDown);
    expect(
      resolveChecklistActionState({ action: 'toggle', status: 'idle', code: null, editor: EDITABLE }).label,
    ).toBe(CHECKLIST_ACTION_TEXTS.toggleOn);
  });
});

/*
 * E9-S3: куда идёт отметка (AC3, AC4; AD-20, AD-38, AD-49). Функция — перевод
 * ответа `resolveChecklistAuthority` в решение действия; сам ответ приходит
 * аргументом, поэтому второго резолвера в срезе нет.
 */
describe('checklistCheckAction: один авторитет `checked` (AC3, AC4)', () => {
  it('расписания нет — документ (контракт: no schedule → checked authoritative)', () => {
    const action = checklistCheckAction({ scheduleKind: null, authority: null });

    expect(action.mode).toBe('document');
    expect(action.canCheck).toBe(true);
    expect(action.code).toBeNull();
    expect(action.reason).toBeNull();
  });

  it('ONE_TIME — документ', () => {
    const action = checklistCheckAction({ scheduleKind: 'ONE_TIME', authority: 'document' });

    expect(action.mode).toBe('document');
    expect(action.canCheck).toBe(true);
  });

  it('CHECKLIST + RECURRING — overlay и без записи в документ', () => {
    const action = checklistCheckAction({ scheduleKind: 'RECURRING', authority: 'overlay' });

    expect(action.mode).toBe('overlay');
    // Экран заметки не имеет выбранного дня: документ здесь не пишется вовсе.
    expect(action.canCheck).toBe(false);
    expect(action.code).toBeNull();
    expect(action.reason).toBe(CHECKLIST_ACTION_TEXTS.overlay);
    expect(action.reason ?? '').not.toContain('checklistState');
  });

  it('неизвестная пара — unsupported с кодом, а не «наверное, документ» (AD-38)', () => {
    for (const scheduleKind of ['FUTURE_KIND', 'UNKNOWN']) {
      const action = checklistCheckAction({ scheduleKind, authority: null });

      expect(action.mode).toBe('unsupported');
      expect(action.canCheck).toBe(false);
      expect(action.code).toBe('CHECKLIST_UNSUPPORTED_MODE');
      expect(action.reason).toBe(CHECKLIST_ACTION_TEXTS.unsupported);
    }
  });

  it('режимов ровно три', () => {
    expect(CHECKLIST_CHECK_ACTIONS).toEqual(['document', 'overlay', 'unsupported']);
  });
});

describe('E10-S3: перестановка по политике варианта A (AC2, AC5)', () => {
  it('canRunChecklistAction для перестановки читает `canReorder`, а не правку текста', () => {
    const blocked = editorState({ canReorder: false });

    expect(canRunChecklistAction(blocked, 'moveUp')).toBe(false);
    expect(canRunChecklistAction(blocked, 'moveDown')).toBe(false);

    // Совместная правка не выключает остальные действия (AC2).
    expect(canRunChecklistAction(blocked, 'add')).toBe(true);
    expect(canRunChecklistAction(blocked, 'editText')).toBe(true);
    expect(canRunChecklistAction(blocked, 'remove')).toBe(true);
  });

  it('причина недоступности — строка словаря, а не литерал в разметке', () => {
    expect(checklistReorderReason(editorState({ canReorder: false }))).toBe(
      CHECKLIST_ACTION_TEXTS.peer,
    );
    expect(checklistReorderReason(editorState({ canReorder: true }))).toBeNull();
  });

  it('read-only объясняется существующей полосой: второго текста нет', () => {
    expect(checklistReorderReason(READ_ONLY)).toBeNull();
    expect(checklistReorderReason(REFUSED)).toBeNull();
  });

  it('словарь называет причину и пустым не бывает', () => {
    expect(CHECKLIST_ACTION_TEXTS.peer.trim().length).toBeGreaterThan(0);
    // Причина — про недоступность действия, а не про присутствие людей: R7.
    expect(CHECKLIST_ACTION_TEXTS.peer).not.toContain('здесь');
  });

  it('resolveChecklistActionState выключает перестановку решением модели', () => {
    const state = resolveChecklistActionState({
      action: 'moveUp',
      status: 'idle',
      code: null,
      editor: editorState({ canReorder: false }),
    });

    expect(state.enabled).toBe(false);
    expect(state.label).toBe(CHECKLIST_ACTION_TEXTS.moveUp);
  });
});

/*
 * Коллизия входящего апдейта (E10-S4, AC4, AC5; AD-38, AD-43).
 *
 * Текст причины живёт в модели экрана (`pages/note-view`): у среза действий нет
 * второго текста про то же состояние, поэтому здесь доказывается только то, что
 * ему принадлежит — действия выключены решением модели, а не разметкой.
 */
describe('E10-S4: коллизия выключает действия решением модели (AC4, AC5)', () => {
  it('код коллизии в состоянии экрана гасит все действия', () => {
    const blocked = editorState({
      kind: 'items',
      editable: false,
      collisionCode: 'CHECKLIST_DUPLICATE_ITEM_ID',
      canAdd: false,
      canEditText: false,
      canRemove: false,
      canToggle: false,
      canReorder: false,
    });

    for (const action of CHECKLIST_ACTIONS) {
      expect(canRunChecklistAction(blocked, action)).toBe(false);
    }
  });

  it('без коллизии действия прежние, а причина перестановки — по-прежнему словарь', () => {
    const free = editorState();

    expect(free.collisionCode).toBeNull();
    expect(canRunChecklistAction(free, 'add')).toBe(true);
    expect(canRunChecklistAction(free, 'moveUp')).toBe(true);
    expect(checklistReorderReason(free)).toBeNull();
  });
});

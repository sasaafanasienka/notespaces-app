/**
 * Чистое состояние действия пользователя в чек-листе (E9-S2, AC2–AC4; AD-38, AD-41).
 *
 * Три состояния — `idle`, `pending`, `failed` (AD-41: эфемерный UI живёт в
 * React-состоянии, глобального стора нет). Здесь они превращаются в решение:
 * активна ли кнопка, что на ней написано, какой код показать при отказе.
 *
 * Почему это отдельная функция, а не `if` в компоненте. Рендерера в стеке нет, и
 * «кнопка станет недоступна ровно тогда, когда модель это решила» проверяется
 * только чистой функцией. Заодно `pending` и `failed` не могут разъехаться между
 * тремя компонентами среза: правило одно.
 *
 * Чего здесь нет: записи, порта и движка. Действие вызывает порт через
 * `@/entities/note`, а этот модуль только описывает исход — и потому его можно
 * проверить без `Y.Doc`, без SQLite и без React.
 */

import type { ChecklistEditorState, NoteChecklistMutationResult } from '@/entities/note';

/** Состояния действия: ровно три (AD-41). */
export const CHECKLIST_ACTION_STATUSES = ['idle', 'pending', 'failed'] as const;

/** Состояние действия. */
export type ChecklistActionStatus = (typeof CHECKLIST_ACTION_STATUSES)[number];

/** Какое действие описывается. */
export const CHECKLIST_ACTIONS = ['add', 'editText', 'remove'] as const;

/** Действие чек-листа. */
export type ChecklistActionName = (typeof CHECKLIST_ACTIONS)[number];

/** Подписи действий и отказа: один словарь, а не литералы в разметке. */
export const CHECKLIST_ACTION_TEXTS = {
  add: 'Добавить пункт',
  remove: 'Удалить',
  textLabel: 'Текст пункта',
  failed: 'Не удалось сохранить правку',
} as const;

/** Готовое состояние действия для разметки. */
export interface ChecklistActionState {
  /** `idle` — можно нажимать, `pending` — ждём базу, `failed` — показываем код. */
  readonly status: ChecklistActionStatus;
  /** Код отказа как есть; `null` — отказа нет (AD-38). */
  readonly code: string | null;
  /** Действие активно: модель разрешила и запрос не в полёте. */
  readonly enabled: boolean;
  /** Подпись действия. */
  readonly label: string;
  /** Текст отказа для экрана: код, а не выдуманный текст; `null` — отказа нет. */
  readonly failureText: string | null;
}

/** Вход решения: действие, состояние и разрешение модели. */
export interface ChecklistActionStateInput {
  /** Какое действие описываем. */
  readonly action: ChecklistActionName;
  /** Текущее состояние действия (ведёт компонент). */
  readonly status: ChecklistActionStatus;
  /** Код последнего отказа; `null` — отказа не было. */
  readonly code: string | null;
  /**
   * Готовое состояние экрана из `checklistEditorState` (AC6).
   *
   * Именно оно решает, разрешено ли действие: строка не выводит доступность из
   * кодов ошибок и не повторяет предикат схемы — модель уже ответила.
   */
  readonly editor: ChecklistEditorState;
}

/**
 * Разрешено ли действие моделью (AC2–AC5).
 *
 * Три boolean модели — единственный источник: `canAdd`/`canEditText`/`canRemove`
 * уже учитывают и версию схемы, и отказ чтения.
 */
export function canRunChecklistAction(
  editor: ChecklistEditorState,
  action: ChecklistActionName,
): boolean {
  if (action === 'add') return editor.canAdd;
  if (action === 'remove') return editor.canRemove;

  return editor.canEditText;
}

/** Подпись действия по его имени. */
function labelOf(action: ChecklistActionName): string {
  if (action === 'add') return CHECKLIST_ACTION_TEXTS.add;
  if (action === 'remove') return CHECKLIST_ACTION_TEXTS.remove;

  return CHECKLIST_ACTION_TEXTS.textLabel;
}

/**
 * Решает, можно ли действовать и что показать (AC2–AC4).
 *
 * `pending` выключает действие, чтобы одно нажатие давало одно изменение
 * (повторное событие или повторный рендер второго пункта не создают), `failed`
 * его не выключает: повтор после отказа — дело пользователя, а не запрет.
 */
export function resolveChecklistActionState(
  input: ChecklistActionStateInput,
): ChecklistActionState {
  const failureText = input.status === 'failed' ? (input.code ?? CHECKLIST_ACTION_TEXTS.failed) : null;

  return {
    status: input.status,
    code: input.code,
    enabled: canRunChecklistAction(input.editor, input.action) && input.status !== 'pending',
    label: labelOf(input.action),
    failureText,
  };
}

/**
 * Переводит исход порта в состояние действия (AC2–AC4).
 *
 * Успех — `idle` (правка уже в документе и в базе), отказ — `failed` с кодом
 * как есть. Промежуточное состояние `pending` ставит компонент **до** ожидания:
 * исход приходит, когда ждать уже нечего.
 */
export function checklistActionStatus(
  result: NoteChecklistMutationResult,
): { readonly status: Exclude<ChecklistActionStatus, 'pending'>; readonly code: string | null } {
  return result.ok ? { status: 'idle', code: null } : { status: 'failed', code: result.code };
}

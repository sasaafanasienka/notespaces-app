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
 * проверить без документа, без SQLite и без React.
 */

import type { ChecklistEditorState, NoteChecklistMutationResult } from '@/entities/note';
import { COPY } from '@/shared/config';

/** Состояния действия: ровно три (AD-41). */
export const CHECKLIST_ACTION_STATUSES = ['idle', 'pending', 'failed'] as const;

/** Состояние действия. */
export type ChecklistActionStatus = (typeof CHECKLIST_ACTION_STATUSES)[number];

/**
 * Какое действие описывается (E9-S3: добавлены перестановка и переключатель).
 *
 * `moveUp`/`moveDown` — порядок пунктов; `toggle` — отметка. Доступность первых
 * двух решает строка модели (`canMoveUp`/`canMoveDown`), отметки — модель
 * (`canToggle`, то есть режим авторитета).
 */
export const CHECKLIST_ACTIONS = ['add', 'editText', 'remove', 'moveUp', 'moveDown', 'toggle'] as const;

/** Действие чек-листа. */
export type ChecklistActionName = (typeof CHECKLIST_ACTIONS)[number];

/** Подписи действий и отказа: один словарь, а не литералы в разметке. */
export const CHECKLIST_ACTION_TEXTS = {
  add: COPY.checklist.add,
  remove: COPY.checklist.remove,
  moveUp: COPY.checklist.moveUp,
  moveDown: COPY.checklist.moveDown,
  toggleOn: COPY.checklist.toggleOn,
  toggleOff: COPY.checklist.toggleOff,
  textLabel: COPY.checklist.textLabel,
  failed: COPY.checklist.failed,
  done: COPY.checklist.done,
  notDone: COPY.checklist.notDone,
  overlay: COPY.checklist.overlay,
  unsupported: COPY.checklist.unsupported,
  /**
   * Причина недоступности перестановки (E10-S3, AC2; AD-4).
   *
   * Одна строка словаря, а не литерал в разметке: пока в заметке есть другой
   * участник, перестановка пересоздала бы пункт с тем же `id` и могла бы дать
   * документ вне схемы. Это объяснение, а не присутствие: R7 — про сходимость.
   */
  peer: COPY.checklist.peer,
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
  if (action === 'toggle') return editor.canToggle;
  if (action === 'editText') return editor.canEditText;

  // Перестановка — правка документа, но с собственным правилом (E10-S3, AC2):
  // `canReorder` уже учитывает и версию схемы, и число видимых клиентов, поэтому
  // срез действий не повторяет политику варианта A вторым условием.
  return editor.canReorder;
}

/**
 * Почему перестановка недоступна — строкой словаря (E10-S3, AC2; AD-38, AD-49).
 *
 * Возвращается причина ровно тогда, когда её надо объяснять: документ правится,
 * но в заметке есть другой клиент. Read-only (схема, отказ чтения) объясняется
 * существующей полосой причины, и второй текст там был бы ложью.
 */
export function checklistReorderReason(editor: ChecklistEditorState): string | null {
  if (!editor.editable) return null;

  return editor.canReorder ? null : CHECKLIST_ACTION_TEXTS.peer;
}

/** Подпись действия по его имени. */
function labelOf(action: ChecklistActionName): string {
  if (action === 'add') return CHECKLIST_ACTION_TEXTS.add;
  if (action === 'remove') return CHECKLIST_ACTION_TEXTS.remove;
  if (action === 'moveUp') return CHECKLIST_ACTION_TEXTS.moveUp;
  if (action === 'moveDown') return CHECKLIST_ACTION_TEXTS.moveDown;
  if (action === 'toggle') return CHECKLIST_ACTION_TEXTS.toggleOn;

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

/**
 * Куда идёт отметка пункта: документ, overlay дня или отказ (E9-S3, AC3, AC4).
 *
 * Зачем отдельная функция. Правило «recurring → overlay, иначе документ» уже
 * выражено кодом один раз — `resolveChecklistAuthority` (`entities/occurrence`,
 * E7-S4), и **второго резолвера не появляется**: срез не импортирует сущность
 * расписаний, а получает готовый ответ аргументом (композиция — на странице,
 * AD-50). Функция переводит ответ в решение действия: `document` — можно писать в
 * документ, `overlay` — отметка живёт в дне и на экране заметки недоступна, `null` —
 * значение вне контракта (`unsupported`; AD-38, AD-20, AD-49).
 *
 * Чего здесь нет: карты overlay и версии дня. Полную карту собирает движок
 * E7-S4 (`toggleOccurrenceItem`) на экране расписания, где день выбран; собирать её
 * ещё и здесь значило бы иметь второй источник правды о том, что уже отмечено
 * (AD-29, AD-49). Поэтому срез действий не знает ни одного поля overlay.
 */
export const CHECKLIST_CHECK_ACTIONS = ['document', 'overlay', 'unsupported'] as const;

/** Куда пойдёт отметка. */
export type ChecklistCheckActionMode = (typeof CHECKLIST_CHECK_ACTIONS)[number];

/** Ответ `resolveChecklistAuthority`; `null` — пара вне контракта (AD-38). */
export type ChecklistAuthorityValue = 'document' | 'overlay' | null;

/** Готовое решение об отметке для экрана. */
export interface ChecklistCheckAction {
  /** Режим авторитета: документ, overlay дня или отказ. */
  readonly mode: ChecklistCheckActionMode;
  /** Можно ли переключать отметку **на этом экране**. */
  readonly canCheck: boolean;
  /** Код типизированного отказа как есть; `null` — отказа нет (AD-38). */
  readonly code: string | null;
  /** Почему переключатель недоступен; `null` — доступен. */
  readonly reason: string | null;
}

/** Вход решения об отметке: подтверждённый вид расписания и ответ резолвера. */
export interface ChecklistCheckActionInput {
  /**
   * Вид расписания из подтверждённой проекции; `null` — расписания нет.
   *
   * Нужен отдельно от `authority`: резолвер принимает только вид расписания, а у
   * заметки без расписания авторитет всё равно документный — по контракту
   * («with no schedule or one-time schedule, checked is authoritative»).
   */
  readonly scheduleKind: string | null;
  /** Ответ `resolveChecklistAuthority` для пары «тип заметки + вид»; иначе `null`. */
  readonly authority: ChecklistAuthorityValue;
}

/**
 * Решает, куда идёт отметка (AC3, AC4).
 *
 * «Расписания нет» — не отдельное правило, а случай контракта, поэтому `null` сразу
 * даёт `document`. Дальше решает готовый ответ резолвера: `overlay` — отметка
 * принадлежит дню, и на экране заметки (где дня нет) документ не пишется вовсе;
 * `null` — `unsupported`, а не «наверное, документ».
 */
export function checklistCheckAction(
  input: ChecklistCheckActionInput,
): ChecklistCheckAction {
  if (input.scheduleKind === null) {
    return { mode: 'document', canCheck: true, code: null, reason: null };
  }

  if (input.authority === 'document') {
    return { mode: 'document', canCheck: true, code: null, reason: null };
  }

  if (input.authority === 'overlay') {
    // Не отказ, а другой авторитет: отметка пишется на экране расписания, где
    // выбран день (E7-S7), и здесь документ не трогается (AD-20, AD-49).
    return {
      mode: 'overlay',
      canCheck: false,
      code: null,
      reason: CHECKLIST_ACTION_TEXTS.overlay,
    };
  }

  return {
    mode: 'unsupported',
    canCheck: false,
    code: 'CHECKLIST_UNSUPPORTED_MODE',
    reason: CHECKLIST_ACTION_TEXTS.unsupported,
  };
}

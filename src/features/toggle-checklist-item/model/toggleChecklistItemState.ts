/**
 * Чистое решение «переключить пункт чек-листа» (E7-S7, AC3, AC4; AD-20, AD-41,
 * AD-49, AD-38).
 *
 * Что здесь есть. Одна функция, которая по паре «тип заметки + вид расписания» и
 * по пункту документа говорит, разрешено ли переключение и куда оно пойдёт:
 * overlay выбранной даты (для `CHECKLIST` + `RECURRING`), документ (для
 * `ONE_TIME` и заметки без расписания — там авторитетен `checked` в Yjs) или
 * типизированный отказ.
 *
 * Чего здесь нет и почему:
 * - **сбора карты overlay.** Полную карту строит движок E7-S4
 *   (`toggleOccurrenceItem`): он читает подтверждённую карту и намерение, а затем
 *   отправляет `changes.checklistState` целиком. Собирать её ещё и здесь значило
 *   бы иметь второй источник правды о том, что уже отмечено (AD-29, AD-49).
 *   Поэтому наружу уходит только новое значение пункта;
 * - **Yjs.** Ни одного импорта и ни одного вызова: для recurring `checked` в
 *   документе не читается и не пишется, а для one-time документ правит
 *   контентный слой редактора, не этот срез (AD-20, AD-27; R6 вне объёма);
 * - **тихой записи в документ в режиме `document`.** Попытка записать overlay там
 *   получает типизированный `OCCURRENCE_OVERLAY_FORBIDDEN`, а не «наверное,
 *   можно» (AD-38, AD-49).
 *
 * Идентификаторы пунктов неизменяемы и не переиспользуются: переключатель
 * работает только с `id`, которого нет в документе, — отказ без локальной
 * мутации (AC4).
 */

import type { ProblemCodeValue } from '@/shared/api';
import { openAppDatabase, type SqlDriver } from '@/shared/lib/storage';
import { OCCURRENCE_ERROR_CODES, toggleOccurrenceItem } from '@/shared/lib/sync';

/** Коды отказа переключателя (AD-38). */
export const TOGGLE_CHECKLIST_ITEM_REFUSALS = {
  /** Расписания нет: overlay occurrence не существует, авторитетен документ. */
  noSchedule: 'CHECKLIST_NO_SCHEDULE',
  /** Overlay запрещён контрактом для этой пары «тип + вид» (AD-20). */
  overlayForbidden: OCCURRENCE_ERROR_CODES.overlayForbidden,
  /** Пункта с таким `id` нет в документе: сервер ответил бы `422` (AC4). */
  unknownItem: OCCURRENCE_ERROR_CODES.unknownItem,
  /** Значение `noteType`/`scheduleKind` вне контракта (AD-38). */
  unsupportedMode: 'CHECKLIST_UNSUPPORTED_MODE',
} as const;

/** Код отказа переключателя. */
export type ToggleChecklistItemRefusal =
  (typeof TOGGLE_CHECKLIST_ITEM_REFUSALS)[keyof typeof TOGGLE_CHECKLIST_ITEM_REFUSALS];

/** Режим авторитета `checked`: кто владеет отметкой (AD-49). */
export const CHECKLIST_TOGGLE_MODES = ['overlay', 'document', 'unsupported'] as const;

/** Режим переключателя. */
export type ChecklistToggleMode = (typeof CHECKLIST_TOGGLE_MODES)[number];

/** Тексты переключателя: один словарь, а не литералы в JSX (AD-38). */
export const TOGGLE_CHECKLIST_ITEM_TEXTS = {
  toggleOn: 'Отметить',
  toggleOff: 'Снять отметку',
  document: 'Отметки заметки живут в документе — здесь они не правятся.',
  noSchedule: 'У заметки нет расписания — отметки хранятся в документе.',
  unknownItem: 'Пункт не найден в документе — отметка не сохранена.',
  unsupportedMode: 'Сервер прислал режим вне контракта — отметка недоступна.',
} as const;

/** Вход решения. */
export interface ToggleChecklistItemInput {
  /** `noteType` occurrence как пришло; неизвестное не подменяется (AD-38). */
  readonly noteType: string;
  /** `scheduleKind` occurrence; `null` — у заметки нет расписания. */
  readonly scheduleKind: string | null;
  /** `id` пункта документа: неизменяем и не переиспользуется (AD-20). */
  readonly itemId: string;
  /** Авторитетное `checked` пункта (уже выбрано режимом, AC4). */
  readonly checked: boolean;
  /** Все `id` пунктов документа в его порядке. */
  readonly itemIds: readonly string[];
}

/** Готовое решение переключателя. */
export interface ToggleChecklistItemPlan {
  readonly mode: ChecklistToggleMode;
  /** Можно ли переключать: `false` — рядом стоит объяснение. */
  readonly canToggle: boolean;
  /** Значение, которое уйдёт в команду; осмысленно только при `canToggle`. */
  readonly nextChecked: boolean;
  /** Код типизированного отказа как есть; `null` — отказа нет (AD-38). */
  readonly code: ToggleChecklistItemRefusal | null;
  /** `problem.code` контракта для отказа; `null` — серверного аналога нет. */
  readonly problemCode: ProblemCodeValue | null;
  /** Текст для экрана: почему нельзя или что произойдёт. */
  readonly reason: string | null;
  /** Подпись действия: «Отметить»/«Снять отметку». */
  readonly actionLabel: string;
}

/** Подпись действия по текущему значению. */
function labelOf(checked: boolean): string {
  return checked ? TOGGLE_CHECKLIST_ITEM_TEXTS.toggleOff : TOGGLE_CHECKLIST_ITEM_TEXTS.toggleOn;
}

/** Отказ с серверным аналогом `422 VALIDATION_FAILED` (AD-38). */
function refusal(
  mode: ChecklistToggleMode,
  code: ToggleChecklistItemRefusal,
  reason: string,
  checked: boolean,
): ToggleChecklistItemPlan {
  return {
    mode,
    canToggle: false,
    nextChecked: checked,
    code,
    problemCode: 'VALIDATION_FAILED',
    reason,
    actionLabel: labelOf(checked),
  };
}

/**
 * Решает, куда пойдёт переключение (AC3, AC4).
 *
 * Порядок: нет расписания → значение вне контракта → документ (`ONE_TIME` или
 * `TEXT`) → неизвестный пункт → overlay. Неизвестный item id проверяется **до**
 * overlay: команда с таким ключом гарантированно получила бы `422`, и ставить её
 * незачем (AC4).
 */
export function toggleChecklistItemState(
  input: ToggleChecklistItemInput,
): ToggleChecklistItemPlan {
  if (input.scheduleKind === null) {
    return refusal(
      'document',
      TOGGLE_CHECKLIST_ITEM_REFUSALS.noSchedule,
      TOGGLE_CHECKLIST_ITEM_TEXTS.noSchedule,
      input.checked,
    );
  }

  const knownType = input.noteType === 'CHECKLIST' || input.noteType === 'TEXT';
  const knownKind = input.scheduleKind === 'RECURRING' || input.scheduleKind === 'ONE_TIME';

  if (!knownType || !knownKind) {
    return refusal(
      'unsupported',
      TOGGLE_CHECKLIST_ITEM_REFUSALS.unsupportedMode,
      TOGGLE_CHECKLIST_ITEM_TEXTS.unsupportedMode,
      input.checked,
    );
  }

  if (input.noteType === 'TEXT' || input.scheduleKind === 'ONE_TIME') {
    // Авторитетен `checked` в Yjs: overlay здесь не участвует и не показывается
    // (AD-20, AD-49). Правка документа — редактор и R6, не этот срез.
    return refusal(
      'document',
      TOGGLE_CHECKLIST_ITEM_REFUSALS.overlayForbidden,
      TOGGLE_CHECKLIST_ITEM_TEXTS.document,
      input.checked,
    );
  }

  if (!input.itemIds.includes(input.itemId)) {
    return refusal(
      'overlay',
      TOGGLE_CHECKLIST_ITEM_REFUSALS.unknownItem,
      TOGGLE_CHECKLIST_ITEM_TEXTS.unknownItem,
      input.checked,
    );
  }

  return {
    mode: 'overlay',
    canToggle: true,
    nextChecked: !input.checked,
    code: null,
    problemCode: null,
    reason: null,
    actionLabel: labelOf(input.checked),
  };
}

/**
 * Точки, которые подменяет тест: открытие базы и всё.
 *
 * Отдельный параметр, а не синглтон приложения: проводку «переключатель → полная
 * карта в одной команде» нужно проверять на настоящей SQLite и настоящем
 * документе.
 */
export interface ToggleChecklistItemActionOptions {
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
}

/**
 * Ставит `PATCH_OCCURRENCE` с новой отметкой (AC3).
 *
 * Единственная дверь к движку: полную карту `checklistState` собирает он, байты
 * сериализуются один раз, `baseVersion` берётся из `occurrences.version` (AD-29,
 * AD-49). Yjs не участвует ни на одном шаге.
 */
export async function toggleChecklistItemAction(
  occurrenceId: string,
  itemId: string,
  checked: boolean,
  itemIds: readonly string[],
  options: ToggleChecklistItemActionOptions = {},
): Promise<{ readonly commandId: string | null }> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  const command = await toggleOccurrenceItem(db.driver, {
    occurrenceId,
    itemId,
    checked,
    itemIds,
  });

  return { commandId: command === null ? null : command.commandId };
}

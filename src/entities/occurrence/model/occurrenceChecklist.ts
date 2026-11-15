/**
 * Чистая модель overlay чек-листа occurrence (E7-S4, AC4; AD-20, AD-49).
 *
 * Что это. Правило AD-20, выраженное функцией чтения: для заметки `CHECKLIST` с
 * `RECURRING`-расписанием `checked` берётся **только** из карты overlay выбранного
 * occurrence, а `checked` в документе не читается вовсе; для `ONE_TIME` и для
 * заметки без расписания авторитетен `checked` документа, а overlay не
 * показывается. Модель ничего не решает про хранение: карту приносит вызывающий
 * (проекция), пункты — контентный слой, а `checked` документа — тот, кто открыл
 * документ.
 *
 * Чего здесь нет и почему:
 * - **Yjs.** Ни одного импорта и ни одного вызова: чтение документа — работа
 *   контентного слоя (AD-43), и путь overlay не имеет права касаться документа.
 *   `checked` документа приходит у пункта (`checked?: boolean`) и учитывается
 *   только в режиме `document`;
 * - **записи.** Ни `nextChecklistState`, ни `resolveOccurrenceChecklist` не
 *   мутируют вход: карта и список возвращаются новыми значениями, а запись в
 *   очередь делает движок `sync` (AD-29);
 * - **неизвестных enum.** `resolveChecklistAuthority` отвечает `null` на
 *   значение вне контракта, а не «наверное, document»: неизвестное значение —
 *   типизированный `Unsupported` (AD-38), и решение о нём принимает вызывающий.
 *
 * Порядок и набор строк — из документа, а не из карты: ключ overlay без пункта
 * строки не создаёт (пункт мог быть удалён в другом документе), пункт без ключа
 * показывается как `false` — «новый элемент читается как false» без записи в
 * overlay (AD-20).
 */

/** Кто авторитетен для `checked`: overlay occurrence или документ (AD-20). */
export const CHECKLIST_AUTHORITIES = ['overlay', 'document'] as const;

/** Режим авторитета `checked`. */
export type ChecklistAuthority = (typeof CHECKLIST_AUTHORITIES)[number];

/** Типы заметок контракта, для которых существует чек-лист. */
export const CHECKLIST_NOTE_TYPES = ['TEXT', 'CHECKLIST'] as const;

/** Виды расписания контракта. */
export const CHECKLIST_SCHEDULE_KINDS = ['ONE_TIME', 'RECURRING'] as const;

/**
 * Какой `checked` авторитетен для пары «тип заметки + вид расписания» (AD-20).
 *
 * `CHECKLIST` + `RECURRING` → `overlay`; любая другая **известная** пара →
 * `document`. Значение вне контракта → `null`: подменять неизвестное известным
 * запрещено (AD-38), и вызывающий обязан показать отказ, а не «document».
 */
export function resolveChecklistAuthority(
  noteType: string,
  scheduleKind: string,
): ChecklistAuthority | null {
  if (
    !(CHECKLIST_NOTE_TYPES as readonly string[]).includes(noteType) ||
    !(CHECKLIST_SCHEDULE_KINDS as readonly string[]).includes(scheduleKind)
  ) {
    return null;
  }

  return noteType === 'CHECKLIST' && scheduleKind === 'RECURRING' ? 'overlay' : 'document';
}

/** Пункт документа, как его отдаёт контентный слой (E7-S4, AC5). */
export interface OccurrenceChecklistItem {
  /** ULID элемента: неизменяем и не переиспользуется (AD-20). */
  readonly id: string;
  readonly text: string;
  /**
   * `checked` из документа (Yjs). Учитывается только при `mode = 'document'`:
   * для recurring-расписания это значение не авторитетно и не читается.
   */
  readonly checked?: boolean;
}

/** Строка чек-листа для экрана: пункт плюс авторитетное значение. */
export interface OccurrenceChecklistRow {
  readonly id: string;
  readonly text: string;
  readonly checked: boolean;
}

/** Вход `resolveOccurrenceChecklist`. */
export interface ResolveOccurrenceChecklistInput {
  /** Пункты в порядке документа (AC4: порядок берётся отсюда). */
  readonly items: readonly OccurrenceChecklistItem[];
  /** Карта overlay occurrence; отсутствие ключа — `false`. */
  readonly overlay?: Readonly<Record<string, boolean>>;
  /**
   * Режим авторитета. `overlay` — `checked` только из карты (значение документа
   * игнорируется), `document` — `checked` только из пункта (overlay
   * игнорируется и не показывается).
   */
  readonly mode: ChecklistAuthority;
}

/**
 * Строки чек-листа с авторитетным `checked` (AC4).
 *
 * Набор и порядок строк — ровно `items`; ключи overlay, которых нет в документе,
 * не создают строк. В режиме `overlay` отсутствующий ключ читается как `false`
 * (новый элемент), в режиме `document` — значение пункта, отсутствие которого
 * тоже `false`.
 */
export function resolveOccurrenceChecklist(
  input: ResolveOccurrenceChecklistInput,
): readonly OccurrenceChecklistRow[] {
  const overlay = input.overlay ?? {};

  return input.items.map((item) => ({
    id: item.id,
    text: item.text,
    checked:
      input.mode === 'overlay' ? overlay[item.id] === true : item.checked === true,
  }));
}

/**
 * Полная карта overlay после переключения одного пункта (AC1, AC4).
 *
 * Возвращается **новый** объект: `changes.checklistState` уходит на сервер
 * целиком (`application/merge-patch+json` заменяет объект), поэтому частичная
 * карта стёрла бы остальные отметки. Вход не мутируется, порядок ключей —
 * прежний плюс новый в конце.
 */
export function nextChecklistState(
  overlay: Readonly<Record<string, boolean>>,
  itemId: string,
  checked: boolean,
): Readonly<Record<string, boolean>> {
  return { ...overlay, [itemId]: checked };
}

/**
 * Ключи overlay, которых нет среди пунктов документа (AC6).
 *
 * Нужны, чтобы отказ был локальным: команда с таким ключом гарантированно
 * получила бы `422 VALIDATION_FAILED` от сервера, и ставить её незачем.
 */
export function unknownItemIds(
  overlay: Readonly<Record<string, boolean>>,
  items: readonly { readonly id: string }[],
): readonly string[] {
  const known = new Set(items.map((item) => item.id));

  return Object.keys(overlay).filter((itemId) => !known.has(itemId));
}

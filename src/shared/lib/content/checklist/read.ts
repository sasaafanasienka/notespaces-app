/**
 * Чтение пунктов чек-листа из документа (E7-S4, AC5; AD-4, AD-20, AD-38, AD-43).
 *
 * Что читается и чего здесь нет. Возвращается ровно `{ id, text }` в порядке
 * документа: `checked` **не** читается вовсе — для `CHECKLIST` + `RECURRING` он
 * авторитетен только в overlay occurrence (AD-20, AD-49), и читатель, который
 * вернул бы ещё и его, дал бы второму источнику правды повод существовать.
 * Парный ридер `readChecklistItemsWithChecked` (E7-S7) — исключение с обратной
 * стороны: он нужен там, где `checked` **и** авторитетен (`ONE_TIME` и заметка
 * без расписания), а путь overlay его не зовёт. Добавления, удаления и
 * переименования пунктов здесь нет: R6 вне объёма, и записывать в `items` этот
 * модуль не имеет права ни при каком исходе.
 *
 * Почему элемент без строкового ULID `id` отменяет весь список, а не «пропускается».
 * Пункт без идентификатора нельзя ни показать (нечем отметить), ни переключить, а
 * молча выбросить его из списка — значит скрыть от пользователя текст, который в
 * документе есть. Дубликат `id` контракт отвергает целиком (фикстура
 * `duplicate checklist item id` → `DOCUMENT_SCHEMA_INVALID`), и «первый победил»
 * был бы подменой неизменяемости идентификатора. Поэтому оба случая —
 * типизированный `Unsupported` (AD-38), документ при этом не меняется ни на байт
 * (AD-43: неизвестную форму не «исправляем»).
 *
 * Почему корень не материализуется. `doc.getArray('items')` на документе без
 * этого корня создал бы его — то есть записал бы в документ то, чего в нём не
 * было. Читатель сначала смотрит `doc.share.has(CHECKLIST_ROOT)` и возвращает
 * пустой список: отсутствие корня — это «пунктов нет» (пустые корни не кодируются
 * в state вовсе), а не повод их создать.
 *
 * Тип корня здесь не проверяется — по той же причине, что и в guard'е схемы
 * (`document/schema.ts`): в формате обновления имя корня передаётся, а класс — нет,
 * и `instanceof` на декодированном документе не различает `Y.Array` и generic
 * `AbstractType`. Схема v1 говорит, что `items` — `Y.Array`; документ с другим
 * типом отвергается раньше (AD-43), а не «исправляется» чтением.
 *
 * Полная схема элемента `items` — предмет R6 и здесь не определяется: читаются
 * только `id` (обязателен, ULID) и `text` (строка; отсутствие — пустая строка,
 * потому что текст не идентификатор и его отсутствие не делает пункт
 * нераспознанным).
 */

import * as Y from 'yjs';

import { ULID_PATTERN } from '../../core/ulid';
import { CHECKLIST_ROOT } from '../document/schema';

/** Коды типизированных отказов чтения чек-листа (AD-38). */
export const CHECKLIST_ERROR_CODES = {
  /** Элемент `items` — не `Y.Map` либо `id` не строка-ULID: форма вне схемы v1. */
  unsupportedItem: 'CHECKLIST_UNSUPPORTED_ITEM',
  /** Два живых пункта с одним ULID: контракт отвергает такой документ. */
  duplicateItemId: 'CHECKLIST_DUPLICATE_ITEM_ID',
} as const;

/** Код типизированного отказа чтения чек-листа. */
export type ChecklistErrorCode =
  (typeof CHECKLIST_ERROR_CODES)[keyof typeof CHECKLIST_ERROR_CODES];

/**
 * Типизированный отказ чтения чек-листа.
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан различать
 * «нераспознанный элемент» и «дубликат идентификатора», не разбирая сообщение
 * (AD-38). В сообщении — номер элемента или факт дубликата, но не текст пункта и
 * не его `id` (AD-39).
 */
export class ChecklistReadError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: ChecklistErrorCode;

  constructor(code: ChecklistErrorCode, message: string) {
    super(message);
    this.name = 'ChecklistReadError';
    this.code = code;
  }
}

/** Пункт чек-листа для экрана: идентификатор и текст, без `checked` (AC5). */
export interface ChecklistItem {
  /** `id` элемента — ULID из документа; неизменяем и не переиспользуется. */
  readonly id: string;
  /** Текст пункта как он записан; пустая строка, если поля нет. */
  readonly text: string;
}

/**
 * Пункт вместе с `checked` из документа (E7-S7, AC3; AD-20, AD-49).
 *
 * Отдельный тип, а не необязательное поле `ChecklistItem`: вызывающий обязан
 * выбрать режим авторитета **до** чтения, иначе `checked` попал бы на путь, где
 * авторитетен overlay, и документ стал бы вторым источником правды (AD-20).
 */
export interface ChecklistItemWithChecked extends ChecklistItem {
  /** `checked` из Yjs: авторитетен только при `document`-режиме (AD-49). */
  readonly checked: boolean;
}

/**
 * Пункты чек-листа в порядке документа (AC5).
 *
 * Пустой список — документ без корня `items`, пустой массив или не-`CHECKLIST`
 * документ: функция ничего не создаёт и не пишет.
 */
export function readChecklistItems(doc: Y.Doc): readonly ChecklistItem[] {
  // Ровно `{ id, text }`: ключ `checked` не появляется в результате даже как
  // `undefined` — иначе вызывающий увидел бы поле, которого для recurring нет
  // (AD-20), и второй источник правды появился бы по неосторожности.
  return readItems(doc, false).map((item) => ({ id: item.id, text: item.text }));
}

/**
 * Пункты чек-листа вместе с `checked` из документа (E7-S7, AC3; AD-20, AD-49).
 *
 * Зачем парный ридер, а не поле в `readChecklistItems`. Для `CHECKLIST` с
 * `RECURRING`-расписанием авторитетен overlay occurrence, и `checked` в Yjs не
 * читается вовсе; но для `ONE_TIME` и для заметки без расписания авторитетен
 * именно `checked` (AD-49), и показать его без этого чтения нечем. Выбор режима
 * делает вызывающий: путь overlay эту функцию не зовёт, поэтому документ не
 * становится вторым источником правды, а правило AD-20 проверяется статически
 * (`occurrenceBoundary`).
 *
 * Порядок, отказы и запрет записи — те же, что у `readChecklistItems`: один обход
 * и один набор проверок на два чтения, второй схемы элемента не появляется.
 */
export function readChecklistItemsWithChecked(
  doc: Y.Doc,
): readonly ChecklistItemWithChecked[] {
  return readItems(doc, true).map((item) => ({
    id: item.id,
    text: item.text,
    checked: item.checked === true,
  }));
}

/** Общий обход `items`: единственное место разбора формы пункта (AC5). */
function readItems(doc: Y.Doc, withChecked: boolean): ChecklistItemWithChecked[] {
  if (!doc.share.has(CHECKLIST_ROOT)) {
    return [];
  }

  const array = doc.getArray<unknown>(CHECKLIST_ROOT);
  const items: ChecklistItemWithChecked[] = [];
  const seen = new Set<string>();

  for (const [index, entry] of array.toArray().entries()) {
    if (!(entry instanceof Y.Map)) {
      throw new ChecklistReadError(
        CHECKLIST_ERROR_CODES.unsupportedItem,
        `Checklist item at position ${index} is not a map`,
      );
    }

    const id = entry.get('id') as unknown;

    if (typeof id !== 'string' || !ULID_PATTERN.test(id)) {
      throw new ChecklistReadError(
        CHECKLIST_ERROR_CODES.unsupportedItem,
        `Checklist item at position ${index} has no ULID id`,
      );
    }

    if (seen.has(id)) {
      throw new ChecklistReadError(
        CHECKLIST_ERROR_CODES.duplicateItemId,
        `Checklist item at position ${index} repeats an earlier item id`,
      );
    }

    seen.add(id);

    const text = entry.get('text') as unknown;

    items.push({
      id,
      text: typeof text === 'string' ? text : '',
      // В overlay-режиме поле не читается вовсе: вызов `get` стоит только в
      // ветке `document`-авторитета, и «прочитать, чтобы выбросить» не
      // появляется даже как привычка.
      checked: withChecked ? entry.get('checked') === true : false,
    });
  }

  return items;
}

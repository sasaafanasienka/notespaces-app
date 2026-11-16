/**
 * Форма элемента чек-листа по контракту (E9-S1; AD-4, AD-38, AD-43).
 *
 * Что здесь и почему именно здесь. Контракт 1.1.0 говорит буквально:
 * `items` — `Y.Array` из `Y.Map`, у элемента ровно три поля — `id`
 * (immutable ULID), `text` (**`Y.Text`**) и `checked` (boolean), а «Unknown fields
 * are forbidden in schema v1». Это единственное место в клиенте, где форма
 * элемента выражена кодом: оба ридера (`read.ts`) и дверь записи (`edit.ts`,
 * `write.ts`) зовут разбор отсюда, поэтому второго описания элемента, которое
 * разошлось бы с первым молча, не появляется.
 *
 * Почему строковый `text` — отказ, а не пустая строка. До E9-S1 читатель отдавал
 * пустую строку и на контрактный документ (`text` — `Y.Text`), и на пункт без
 * текста: правка «терялась» без единого отказа. Схема v1 не знает строкового
 * `text`, а подставить пустую строку значило бы скрыть от пользователя текст,
 * который в документе есть. Поэтому `CHECKLIST_UNSUPPORTED_TEXT` — типизированный
 * `Unsupported` (AD-38), и документ при чтении не меняется ни на байт (AD-43).
 *
 * Почему неизвестное поле видно guard'у. `[...map.keys()]` на элементе после
 * раунд-трипа содержит лишний ключ (проба эпика): формат Yjs его сохраняет, и
 * «лишнее, которое можно игнорировать» — это ровно тот документ, который сервер
 * отвергнет целиком (фикстура `duplicate checklist item id` → `DOCUMENT_SCHEMA_INVALID`,
 * `atomic: true`). Здесь он отвергается так же целиком, а не выборочно.
 *
 * Чего здесь нет: дубликата `id` (это свойство массива, а не элемента — проверяет
 * `read.ts`) и записи в документ. Модуль только читает форму и создаёт `Y.Text`;
 * ни одной транзакции он не открывает.
 */

import * as Y from 'yjs';

import { ULID_PATTERN } from '../../core/ulid';

/**
 * Поля элемента по контракту: ровно эти три и никакие другие.
 *
 * Порядок — контрактный (`id`, `text`, `checked`): он же порядок ключей, который
 * ставит `createItemMap`, поэтому тест «ключи ровно такие» проверяет и состав, и
 * порядок одной константой.
 */
export const CHECKLIST_ITEM_FIELDS = ['id', 'text', 'checked'] as const;

/** Имя поля элемента. */
export type ChecklistItemField = (typeof CHECKLIST_ITEM_FIELDS)[number];

/** Множество допустимых полей: по нему отсекается всё остальное. */
const CHECKLIST_ITEM_FIELD_SET: ReadonlySet<string> = new Set(CHECKLIST_ITEM_FIELDS);

/** Коды типизированных отказов формы чек-листа (AD-38). */
export const CHECKLIST_ERROR_CODES = {
  /** Элемент `items` — не `Y.Map`, `id` не ULID, неизвестное поле или не-boolean `checked`. */
  unsupportedItem: 'CHECKLIST_UNSUPPORTED_ITEM',
  /** Два живых пункта с одним ULID: контракт отвергает такой документ. */
  duplicateItemId: 'CHECKLIST_DUPLICATE_ITEM_ID',
  /**
   * `text` не `Y.Text`: строка, отсутствие поля или другой тип — документ вне
   * схемы v1, а не «почти то же самое».
   */
  unsupportedText: 'CHECKLIST_UNSUPPORTED_TEXT',
  /**
   * Перестановка за границы списка (E9-S3, AC1): `toIndex` вне `[0, length)`.
   *
   * Отдельный код, а не `unsupportedItem`: «пункт не тот» и «позиции такой нет» —
   * разные причины отказа, и вызывающий обязан различать их по коду, не разбирая
   * сообщение (AD-38). Документ при этом не меняется ни на байт.
   */
  moveOutOfBounds: 'CHECKLIST_MOVE_OUT_OF_BOUNDS',
} as const;

/** Код типизированного отказа формы чек-листа. */
export type ChecklistErrorCode =
  (typeof CHECKLIST_ERROR_CODES)[keyof typeof CHECKLIST_ERROR_CODES];

/**
 * Базовый типизированный отказ формы чек-листа (AD-38).
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан различать причины,
 * не разбирая сообщение. В сообщении — номер элемента и имя поля, но не текст
 * пункта и не его `id` (AD-39).
 */
export class ChecklistSchemaError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: ChecklistErrorCode;

  constructor(code: ChecklistErrorCode, message: string) {
    super(message);
    this.name = 'ChecklistSchemaError';
    this.code = code;
  }
}

/**
 * Отказ чтения чек-листа (E7-S4).
 *
 * Имя и код сохранены с E7-S4: вызывающий (`occurrenceChecklistView`) различает
 * отказ чтения по `instanceof`, и переименование класса было бы правкой публичного
 * контракта контентного слоя без нужды.
 */
export class ChecklistReadError extends ChecklistSchemaError {
  constructor(code: ChecklistErrorCode, message: string) {
    super(code, message);
    this.name = 'ChecklistReadError';
  }
}

/** Разобранный элемент: ровно то, что требует контракт. */
export interface ChecklistItemFields {
  /** `id` элемента — неизменяемый ULID; не переиспользуется. */
  readonly id: string;
  /** Текст пункта как значение `Y.Text`. */
  readonly text: string;
  /** `checked` из документа; отсутствие поля — `false`. */
  readonly checked: boolean;
}

/** Допустимо ли имя поля элемента (AC3). */
export function isChecklistItemField(key: string): boolean {
  return CHECKLIST_ITEM_FIELD_SET.has(key);
}

/**
 * Ключи элемента, которых нет в контракте (AC3).
 *
 * Возвращает имена, а не значения: имя поля — не контент, и его можно писать в
 * сообщение отказа (AD-39). Пустой массив — элемент по форме.
 */
export function collectUnknownItemFields(entry: Y.Map<unknown>): readonly string[] {
  const unknown: string[] = [];

  for (const key of entry.keys()) {
    if (!CHECKLIST_ITEM_FIELD_SET.has(key)) {
      unknown.push(key);
    }
  }

  return unknown;
}

/**
 * Создаёт `Y.Text` со значением (AC1).
 *
 * Пустой `Y.Text` в `Y.Map` переживает раунд-трип и читается как `YText` со
 * значением `''` (проба эпика), поэтому «пункт только что добавлен» — это
 * существующее поле, а не отсутствующее. `insert(0, '')` не вызывает операций:
 * пустой текст создаётся конструктором.
 */
export function createChecklistText(value: string): Y.Text {
  const text = new Y.Text();

  if (value.length > 0) {
    text.insert(0, value);
  }

  return text;
}

/**
 * Читает и проверяет элемент `items` (AC1–AC3).
 *
 * Проверки идут в порядке, который не зависит от содержимого: сначала класс
 * элемента, потом набор полей, потом `id`, потом `text`, потом `checked`. Любое
 * расхождение — типизированный отказ; частично «исправленного» элемента наружу
 * не уходит.
 */
export function readChecklistItemFields(entry: unknown, position: number): ChecklistItemFields {
  if (!(entry instanceof Y.Map)) {
    throw new ChecklistReadError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      `Checklist item at position ${position} is not a map`,
    );
  }

  const unknown = collectUnknownItemFields(entry);

  if (unknown.length > 0) {
    throw new ChecklistReadError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      `Checklist item at position ${position} has unknown field "${unknown[0] ?? ''}"`,
    );
  }

  const id = entry.get('id') as unknown;

  if (typeof id !== 'string' || !ULID_PATTERN.test(id)) {
    throw new ChecklistReadError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      `Checklist item at position ${position} has no ULID id`,
    );
  }

  const text = entry.get('text') as unknown;

  if (!(text instanceof Y.Text)) {
    throw new ChecklistReadError(
      CHECKLIST_ERROR_CODES.unsupportedText,
      `Checklist item at position ${position} has no Y.Text text`,
    );
  }

  const checked = entry.get('checked') as unknown;

  if (checked !== undefined && typeof checked !== 'boolean') {
    throw new ChecklistReadError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      `Checklist item at position ${position} has a non-boolean checked`,
    );
  }

  return { id, text: text.toString(), checked: checked === true };
}

/**
 * Совпадают ли два пункта по всем полям контракта (помощник тестов и моделей).
 *
 * Сравниваются значения, а не ссылки: правка текста обязана сохранить идентичность
 * `Y.Map`/`Y.Text`, и тест, сравнивающий пункты по ссылке, не отличил бы «тот же
 * объект» от «то же содержимое». Здесь наоборот — ровно значения.
 */
export function sameChecklistItem(
  left: ChecklistItemFields,
  right: ChecklistItemFields,
): boolean {
  return left.id === right.id && left.text === right.text && left.checked === right.checked;
}

/**
 * Тот ли это пункт: элемент-`Y.Map` с данным `id` (E9-S3, AC2).
 *
 * Помощник для перестановки: она обязана сохранить `id` и не пересобирать второй
 * разбор полей. `false` — элемент не карта, без `id` или с другим `id`.
 */
export function sameItemId(entry: unknown, id: string): boolean {
  return entry instanceof Y.Map && entry.get('id') === id;
}

/**
 * Текст пункта из элемента `items` (E9-S3, AC1; AD-38).
 *
 * Строгий к форме: не-`Y.Text` — типизированный `CHECKLIST_UNSUPPORTED_TEXT`, а не
 * пустая строка. Второго разбора здесь нет — это единственный способ прочитать текст
 * без сборки полной формы элемента (`readChecklistItemFields`), который перестановке
 * нужен ровно затем, чтобы сохранить те же значения.
 */
export function readItemText(item: Y.Map<unknown>): string {
  const text = item.get('text') as unknown;

  if (!(text instanceof Y.Text)) {
    throw new ChecklistReadError(
      CHECKLIST_ERROR_CODES.unsupportedText,
      'Checklist item has no Y.Text text',
    );
  }

  return text.toString();
}

/**
 * `checked` пункта из элемента `items` (E9-S3, AC1; AD-38).
 *
 * Отсутствие поля — `false` (контракт допускает его отсутствие, новый элемент
 * читается как `false`), не-boolean — типизированный отказ.
 */
export function readItemChecked(item: Y.Map<unknown>): boolean {
  const checked = item.get('checked') as unknown;

  if (checked !== undefined && typeof checked !== 'boolean') {
    throw new ChecklistReadError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      'Checklist item has a non-boolean checked',
    );
  }

  return checked === true;
}

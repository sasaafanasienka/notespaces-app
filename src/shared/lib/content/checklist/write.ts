/**
 * Писатели одного пункта чек-листа (E9-S1; AD-4, AD-27, AD-38, AD-43).
 *
 * Что здесь и чего здесь нет. Модуль умеет ровно пять вещей над уже открытым
 * `Y.Doc`: создать элемент по контракту, вставить его в `items`, изменить текст
 * минимальным diff, удалить пункт по `id` и переставить его (E9-S3: пересозданием,
 * потому что Yjs не переносит интегрированный `Y.Map`). Транзакцию, проверку схемы,
 * проверку предела, персист и отправку он не делает: это дверь записи
 * `checklist/edit.ts`, и второй путь записи не появляется.
 *
 * Почему элемент создаётся здесь, а не в тестах и не в экране. `text` обязан быть
 * `Y.Text`, `id` — ULID из общего генератора, `checked` — boolean, а ключей ровно
 * три. Собери элемент вручную в четырёх местах — и одно из них забудет `Y.Text`
 * (именно так до E9-S1 и получилось: фикстуры писали строку, а читатель молча
 * отдавал `''`). Поэтому форма элемента создаётся одной функцией, а её результат
 * проверяется тем же разбором, которым пользуется читатель.
 *
 * Почему текст ставится после вставки. В формате Yjs у типа вне документа нет
 * операций: `Y.Text`, ещё не добавленный в `Y.Doc`, не принимает `insert`, а
 * `Y.Map` нельзя прочитать до интеграции — обе операции пишут
 * `Invalid access: Add Yjs type to a document before reading data` и не меняют
 * ничего. Поэтому `insertItem` сначала вставляет элемент с пустым `Y.Text`, а
 * затем заполняет текст уже интегрированного типа. Пустой `Y.Text` в `Y.Map`
 * переживает раунд-трип (проба эпика), так что «пункт только что добавлен» — это
 * существующее поле, а не отсутствующее.
 *
 * Почему правка текста — diff, а не `set('text', new Y.Text(...))`. Пересоздание
 * `Y.Text` теряет историю и превращает правку одного символа в новый объект: два
 * участника (в будущем, R7) и `Y.UndoManager` увидели бы не правку, а замену, а
 * экран — новый пункт. Общий префикс и суффикс не переписываются, поэтому
 * `"abc"` → `"abXc"` — одна вставка, а объект `Y.Text` остаётся тем же.
 *
 * Почему дубликат `id` — отказ, а не «вставим, разберёмся». Контракт:
 * «Item IDs are never reused», а документ с двумя живыми пунктами с одним `id`
 * отвергается целиком (фикстура `duplicate checklist item id`). Вставка дубля
 * сделала бы документ невалидным для сервера, поэтому отказ приходит до записи и
 * документ не меняется.
 */

import * as Y from 'yjs';

import { ULID_PATTERN, createUlid } from '../../core/ulid';
import {
  CHECKLIST_ERROR_CODES,
  ChecklistSchemaError,
  readItemChecked,
  readItemText,
  sameItemId,
} from './item';

/**
 * Отказ писателя чек-листа (AD-38).
 *
 * Тот же словарь кодов и тот же базовый класс, что у читателя: вызывающий
 * различает причину по `code`, а дверь записи ловит один базовый тип. Имя класса
 * отдельное, потому что «нельзя записать» и «нельзя прочитать» — разные исходы
 * одного правила формы.
 */
export class ChecklistWriteError extends ChecklistSchemaError {
  constructor(code: ChecklistSchemaError['code'], message: string) {
    super(code, message);
    this.name = 'ChecklistWriteError';
  }
}

/** Поля нового элемента, которые можно поставить до его вставки в документ. */
export interface NewChecklistItemShape {
  /**
   * Явный `id`; по умолчанию — ULID из общего генератора.
   *
   * Явный идентификатор нужен фикстурам и тестам. Приложение его не передаёт:
   * контракт запрещает переиспользовать удалённый `id`, а клиент истории
   * идентификаторов не ведёт — «вернуть» удалённый можно только явно, и такой
   * вызов остаётся ответственностью вызывающего (`edit.ts` историю не подменяет).
   */
  readonly id?: string;
  /** `checked` нового пункта; по умолчанию `false`. */
  readonly checked?: boolean;
}

/**
 * Поля нового пункта для `insertItem`.
 *
 * `text` — строка, из которой создаётся `Y.Text` уже после вставки элемента
 * (см. шапку модуля). `id` необязателен: в приложении его всегда генерирует
 * `createUlid()`, а тестам и фикстурам нужен явный идентификатор.
 */
export interface NewChecklistItemInput extends NewChecklistItemShape {
  /** Текст пункта; по умолчанию — пустая строка. */
  readonly text?: string;
}

/** Допустимые поля входа нового пункта — для отказа на лишнее поле (AC3). */
const NEW_ITEM_INPUT_FIELDS: ReadonlySet<string> = new Set(['id', 'text', 'checked']);

/** Допустимые поля `createItemMap`: текста здесь нет (он ставится после вставки). */
const NEW_ITEM_SHAPE_FIELDS: ReadonlySet<string> = new Set(['id', 'checked']);

/** Зависимости создания элемента: генератор `id` подменяется в тестах. */
export interface CreateItemMapOptions {
  /** Генератор идентификатора; по умолчанию общий `createUlid`. */
  readonly createId?: () => string;
}

/** Проверяет имена полей входа: лишнее поле — отказ, а не «почти то же». */
function assertKnownFields(
  input: object,
  known: ReadonlySet<string>,
): void {
  for (const key of Object.keys(input)) {
    if (!known.has(key)) {
      throw new ChecklistWriteError(
        CHECKLIST_ERROR_CODES.unsupportedItem,
        `Checklist item input has unknown field "${key}"`,
      );
    }
  }
}

/** Проверяет форму `id` и `checked` до создания элемента. */
function assertShape(shape: NewChecklistItemShape): void {
  if (shape.id !== undefined && !ULID_PATTERN.test(shape.id)) {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      'Checklist item id is not a ULID',
    );
  }

  if (shape.checked !== undefined && typeof shape.checked !== 'boolean') {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      'Checklist item checked must be a boolean',
    );
  }
}

/** Разрешает `id` нового пункта: явный или из генератора (AC1). */
function resolveItemId(
  id: string | undefined,
  options: CreateItemMapOptions,
): string {
  return id ?? (options.createId ?? createUlid)();
}

/**
 * Создаёт элемент `items` по контракту (AC1).
 *
 * Ключи ставятся в контрактном порядке `id`/`text`/`checked`; `text` — пустой
 * `Y.Text`, который заполняется уже после вставки (`insertItem`). Текст здесь не
 * принимается намеренно: `Y.Text` вне документа не принимает операций, и принять
 * строку значило бы сделать вид, что она записалась.
 */
export function createItemMap(
  shape: NewChecklistItemShape = {},
  options: CreateItemMapOptions = {},
): Y.Map<unknown> {
  assertKnownFields(shape, NEW_ITEM_SHAPE_FIELDS);
  assertShape(shape);

  const id = resolveItemId(shape.id, options);

  if (!ULID_PATTERN.test(id)) {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      'Checklist item id is not a ULID',
    );
  }

  const item = new Y.Map<unknown>();
  item.set('id', id);
  item.set('text', new Y.Text());
  item.set('checked', shape.checked ?? false);

  return item;
}

/**
 * Индекс живого пункта с данным `id`; `-1` — пункта нет (AC3, AC4).
 *
 * Живым считается элемент-`Y.Map` с полем `id`: мусор в массиве (строка, карта
 * без `id`) не «совпадает» ни с чем и не мешает проверке дубликата.
 */
export function findLiveItemIndex(
  items: Y.Array<unknown>,
  id: string,
): number {
  const entries = items.toArray();

  for (let index = 0; index < entries.length; index += 1) {
    if (sameItemId(entries[index], id)) {
      return index;
    }
  }

  return -1;
}

/**
 * Вставляет новый пункт в `items` (AC1, AC3).
 *
 * Вызывающий обязан быть внутри транзакции (её открывает дверь записи): модуль не
 * открывает свою, иначе одна правка дала бы несколько строк `yjs_updates`.
 * Дубликат `id` отвергается **до** вставки: документ остаётся прежним.
 */
export function insertItem(
  items: Y.Array<unknown>,
  input: NewChecklistItemInput = {},
  options: CreateItemMapOptions = {},
): Y.Map<unknown> {
  assertKnownFields(input, NEW_ITEM_INPUT_FIELDS);
  assertShape(input);

  if (input.text !== undefined && typeof input.text !== 'string') {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedText,
      'Checklist item text must be a string',
    );
  }

  const id = resolveItemId(input.id, options);

  if (!ULID_PATTERN.test(id)) {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      'Checklist item id is not a ULID',
    );
  }

  if (findLiveItemIndex(items, id) >= 0) {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.duplicateItemId,
      'Checklist item id is already present in the document',
    );
  }

  const item = createItemMap({ id, checked: input.checked }, options);

  items.push([item]);

  // Текст ставится уже интегрированному `Y.Text`: до вставки операций у типа нет.
  if (input.text !== undefined && input.text.length > 0) {
    setItemText(item, input.text);
  }

  return item;
}

/**
 * Меняет текст пункта, не пересоздавая ни `Y.Map`, ни `Y.Text` (AC4).
 *
 * Общий префикс и общий суффикс остаются нетронутыми: `"abc"` → `"abXc"` — одна
 * вставка в позицию 2, а замена содержимого целиком — удаление середины и вставка
 * новой. Строковый `text` в документе — отказ (`CHECKLIST_UNSUPPORTED_TEXT`), а не
 * «перезапишем мапу целиком»: такое «лечение» сломало бы идентичность пункта и
 * спрятало документ вне схемы.
 */
export function setItemText(item: Y.Map<unknown>, value: string): Y.Text {
  if (typeof value !== 'string') {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedText,
      'Checklist item text must be a string',
    );
  }

  const current = item.get('text') as unknown;

  if (!(current instanceof Y.Text)) {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedText,
      'Checklist item has no Y.Text text',
    );
  }

  const previous = current.toString();

  if (previous === value) {
    return current;
  }

  let prefix = 0;
  while (
    prefix < previous.length &&
    prefix < value.length &&
    previous[prefix] === value[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < previous.length - prefix &&
    suffix < value.length - prefix &&
    previous[previous.length - 1 - suffix] === value[value.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const removed = previous.length - prefix - suffix;
  const inserted = value.slice(prefix, value.length - suffix);

  if (removed > 0) {
    current.delete(prefix, removed);
  }

  if (inserted.length > 0) {
    current.insert(prefix, inserted);
  }

  return current;
}

/**
 * Ставит `checked` пункта (AC4).
 *
 * Пишется только boolean: `checked` — поле документа, а не строка состояния, и
 * подстановка «почти true» сделала бы документ вне схемы.
 */
export function setItemChecked(item: Y.Map<unknown>, checked: boolean): boolean {
  if (typeof checked !== 'boolean') {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      'Checklist item checked must be a boolean',
    );
  }

  item.set('checked', checked);

  return checked;
}

/**
 * Удаляет живой пункт по `id` (AC4).
 *
 * `true` — пункт удалён (ровно один), `false` — пункта не было. Логическое
 * значение, а не исключение: «удалить уже удалённое» — не отказ формы, и молчать
 * об этом тоже нельзя, поэтому исход виден вызывающему. Удалённый `id` не
 * возвращается: следующий пункт получает новый ULID от общего генератора.
 */
export function removeItemById(items: Y.Array<unknown>, id: string): boolean {
  const index = findLiveItemIndex(items, id);

  if (index < 0) {
    return false;
  }

  items.delete(index, 1);

  return true;
}

/**
 * Переставляет живой пункт на другую позицию (E9-S3, AC1, AC2; AD-4).
 *
 * Почему пересозданием, а не переносом. Yjs не даёт «перенести» интегрированный
 * `Y.Map`: `delete` + `insert` того же объекта бросает `TypeError` в
 * `YMap._integrate`, в одной транзакции тоже (проба эпика, Приложение A). Поэтому
 * порядок меняется единственным исполнимым способом: старый элемент удаляется, а на
 * его место вставляется **новый** `Y.Map` с тем же `id`, тем же текстом (новый
 * `Y.Text` с той же строкой) и тем же `checked`. Идентификатор при этом не
 * переиспользуется и не теряется — он переносится как значение.
 *
 * Цена названа, а не спрятана: текст пункта получает новую CRDT-историю. Если два
 * участника переставят один и тот же пункт одновременно, слияние может дать два
 * живых пункта с одним `id`, и тогда документ отвергается целиком
 * (`CHECKLIST_DUPLICATE_ITEM_ID` ≡ `DOCUMENT_SCHEMA_INVALID`), а не «первый
 * победил» — R7/awareness вне объёма эпика, и это осознанное поведение.
 *
 * Почему порядок операций «сначала удалить». Вставляется **другой** объект, поэтому
 * запрет из шапки модуля здесь не срабатывает, а удаление первым избавляет от
 * пересчёта индексов: `toIndex` — позиция в списке **после** перестановки.
 *
 * Отказы (AD-38): неизвестный `itemId` — `CHECKLIST_UNSUPPORTED_ITEM`, `toIndex` вне
 * `[0, length)` — `CHECKLIST_MOVE_OUT_OF_BOUNDS`. Оба приходят **до** первой
 * операции, поэтому вызывающий (дверь записи) видит отказ на клоне и документ
 * остаётся байт-в-байт прежним: ни строки `yjs_updates`, ни кадра.
 *
 * `false` — переставлять некуда: пункт уже на этой позиции. Это не отказ, а
 * отсутствие правки: строка `yjs_updates` без структур засорила бы хвост.
 */
export function moveItem(
  items: Y.Array<unknown>,
  itemId: string,
  toIndex: number,
): boolean {
  const fromIndex = findLiveItemIndex(items, itemId);

  if (fromIndex < 0) {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      'Checklist item is not present in the document',
    );
  }

  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= items.length) {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.moveOutOfBounds,
      'Checklist item position is outside the document order',
    );
  }

  if (toIndex === fromIndex) {
    return false;
  }

  const source = items.get(fromIndex);

  if (!(source instanceof Y.Map)) {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      'Checklist item at the source position is not a map',
    );
  }

  const id = source.get('id') as unknown;
  const text = readItemText(source);
  const checked = readItemChecked(source);

  if (typeof id !== 'string' || !ULID_PATTERN.test(id)) {
    throw new ChecklistWriteError(
      CHECKLIST_ERROR_CODES.unsupportedItem,
      'Checklist item id is not a ULID',
    );
  }

  // Удаление старого и вставка нового — одна транзакция вызывающего: дверь записи
  // открывает её на клоне, поэтому здесь своей транзакции нет.
  items.delete(fromIndex, 1);

  const moved = createItemMap({ id, checked });
  items.insert(toIndex, [moved]);

  // Текст ставится уже интегрированному `Y.Text` — до вставки операций у типа нет.
  if (text.length > 0) {
    setItemText(moved, text);
  }

  return true;
}

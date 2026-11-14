/**
 * Детерминированная сериализация `SyncCommand` (AC2, AD-29).
 *
 * Зачем свой сериализатор, а не `JSON.stringify`. `payload_json` — не «примерно
 * те же данные», а байты, по которым сервер отличает повтор от подмены: контракт
 * 1.1.0 обещает, что «точный повтор того же `commandId` и **RFC 8785 canonical
 * payload** возвращает исходный результат с `duplicate: true`», а повтор
 * `commandId` с другим payload — `COMMAND_ID_REUSED`. `JSON.stringify` пишет
 * ключи в порядке вставки, поэтому два объекта с одинаковым содержимым дают
 * разные строки, и «та же команда» перестаёт быть сравнимой побайтово. Здесь
 * порядок ключей — часть формата.
 *
 * Что именно взято из RFC 8785 и что сознательно не взято:
 * - **Взято:** сортировка ключей объекта по возрастанию кодовых единиц UTF-16
 *   (§3.2.3) и запись чисел в короткой форме (`String(n)` для целых).
 * - **Взято:** только то подмножество значений, которое встречается в
 *   `SyncCommand` схемы 1.1.0 — строки, целые числа, `true`/`false`, `null`,
 *   массивы и объекты. Дробных чисел в командах нет ни одного, поэтому
 *   `NaN`, `Infinity` и нецелые отвергаются типизированно, а не «печатаются как
 *   получится»: `JSON.stringify(NaN)` даёт `null`, и сервер увидел бы `null` там,
 *   где клиент имел в виду число.
 * - **Взято:** отказ на `-0`. `String(-0)` — `'0'`, то есть разные значения
 *   склеились бы в один payload, а `-0` в схемах не встречается.
 * - **Не взято:** нормализация чисел с плавающей точкой (§3.2.2.3) — она нужна
 *   только дробным, которых в подмножестве нет.
 * - **Не взято:** экранирование по §3.2.2.2 целиком; строки пишет
 *   `JSON.stringify`, который экранирует управляющие символы, кавычку и
 *   обратную косую черту, а одиночные суррогаты — как `\udXXX` (well-formed
 *   stringify). Для ключей и значений схемы 1.1.0 это совпадает с RFC 8785.
 *
 * Сообщения об ошибках не содержат ни значений, ни имён ключей — только глубину
 * вложенности и вид значения (AD-39): текст заметки не должен попадать в лог
 * через сообщение о плохом payload.
 */

import { OUTBOX_ERROR_CODES, OutboxError } from './types';

/** Отказ сериализации: путь не называется, чтобы не тащить payload в лог. */
function reject(depth: number, kind: string): never {
  throw new OutboxError(
    OUTBOX_ERROR_CODES.invalidCommand,
    `Canonical JSON rejects ${kind} at depth ${depth}`,
  );
}

/**
 * Порядок ключей RFC 8785 §3.2.3 — по кодовым единицам UTF-16, не по локали.
 *
 * `Array.prototype.sort()` по умолчанию сравнивает строки так же (по кодовым
 * единицам), но полагаться на это молча нельзя: компаратор задан явно, чтобы
 * «канонический порядок» был читаемым утверждением, а не свойством стандартной
 * библиотеки, которое кто-то может поменять вместе с полифилом.
 */
function compareCodeUnits(left: string, right: string): number {
  const shared = Math.min(left.length, right.length);

  for (let index = 0; index < shared; index += 1) {
    const difference = left.charCodeAt(index) - right.charCodeAt(index);

    if (difference !== 0) {
      return difference;
    }
  }

  return left.length - right.length;
}

/** Строка в кавычках: экранирование делает `JSON.stringify` (RFC 8785 §3.2.2.2). */
function serializeString(value: string): string {
  const quoted: string | undefined = JSON.stringify(value);

  if (typeof quoted !== 'string') {
    // Недостижимо: для строки `JSON.stringify` всегда возвращает строку.
    throw new OutboxError(OUTBOX_ERROR_CODES.invalidCommand, 'Canonical JSON rejects string');
  }

  return quoted;
}

/**
 * Число: только целое, конечное и не `-0`.
 *
 * Для целых в диапазоне `Number.isSafeInteger` десятичная запись `String(n)`
 * совпадает с RFC 8785 (`1e21` недостижимо: это уже не безопасное целое).
 */
function serializeNumber(value: number, depth: number): string {
  if (!Number.isFinite(value)) {
    reject(depth, 'non-finite number');
  }

  if (Object.is(value, -0)) {
    reject(depth, 'negative zero');
  }

  if (!Number.isSafeInteger(value)) {
    reject(depth, 'non-integer number');
  }

  return String(value);
}

/** Массив: порядок сохраняется, значения сериализуются по тем же правилам. */
function serializeArray(value: readonly unknown[], depth: number): string {
  const items: string[] = [];

  for (const item of value) {
    items.push(serializeValue(item, depth + 1));
  }

  return `[${items.join(',')}]`;
}

/**
 * Объект: ключи сортируются, значения сериализуются по тем же правилам.
 *
 * Принимаются только «простые» объекты (прототип `Object.prototype` или `null`):
 * `Uint8Array`, `Date`, `Map` и экземпляры классов имеют собственные перечислимые
 * ключи, и молчаливая сериализация сделала бы из байтов объект `{"0":…}`, а из
 * даты — пустой объект. Такие значения — типизированный отказ, а не «что-то
 * похожее на JSON».
 */
function serializeObject(value: object, depth: number): string {
  const prototype: unknown = Object.getPrototypeOf(value);

  if (prototype !== Object.prototype && prototype !== null) {
    reject(depth, 'non-plain object');
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort(compareCodeUnits);
  const members: string[] = [];

  for (const key of keys) {
    members.push(`${serializeString(key)}:${serializeValue(record[key], depth + 1)}`);
  }

  return `{${members.join(',')}}`;
}

/** Одно значение по правилам подмножества RFC 8785. */
function serializeValue(value: unknown, depth: number): string {
  if (value === null) {
    return 'null';
  }

  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'string':
      return serializeString(value);
    case 'number':
      return serializeNumber(value, depth);
    case 'object':
      return Array.isArray(value) ? serializeArray(value, depth) : serializeObject(value, depth);
    default:
      // `undefined`, `function`, `symbol`, `bigint`: в схеме 1.1.0 их нет.
      return reject(depth, typeof value);
  }
}

/**
 * Каноническая строка JSON для `payload_json` (AC2).
 *
 * Один и тот же объект, собранный в другом порядке ключей, даёт побайтово ту же
 * строку — на этом держится и AC2, и AD-29: повторная сериализация не создаёт
 * «почти ту же» команду.
 */
export function canonicalJson(value: unknown): string {
  return serializeValue(value, 0);
}

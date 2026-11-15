/**
 * ULID без новых зависимостей (E2-S2, нарезка §3.5, AD-12).
 *
 * Зачем свой генератор. `requestId` refresh — единственное место эпика, где нужен
 * идентификатор, который (а) монотонен, (б) уникален в пределах миллисекунды,
 * (в) не тянет пакет. `ulid` и `react-native-get-random-values` в закреплённом
 * стеке отсутствуют, а `crypto.randomUUID()` в Hermes не гарантирован.
 *
 * Формат — ULID (26 символов Crockford base32, без `I`, `L`, `O`, `U`):
 * 10 символов 48-битной метки времени и 16 символов 80 случайных бит. Строки
 * одного генератора сравнимы лексикографически в порядке создания, поэтому
 * «монотонность» проверяется сравнением строк, а не разбором полей.
 *
 * Источник случайности инъектируется: тесты подставляют детерминированный
 * заполнитель и не зависят от системного CSPRNG. В runtime при наличии
 * `crypto.getRandomValues` используется он; иначе — fallback на `Math.random`,
 * счётчик и время. Fallback **не криптостоек**: для `requestId` это приемлемо
 * (защита от replay серверная — семейство токенов и 30-секундное окно),
 * риск зафиксирован в отчёте стори и в `epics.md`.
 */

/** Длина ULID в символах. */
export const ULID_LENGTH = 26;

/**
 * Форма ULID из контракта: 26 символов Crockford base32 без `I`, `L`, `O`, `U`.
 *
 * Один литерал на клиент: им проверяются `id` расписания, ключи overlay и `id`
 * элементов checklist, а «своя» копия в каждом срезе разошлась бы с контрактом
 * молча. Проверяется только форма, а не время/уникальность: идентификаторы
 * приходят с сервера или из документа (AD-14).
 */
export const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** Алфавит Crockford base32: 32 символа, без `I`, `L`, `O`, `U`. */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Символов метки времени: 10 × 5 бит = 50 бит под 48-битное значение. */
const TIME_CHARS = 10;

/** Случайных байт: 80 бит = 16 символов по 5 бит. */
const RANDOM_BYTES = 10;

/** Максимум 48-битной метки времени (год ~10889). */
const MAX_TIMESTAMP = 2 ** 48 - 1;

/**
 * Заполняет массив случайными байтами.
 *
 * Источник не возвращает значение: вызывающему нужен сам буфер, а лишняя
 * аллокация на каждый `requestId` в горячем пути не нужна.
 */
export type RandomBytesSource = (target: Uint8Array) => void;

export interface UlidOptions {
  /** Часы; по умолчанию `Date.now`. */
  readonly now?: () => number;
  /** Источник случайности; по умолчанию CSPRNG с fallback (см. модуль). */
  readonly randomBytes?: RandomBytesSource;
}

interface CryptoLike {
  getRandomValues?(array: Uint8Array): Uint8Array;
}

/** Счётчик fallback-источника: отличает вызовы внутри одной миллисекунды. */
let fallbackCounter = 0;

function fillFallback(target: Uint8Array): void {
  for (let index = 0; index < target.length; index += 1) {
    fallbackCounter = (fallbackCounter + 1) % 0xffff_ffff;
    const clock = Date.now() >>> ((index % 4) * 8);
    target[index] =
      Math.floor(Math.random() * 256) ^
      (fallbackCounter & 0xff) ^
      (clock & 0xff);
  }
}

/**
 * Источник по умолчанию: `crypto.getRandomValues`, если он есть в runtime.
 *
 * Проверка идёт при каждом вызове: полифилы и тестовая среда могут появить
 * `crypto` уже после загрузки модуля, и кэшировать «его нет» значило бы
 * навсегда остаться на слабом источнике.
 */
function defaultRandomBytes(target: Uint8Array): void {
  const cryptoObject = (globalThis as { crypto?: CryptoLike }).crypto;

  if (typeof cryptoObject?.getRandomValues === 'function') {
    cryptoObject.getRandomValues(target);
    return;
  }

  fillFallback(target);
}

/** Метка времени: `TIME_CHARS` символов base32, старшие разряды — первыми. */
function encodeTime(timestamp: number): string {
  let text = '';
  let remaining = timestamp;

  for (let index = 0; index < TIME_CHARS; index += 1) {
    text = CROCKFORD[remaining % 32] + text;
    remaining = Math.floor(remaining / 32);
  }

  return text;
}

/** Случайная часть: 80 бит читаются как непрерывный битовый поток по 5 бит. */
function encodeRandom(bytes: Uint8Array): string {
  let text = '';
  let buffer = 0;
  let bits = 0;
  let cursor = 0;

  for (let index = 0; index < RANDOM_BYTES * 8 / 5; index += 1) {
    while (bits < 5) {
      buffer = (buffer << 8) | (bytes[cursor] ?? 0);
      bits += 8;
      cursor += 1;
    }

    bits -= 5;
    text += CROCKFORD[(buffer >> bits) & 31];
  }

  return text;
}

/**
 * Инкремент случайной части как 80-битного big-endian целого.
 *
 * Возвращает `false`, если все 80 бит уже `0xff`: тогда вызывающий переходит в
 * следующую миллисекунду. Это и есть монотонность в пределах одной мс.
 */
function incrementRandom(bytes: Uint8Array): boolean {
  for (let index = bytes.length - 1; index >= 0; index -= 1) {
    const current = bytes[index] ?? 0;
    if (current < 0xff) {
      bytes[index] = current + 1;
      return true;
    }
    bytes[index] = 0;
  }

  return false;
}

/**
 * Создаёт генератор ULID с собственным состоянием монотонности.
 *
 * Состояние локально на генератор: два независимых генератора могут выдать
 * одинаковую строку в одну миллисекунду — поэтому в приложении используется
 * один общий (`createUlid`), а тесты создают свои, чтобы не влиять друг на друга.
 */
export function createUlidGenerator(options: UlidOptions = {}): () => string {
  const now = options.now ?? Date.now;
  const randomBytes = options.randomBytes ?? defaultRandomBytes;

  let lastTimestamp = -1;
  let lastRandom: Uint8Array | null = null;

  return (): string => {
    const raw = Math.floor(now());

    if (!Number.isFinite(raw) || raw < 0) {
      throw new RangeError('ULID timestamp must be a non-negative finite number');
    }

    let timestamp = Math.min(raw, MAX_TIMESTAMP);

    if (lastRandom !== null && timestamp <= lastTimestamp) {
      timestamp = lastTimestamp;

      if (incrementRandom(lastRandom)) {
        return encodeTime(timestamp) + encodeRandom(lastRandom);
      }

      // 80 случайных бит исчерпаны внутри одной мс: переходим вперёд, иначе
      // два вызова вернули бы одинаковую строку.
      timestamp += 1;
      lastTimestamp = timestamp;
      lastRandom = new Uint8Array(RANDOM_BYTES);
      randomBytes(lastRandom);
      return encodeTime(timestamp) + encodeRandom(lastRandom);
    }

    lastTimestamp = timestamp;
    lastRandom = new Uint8Array(RANDOM_BYTES);
    randomBytes(lastRandom);

    return encodeTime(timestamp) + encodeRandom(lastRandom);
  };
}

/** Общий генератор приложения: одна точка монотонности на процесс. */
export const createUlid = createUlidGenerator();

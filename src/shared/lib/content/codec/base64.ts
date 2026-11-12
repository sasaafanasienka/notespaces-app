/**
 * Канонический base64 контента — RFC 4648 §4 (padded), AC1, AD-54.
 *
 * Зачем свой кодек, а не `btoa`/`Buffer`/`lib0`. В runtime Expo нет ни `Buffer`,
 * ни `btoa`; `lib0/buffer` есть (он приходит с `yjs`), но он реализует base64
 * **без** проверки каноничности: он принимает `base64url` и потерянный паддинг и
 * молча декодирует то, что сервер не имел права прислать. Контракт требует
 * ровно RFC 4648 §4: алфавит `A–Z a–z 0–9 + /`, длина кратна 4, `=` только в
 * конце и в правильном количестве, ненулевые хвостовые биты — отказ. Поэтому
 * декодер строгий, а `lib0` остаётся оракулом каноничности в тестах
 * (`lib0/buffer.toBase64` на случайных байтах), не источником истины.
 *
 * Ошибки типизированы (AD-38): каждое правило имеет свой код, поэтому тест
 * доказывает не «что-то упало», а какое именно правило сработало. Сообщение
 * содержит позицию, но никогда не содержит сами байты документа — контент
 * заметки не попадает в логи (AD-39).
 */

/** Коды отказа декодера: по одному на правило RFC 4648 §4 (AC1). */
export type Base64ErrorCode =
  /** Символ вне алфавита: пробел, перевод строки, `-`, `_`, эмодзи. */
  | 'INVALID_ALPHABET'
  /** Длина вида `4n + 1` невозможна ни в одной канонической форме. */
  | 'INVALID_LENGTH'
  /** Паддинг отрезан: длина не кратна 4, а `=` в конце нет. */
  | 'MISSING_PADDING'
  /** `=` не в конце, больше двух или не в том количестве. */
  | 'INVALID_PADDING'
  /** Хвостовые биты последнего секстета не нулевые (`AB==`). */
  | 'TRAILING_BITS';

/**
 * Отказ кодека.
 *
 * Класс, а не литерал: `throw` не-`Error` ломает стек, а `instanceof` даёт
 * проверку в рантайме. Код — часть контракта функции, поэтому он читается
 * вызывающим, а не разбирается из текста сообщения.
 */
export class Base64Error extends Error {
  /** Какое правило нарушено. */
  readonly code: Base64ErrorCode;
  /** Позиция первого проблемного символа, если она известна. */
  readonly position: number | null;

  constructor(code: Base64ErrorCode, message: string, position?: number) {
    super(`Invalid base64: ${message}`);
    this.name = 'Base64Error';
    this.code = code;
    this.position = position ?? null;
  }
}

/** Алфавит RFC 4648 §4 — единственный допустимый (AC1). */
export const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Символ паддинга: только он, только в конце. */
export const BASE64_PADDING = '=';

const BASE64_VALUES = new Map<string, number>(
  BASE64_ALPHABET.split('').map((character, index) => [character, index] as const),
);

/**
 * Кодирует байты в каноническую форму: всегда с паддингом до длины, кратной 4.
 *
 * `encode(decode(x)) === x` для любого канонического `x` — это и есть проверка
 * каноничности на фикстурах (AC1).
 */
export function encodeBase64(bytes: Uint8Array): string {
  let encoded = '';

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const triple = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);

    encoded += BASE64_ALPHABET[(triple >> 18) & 0x3f];
    encoded += BASE64_ALPHABET[(triple >> 12) & 0x3f];
    encoded += second === undefined ? BASE64_PADDING : BASE64_ALPHABET[(triple >> 6) & 0x3f];
    encoded += third === undefined ? BASE64_PADDING : BASE64_ALPHABET[triple & 0x3f];
  }

  return encoded;
}

/**
 * Декодирует строго канонический base64 (AC1).
 *
 * Порядок проверок не случаен: сначала алфавит (иначе `=` внутри `base64url`
 * дал бы невнятный отказ на длине), затем паддинг, затем длина и хвостовые
 * биты. Каждая ветка — отдельный код ошибки, чтобы отказ был диагностируемым.
 */
export function decodeBase64(text: string): Uint8Array {
  if (text.length === 0) {
    return new Uint8Array(0);
  }

  const firstPadding = text.indexOf(BASE64_PADDING);
  const bodyLength = firstPadding === -1 ? text.length : firstPadding;
  const paddingLength = text.length - bodyLength;

  for (let index = 0; index < bodyLength; index += 1) {
    const character = text[index] ?? '';

    if (!BASE64_VALUES.has(character)) {
      throw new Base64Error(
        'INVALID_ALPHABET',
        `character ${JSON.stringify(character)} is not in the RFC 4648 alphabet`,
        index,
      );
    }
  }

  if (paddingLength > 0) {
    for (let index = bodyLength + 1; index < text.length; index += 1) {
      if (text[index] !== BASE64_PADDING) {
        throw new Base64Error(
          'INVALID_PADDING',
          `padding is interrupted at position ${index}`,
          index,
        );
      }
    }

    if (paddingLength > 2) {
      throw new Base64Error(
        'INVALID_PADDING',
        `${paddingLength} padding characters cannot close a quantum`,
        bodyLength,
      );
    }

    const remainder = bodyLength % 4;

    // `4n + 1` не закрывается паддингом ни одним количеством `=`.
    if (remainder === 1 || remainder === 0 || paddingLength !== 4 - remainder) {
      throw new Base64Error(
        'INVALID_PADDING',
        `${paddingLength} padding characters do not fit ${bodyLength} body characters`,
        bodyLength,
      );
    }
  } else {
    const remainder = bodyLength % 4;

    if (remainder === 1) {
      throw new Base64Error(
        'INVALID_LENGTH',
        'body length is 4n + 1, which no base64 encoding can produce',
        bodyLength,
      );
    }

    if (remainder !== 0) {
      throw new Base64Error(
        'MISSING_PADDING',
        'body length is not a multiple of 4 and has no padding',
        bodyLength,
      );
    }
  }

  const bytes = new Uint8Array((bodyLength * 6) >> 3);
  let buffer = 0;
  let bits = 0;
  let offset = 0;

  for (let index = 0; index < bodyLength; index += 1) {
    const value = BASE64_VALUES.get(text[index] ?? '') ?? 0;
    buffer = ((buffer << 6) | value) & 0xff_ffff;
    bits += 6;

    if (bits >= 8) {
      bits -= 8;
      bytes[offset] = (buffer >> bits) & 0xff;
      offset += 1;
    }
  }

  // Ненулевые хвостовые биты означают, что строку собрали не из этих байт:
  // канонический энкодер всегда оставляет их нулями (AC1, `AB==`).
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) {
    throw new Base64Error(
      'TRAILING_BITS',
      'the last quantum has non-zero trailing bits',
      bodyLength,
    );
  }

  return bytes;
}

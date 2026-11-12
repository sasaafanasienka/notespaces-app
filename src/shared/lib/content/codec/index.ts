/**
 * Публичный API кодека контента (AC1).
 *
 * Наружу уходят только две функции и типизированный отказ: кодек — чистая
 * функция над байтами, у него нет ни состояния, ни зависимостей от Yjs.
 */
export {
  BASE64_ALPHABET,
  BASE64_PADDING,
  Base64Error,
  decodeBase64,
  encodeBase64,
  type Base64ErrorCode,
} from './base64';

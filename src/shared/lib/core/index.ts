/**
 * Публичный API среза `shared/lib/core` (AD-50).
 *
 * Чистые утилиты без сети, React и хранилища. Сейчас здесь только ULID: он нужен
 * сессии для `requestId` refresh и ничего не знает о сессии.
 */
export {
  createUlid,
  createUlidGenerator,
  ULID_LENGTH,
  ULID_PATTERN,
  type RandomBytesSource,
  type UlidOptions,
} from './ulid';

/**
 * Коды закрытия realtime-соединения из `x-notespaces-protocol.closeCodes`
 * контракта 2.0.0.
 *
 * Здесь только значения и предикат: маршрутизация (какой код в какое состояние
 * движка и какой backoff) — S3. Кодек не имеет права решать, переподключаться
 * или нет; он даёт движку один источник чисел, чтобы 1002/1008/1009 не
 * расползлись по коду литералами.
 */

export const CLOSE_CODES = {
  /** Нормальное закрытие. */
  NORMAL: 1000,
  /** Битый кадр или неподдерживаемый сабпротокол. */
  PROTOCOL_ERROR: 1002,
  /** Невалидный/истёкший тикет, доступ отозван или заметка удалена. */
  POLICY_VIOLATION: 1008,
  /** Кадр превышает лимит приложения. */
  MESSAGE_TOO_BIG: 1009,
  /** Непредвиденный сбой сервера; переподключение с backoff. */
  INTERNAL_ERROR: 1011,
  /** Актор заметки перегружен; переподключение с backoff. */
  TRY_AGAIN_LATER: 1013,
  /** Тикет уже израсходован. */
  TICKET_ALREADY_CONSUMED: 4001,
  /** Версия схемы контента не поддерживается. */
  SCHEMA_VERSION_UNSUPPORTED: 4002,
  /** Retired/unsupported protocol или upgrade; non-retryable (AD-59). */
  UPGRADE_REQUIRED: 4003,
} as const;

export type CloseCode = (typeof CLOSE_CODES)[keyof typeof CLOSE_CODES];

const KNOWN_CLOSE_CODES: readonly number[] = Object.values(CLOSE_CODES);

/** Отличает код контракта от произвольного числа (например, из серверного close). */
export function isCloseCode(value: number): value is CloseCode {
  return KNOWN_CLOSE_CODES.includes(value);
}

/**
 * Лимиты протокола — единственное место в `src`, где записаны эти числа (AD-5).
 *
 * Источник — `x-notespaces-protocol.limits` из
 * `contracts/releases/1.1.0/asyncapi.yaml`. Почему отдельный модуль, а не
 * константы по месту: лимит проверяет и кодек (кадр), и движок (соединения),
 * и компакция (документ). Число, продублированное в потребителе, переживает
 * изменение контракта и превращается в дефект, который видно только на
 * staging. Поэтому значения живут здесь, а потребители импортируют
 * `PROTOCOL_LIMITS` и `assertWithinLimit`; `limits.test.ts` сканирует `src` и
 * доказывает, что десятичных дублей нет.
 *
 * Проверка устроена «до появления байтов»: `assertWithinLimit` вызывается
 * раньше, чем аллоцируется буфер кадра, поэтому слишком большой кадр не
 * создаётся вовсе, а превышение приходит типизированным
 * `ProtocolFrameError('MESSAGE_TOO_LARGE')` с полем `limitBytes`.
 */

import { ProtocolFrameError } from './protocolError';

export const PROTOCOL_LIMITS = {
  /** Максимальный размер входящего кадра, байт (1 MiB). */
  maxInboundFrameBytes: 1048576,
  /** Максимальный размер закодированного Yjs-апдейта, байт (900 KiB). */
  maxEncodedUpdateBytes: 921600,
  /** Максимальный размер awareness-апдейта, байт (16 KiB). */
  maxAwarenessBytes: 16384,
  /** Максимальный размер документа заметки, байт (512 KiB). */
  maxEncodedDocumentBytes: 524288,
  /**
   * Максимальная длина base64-поля `update` в `SAVE`/`FirstSavedVersionRequest`:
   * `ceil(524288 / 3) * 4 = 699052` (asyncapi 2.0.0 `SaveBatchRequest.update`).
   */
  maxSaveUpdateBase64Chars: 699052,
  /** Размер куска снапшота при отправке, байт (512 KiB). */
  snapshotChunkBytes: 524288,
  /** Максимум соединений одного пользователя на одну заметку. */
  maxConnectionsPerUserPerNote: 5,
} as const;

export type ProtocolLimitName = keyof typeof PROTOCOL_LIMITS;

/**
 * Проверяет значение против лимита и бросает `MESSAGE_TOO_LARGE`.
 *
 * Граница включительная: ровно `limit` — допустимо, `limit + 1` — уже нет.
 * Так требует контракт и так проверяют тесты с обеих сторон каждой границы.
 */
export function assertWithinLimit(limit: ProtocolLimitName, value: number): void {
  const limitBytes = PROTOCOL_LIMITS[limit];

  if (value > limitBytes) {
    throw new ProtocolFrameError(
      'MESSAGE_TOO_LARGE',
      `${limit} exceeded: ${String(value)} > ${String(limitBytes)}`,
      { limitBytes },
    );
  }
}

/** Типобезопасная проверка без исключения — для мест, где нужен предикат. */
export function isWithinLimit(limit: ProtocolLimitName, value: number): boolean {
  return value <= PROTOCOL_LIMITS[limit];
}

/**
 * Политика повторов HTTP (AD-38, AC5).
 *
 * Правила зафиксированы здесь, а не в цикле клиента, чтобы каждое можно было
 * проверить отдельно:
 * - ретраится только идемпотентный GET; POST не повторяется ни при каких
 *   условиях (онлайн-мутации AD-48 идут со своим `Idempotency-Key` и своим
 *   решением о повторе, а не «на всякий случай»);
 * - ретраятся сетевой отказ, `429` и `503`; прочие `4xx` — терминальны;
 * - задержка — экспоненциальная с full jitter, `Retry-After` важнее расчёта;
 * - число попыток ограничено `HTTP_MAX_ATTEMPTS` (конфиг).
 *
 * Функции чистые: время и случайность приходят параметрами, поэтому тест
 * проверяет именно задержки и число попыток, не полагаясь на реальные таймеры.
 */

/** Отказ, о котором политике достаточно знать, ретраибелен ли он. */
export interface RetryFailure {
  readonly retryable: boolean;
}

/** `429` и `503` — единственные статусы, которые сервер просит повторить (AD-38). */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 503;
}

/** Повтор разрешён только для GET и только для ретраибельного отказа. */
export function shouldRetry(method: string, failure: RetryFailure): boolean {
  return method === 'GET' && failure.retryable;
}

/**
 * Полная задержка с full jitter: `random() * base * 2^(attempt - 1)`.
 *
 * `attempt` — номер попытки, которая только что отказала (1-based). Jitter
 * обязателен (AD-23): без него клиенты синхронизируются и добивают сервер,
 * который уже ответил `429`.
 */
export function fullJitterDelayMs(
  attempt: number,
  baseDelayMs: number,
  random: () => number,
): number {
  const ceiling = baseDelayMs * 2 ** Math.max(0, attempt - 1);
  return Math.floor(random() * ceiling);
}

export interface NextDelayOptions {
  /** Номер отказавшей попытки, 1-based. */
  readonly attempt: number;
  readonly baseDelayMs: number;
  readonly random: () => number;
  /** Значение `Retry-After` в миллисекундах, если сервер его прислал. */
  readonly retryAfterMs?: number;
}

/**
 * Задержка перед следующей попыткой.
 *
 * `Retry-After` — прямое указание сервера, поэтому оно заменяет расчёт, а не
 * складывается с ним: иначе клиент ждал бы дольше, чем просил сервер, и
 * выходил за объявленное окно повтора.
 */
export function nextDelayMs(options: NextDelayOptions): number {
  const { attempt, baseDelayMs, random, retryAfterMs } = options;

  if (retryAfterMs !== undefined) {
    return Math.max(0, Math.floor(retryAfterMs));
  }

  return fullJitterDelayMs(attempt, baseDelayMs, random);
}

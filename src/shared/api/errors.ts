/**
 * Типизированные ошибки клиента (AD-38, AC4).
 *
 * `application/problem+json` не превращается в строку: из него берутся `code`,
 * `status`, `traceId`, `detail` и `Retry-After`, а неизвестный `code` становится
 * `UNSUPPORTED` — не «ближайшим похожим». Это принципиально: маппинг неизвестного
 * кода в существующий заставил бы приложение принять неверное решение, например
 * ретраить `403` как `429`.
 *
 * Неизвестные поля документа сохраняются в `raw`, чтобы диагностика не теряла
 * то, чего клиент ещё не знает (AD-38: неизвестное не выбрасывается).
 *
 * Ошибка — класс, а не литерал: `throw` объекта, не являющегося `Error`, ломает
 * стек и превращает отладку в догадки, а `instanceof` даёт проверку в рантайме.
 */

import type { components } from './contract';
import { isRetryableStatus } from './retry';
import { getHeader, parseRetryAfterMs, type HttpHeaders } from './transport';

/** `Problem.code` из закреплённого контракта 1.1.0. */
export type ProblemCode = components['schemas']['Problem']['code'];

/**
 * Коды, которые клиент понимает: enum контракта плюс собственный `UNSUPPORTED`.
 * `UNSUPPORTED` в контракте отсутствует намеренно — это клиентское состояние
 * «сервер прислал код, которого эта сборка не знает» (AD-38).
 */
export type ProblemCodeValue = ProblemCode | 'UNSUPPORTED';

/**
 * Все коды enum контракта.
 *
 * Массив — не копия «на память»: тип элемента `ProblemCode`, поэтому пропущенный
 * или лишний код не компилируется. Тест `errors.test.ts` дополнительно
 * доказывает, что массив покрывает весь union (на каждый код есть тест) и что
 * разбор каждого кода даёт ровно этот код.
 */
export const PROBLEM_CODES: readonly ProblemCode[] = [
  'INVALID_REQUEST',
  'INITIAL_SYNC_REQUIRED',
  'VALIDATION_FAILED',
  'UNAUTHORIZED',
  'SESSION_REVOKED',
  'EMAIL_NOT_VERIFIED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'SCHEMA_VERSION_UNSUPPORTED',
  'WORKSPACE_DELETION_IN_PROGRESS',
  'METADATA_CONFLICT',
  'IDEMPOTENCY_KEY_REUSED',
  'COMMAND_ID_REUSED',
  'TOKEN_REUSE_DETECTED',
  'TOKEN_RETRY_WINDOW_EXPIRED',
  'GONE',
  'RATE_LIMITED',
  'PAYLOAD_TOO_LARGE',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
];

export type ApiErrorKind =
  | 'problem'
  | 'network'
  | 'invalid-response'
  | 'aborted';

export interface ProblemErrorInput {
  readonly code: ProblemCodeValue;
  readonly status: number;
  readonly traceId: string;
  readonly retryAfterMs?: number;
  readonly detail?: string;
  readonly raw?: Readonly<Record<string, unknown>>;
}

/**
 * Ошибка одного запроса.
 *
 * `kind` различает классы отказов: `problem` — сервер прислал документ,
 * `network` — до сервера не дошли или не дождались, `invalid-response` —
 * ответ пришёл, но нарушает контракт (например, `200` без `ETag`, AC7),
 * `aborted` — вызывающий отменил запрос.
 */
export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly code?: ProblemCodeValue;
  readonly status?: number;
  readonly traceId?: string;
  readonly retryAfterMs?: number;
  readonly detail?: string;
  readonly retryable: boolean;
  readonly raw?: Readonly<Record<string, unknown>>;
  readonly origin?: unknown;

  private constructor(
    kind: ApiErrorKind,
    message: string,
    fields: {
      code?: ProblemCodeValue;
      status?: number;
      traceId?: string;
      retryAfterMs?: number;
      detail?: string;
      retryable: boolean;
      raw?: Readonly<Record<string, unknown>>;
      origin?: unknown;
    },
  ) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.code = fields.code;
    this.status = fields.status;
    this.traceId = fields.traceId;
    this.retryAfterMs = fields.retryAfterMs;
    this.detail = fields.detail;
    this.retryable = fields.retryable;
    this.raw = fields.raw;
    this.origin = fields.origin;
  }

  /** Ошибка из документа `application/problem+json`. */
  static problem(input: ProblemErrorInput): ApiError {
    const label = `${input.code} (HTTP ${input.status})`;
    return new ApiError('problem', `Request failed: ${label}`, {
      code: input.code,
      status: input.status,
      traceId: input.traceId,
      retryAfterMs: input.retryAfterMs,
      detail: input.detail,
      retryable: isRetryableStatus(input.status),
      raw: input.raw,
    });
  }

  /** Сетевой отказ или таймаут: до ответа дело не дошло, повтор допустим. */
  static network(origin?: unknown): ApiError {
    return new ApiError('network', 'Network request failed', {
      retryable: true,
      origin,
    });
  }

  /** Вызывающий отменил запрос: повторять нельзя, это его решение (AC5). */
  static aborted(origin?: unknown): ApiError {
    return new ApiError('aborted', 'Request aborted', {
      retryable: false,
      origin,
    });
  }

  /**
   * Ответ нарушает контракт (AC7: `200` без `ETag`).
   *
   * Класс `INVALID_REQUEST`: клиент получил то, что не может применить, и не
   * имеет права выдумать значение (`etag: ''` выглядел бы как валидатор).
   */
  static invalidResponse(status: number, detail: string): ApiError {
    return new ApiError('invalid-response', `Invalid response: ${detail}`, {
      code: 'INVALID_REQUEST',
      status,
      traceId: '',
      detail,
      retryable: false,
    });
  }
}

/** Узкая проверка: значение — код из enum контракта. */
export function isProblemCode(value: unknown): value is ProblemCode {
  return (
    typeof value === 'string' &&
    (PROBLEM_CODES as readonly string[]).includes(value)
  );
}

function parseJsonObject(
  text: string,
): Readonly<Record<string, unknown>> | undefined {
  if (text.trim().length === 0) return undefined;

  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return undefined;
    }
    return parsed as Readonly<Record<string, unknown>>;
  } catch {
    return undefined;
  }
}

export interface ProblemResponse {
  readonly status: number;
  readonly headers: HttpHeaders;
  readonly text: string;
}

/**
 * Разбор `application/problem+json` (AC4).
 *
 * Неизвестный `code` и неразборчивый документ дают `UNSUPPORTED`: клиент знает,
 * что запрос не удался, но не притворяется, что понял причину. `Retry-After`
 * читается из заголовков, а не из тела, — он объявлен заголовком.
 */
export function parseProblemResponse(response: ProblemResponse): ApiError {
  const retryAfterMs = parseRetryAfterMs(response.headers);
  const document = parseJsonObject(response.text);

  if (document === undefined) {
    return ApiError.problem({
      code: 'UNSUPPORTED',
      status: response.status,
      traceId: '',
      retryAfterMs,
      detail: `Unparsable problem document (HTTP ${response.status})`,
      raw: {},
    });
  }

  const rawCode = document['code'];
  const code: ProblemCodeValue = isProblemCode(rawCode)
    ? rawCode
    : 'UNSUPPORTED';

  const rawTraceId = document['traceId'];
  const traceId = typeof rawTraceId === 'string' ? rawTraceId : '';

  const rawDetail = document['detail'];
  const detail = typeof rawDetail === 'string' ? rawDetail : undefined;

  return ApiError.problem({
    code,
    status: response.status,
    traceId,
    retryAfterMs,
    detail,
    raw: document,
  });
}

/** `ETag` ответа; отсутствие валидатора — не пустая строка, а `undefined`. */
export function readEtag(headers: HttpHeaders): string | undefined {
  return getHeader(headers, 'etag');
}

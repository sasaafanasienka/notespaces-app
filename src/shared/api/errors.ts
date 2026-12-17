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

/** `Problem.code` из закреплённого контракта 2.0.0. */
export type ProblemCode = components['schemas']['Problem']['code'];

/**
 * Коды, которые выставляет сам клиент, а не сервер (AD-38).
 *
 * `UNSUPPORTED` — «сервер прислал код, которого эта сборка не знает».
 * `UNEXPECTED_REALTIME_HOST` — ответ `201` указывает на чужой хост: это не
 * `Problem` и не «сеть», а отказ клиента подключаться туда, куда среда не
 * собиралась (AD-45). Оба значения отделены от `Problem.code` контракта, чтобы
 * их нельзя было перепутать с серверным документом.
 */
export type ClientProblemCode = 'UNSUPPORTED' | 'UNEXPECTED_REALTIME_HOST';

/**
 * Коды, которые клиент понимает: enum контракта плюс коды самого клиента.
 */
export type ProblemCodeValue = ProblemCode | ClientProblemCode;

/**
 * Все коды enum контракта 2.0.0.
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
  'LEASE_BUSY',
  'LEASE_NOT_HELD',
  'LEASE_EXPIRED',
  'LEASE_RELEASED',
  'LEASE_STALE_FENCE',
  'SAVED_REVISION_CONFLICT',
  'NOTE_BUSY',
  'NOTE_DELETED',
  'NOTE_GENERATION_STALE',
  'NOTE_NOT_READY',
  'ACCESS_REVOKED',
  'DOCUMENT_SCHEMA_INVALID',
  'MESSAGE_TOO_LARGE',
  'UPGRADE_REQUIRED',
  'UNSUPPORTED_PROTOCOL',
];

/**
 * Класс типизированного исхода по `Problem.code` (AD-38, FR11).
 *
 * Решения принимаются по коду, а не по `detail`; неизвестный код (включая
 * клиентский `UNSUPPORTED`) — отдельный класс `unsupported`, который ничего не
 * маппит в lease-ошибки и не ретраит.
 */
export type ProblemClass =
  | 'lease-busy'
  | 'lease-lost'
  | 'saved-revision-conflict'
  | 'delete-busy'
  | 'lifecycle'
  | 'auth'
  | 'upgrade'
  | 'protocol'
  | 'schema'
  | 'limit'
  | 'retryable'
  | 'idempotency'
  | 'conflict'
  | 'other'
  | 'unsupported';

/** Классифицирует код контракта 2.0.0 в типизированный исход. */
export function classifyProblemCode(code: ProblemCodeValue): ProblemClass {
  switch (code) {
    case 'LEASE_BUSY':
      return 'lease-busy';
    case 'LEASE_NOT_HELD':
    case 'LEASE_EXPIRED':
    case 'LEASE_RELEASED':
    case 'LEASE_STALE_FENCE':
      return 'lease-lost';
    case 'SAVED_REVISION_CONFLICT':
      return 'saved-revision-conflict';
    case 'NOTE_BUSY':
      return 'delete-busy';
    case 'NOTE_DELETED':
    case 'NOTE_GENERATION_STALE':
    case 'NOTE_NOT_READY':
      return 'lifecycle';
    case 'ACCESS_REVOKED':
    case 'SESSION_REVOKED':
    case 'UNAUTHORIZED':
      return 'auth';
    case 'UPGRADE_REQUIRED':
      return 'upgrade';
    case 'UNSUPPORTED_PROTOCOL':
    case 'SCHEMA_VERSION_UNSUPPORTED':
      return 'protocol';
    case 'DOCUMENT_SCHEMA_INVALID':
    case 'VALIDATION_FAILED':
      return 'schema';
    case 'MESSAGE_TOO_LARGE':
    case 'PAYLOAD_TOO_LARGE':
      return 'limit';
    case 'SERVICE_UNAVAILABLE':
    case 'RATE_LIMITED':
      return 'retryable';
    case 'IDEMPOTENCY_KEY_REUSED':
    case 'COMMAND_ID_REUSED':
      return 'idempotency';
    case 'CONFLICT':
    case 'METADATA_CONFLICT':
    case 'WORKSPACE_DELETION_IN_PROGRESS':
      return 'conflict';
    case 'UNSUPPORTED':
      return 'unsupported';
    default:
      return 'other';
  }
}

/** Класс `ApiError` с учётом сети/отмены (FR11). */
export type ApiFailureClass = ProblemClass | 'network' | 'aborted' | 'invalid-response';

export function classifyApiError(error: ApiError): ApiFailureClass {
  if (error.kind === 'network') return 'network';
  if (error.kind === 'aborted') return 'aborted';
  if (error.kind === 'invalid-response') return 'invalid-response';
  return classifyProblemCode(error.code ?? 'UNSUPPORTED');
}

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

  /**
   * `websocketUrl` указывает не на хост закреплённой среды (AD-45, AC3).
   *
   * Отдельный код, а не `INVALID_REQUEST`: «сервер ответил не по адресу» и
   * «сервер ответил мусором» — разные решения движка. В сообщении только хосты:
   * тикет сюда не попадает ни в каком виде (AD-39).
   */
  static unexpectedRealtimeHost(expectedHost: string, actualHost: string): ApiError {
    const detail = `realtime host ${actualHost} does not match ${expectedHost}`;
    return new ApiError('invalid-response', `Unexpected realtime host: ${detail}`, {
      code: 'UNEXPECTED_REALTIME_HOST',
      status: undefined,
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

/**
 * Что движку делать с отказом тикета (AC6).
 *
 * Набор закрыт тремя формами, и в нём нет «попробуем ещё раз, вдруг поможет»:
 *
 * - `{ retryable: true }` — `429`, `503`, сетевой отказ: новый тикет на новую
 *   попытку с backoff (AD-33);
 * - `{ readOnly: true }` — `409`-класс «схема/жизненный цикл не поддерживает
 *   realtime»: заметку показываем только для чтения, сокет не открываем;
 * - `{ terminal: true }` — всё остальное: `404` («заметки нет»), `401` после
 *   refresh, неизвестный `code` (`UNSUPPORTED`), отмена. Движок прекращает
 *   работу с заметкой и не выдумывает поведение.
 *
 * Тип — не объект с флагами `retryable`/`terminal`/`readOnly: boolean`
 * одновременно: комбинации «и terminal, и retryable» быть не может, и
 * компилятор это держит.
 */
export type RealtimeTicketAction =
  | { readonly retryable: true }
  | { readonly terminal: true }
  | { readonly readOnly: true };

const RETRY_TICKET: RealtimeTicketAction = { retryable: true };
const READ_ONLY_TICKET: RealtimeTicketAction = { readOnly: true };
const TERMINAL_TICKET: RealtimeTicketAction = { terminal: true };

/**
 * Классифицирует отказ тикета в одно действие движка (AC6).
 *
 * Решение принимается по `code`, а не по статусу: `409` с `CONFLICT` — это
 * read-only, а `409` с незнакомым кодом — `UNSUPPORTED` и терминальный отказ.
 * Статус без кода (`invalid-response`, `UNEXPECTED_REALTIME_HOST`) не
 * ретраится: повторять бессмысленный ответ значит повторять ту же ошибку.
 */
export function realtimeTicketAction(error: ApiError): RealtimeTicketAction {
  if (error.kind === 'aborted') return TERMINAL_TICKET;
  if (error.kind === 'network') return RETRY_TICKET;

  switch (error.code) {
    case 'RATE_LIMITED':
    case 'SERVICE_UNAVAILABLE':
      return RETRY_TICKET;
    // `409` по контракту — «жизненный цикл не разрешает realtime», а
    // `SCHEMA_VERSION_UNSUPPORTED` — «эту схему эта сборка не ведёт». В обоих
    // случаях заметка остаётся читаемой: сокет не открываем, данные не рвём.
    case 'CONFLICT':
    case 'SCHEMA_VERSION_UNSUPPORTED':
      return READ_ONLY_TICKET;
    default:
      return TERMINAL_TICKET;
  }
}

/**
 * HTTP-клиент контракта 1.1.0 (AC3–AC7).
 *
 * Клиент — транспорт, а не кэш (AD-51): он не хранит ответы, не дедуплицирует
 * запросы и не подписывает вызывающего на обновления. Его работа — один запрос
 * с правильными заголовками, разбор `application/problem+json`, аккуратный
 * повтор GET и один вход в single-flight refresh по `401`.
 *
 * Всё, что связано со временем и случайностью, инъектируется: тесты подставляют
 * `sleep` и `random`, поэтому «три попытки» и «задержка 2000 мс» проверяются
 * без единого реального таймера (AC5).
 *
 * Токен живёт только в заголовке `Authorization` и никогда — в query string
 * (AC6, AD-36): путь собирается из `noteId`, а не из параметров, и клиент не
 * дописывает к нему ничего.
 */

import {
  API_ORIGIN,
  HTTP_BASE_DELAY_MS,
  HTTP_MAX_ATTEMPTS,
} from '../config';
import { authPaths, noteContentPath } from './endpoints';
import {
  ApiError,
  parseProblemResponse,
  readEtag,
} from './errors';
import { nextDelayMs, shouldRetry } from './retry';
import {
  delay,
  TransportError,
  type HttpHeaders,
  type HttpMethod,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from './transport';
import type {
  AuthTokenPair,
  AuthUser,
  NoteContentBody,
  NoteContentResponse,
  PasswordAuthInput,
  RefreshTokenInput,
} from './types';

/** Пауза между попытками; заменяется в тестах на записывающую (AC5). */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface ApiClientOptions {
  /** Транспорт запросов; в тестах — `FakeTransport` (AC10). */
  readonly transport: HttpTransport;
  /** База API; по умолчанию закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
  /** Источник access-токена; вызывается перед каждой попыткой. */
  readonly getAccessToken?: () => string | null;
  /**
   * Один вход в single-flight refresh на запрос (AC6, AD-36).
   *
   * Клиент не знает, как обновляется токен: он ждёт завершения колбэка и
   * повторяет запрос один раз с токеном, который теперь отдаёт
   * `getAccessToken`. Если колбэк не передан, `401` терминален.
   */
  readonly onUnauthorized?: () => Promise<void> | void;
  /** Генератор случайности для full jitter; по умолчанию `Math.random`. */
  readonly random?: () => number;
  readonly sleep?: Sleep;
  /** Максимум попыток, включая первую; по умолчанию из конфига. */
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
}

export interface GetNoteContentInput {
  readonly noteId: string;
  /** Валидатор для `If-None-Match`; обычно `etag` из `yjs_snapshot` (AD-54). */
  readonly etag?: string | null;
  readonly signal?: AbortSignal;
}

export interface ApiClient {
  getNoteContent(input: GetNoteContentInput): Promise<NoteContentResponse>;
  /**
   * `POST /auth/register` — создаёт аккаунт и возвращает пару токенов (E2-S2).
   *
   * Авторизация не отправляется, а `401` не запускает refresh: у запроса ещё
   * нет сессии, и `401` здесь — «неверные данные», а не «истёк токен».
   */
  register(input: PasswordAuthInput): Promise<AuthTokenPair>;
  /** `POST /auth/login` — то же, что `register`, но для существующего аккаунта. */
  login(input: PasswordAuthInput): Promise<AuthTokenPair>;
  /**
   * `POST /auth/refresh` — ротация пары (AD-12, AD-36).
   *
   * Токен берётся из тела, а не из `Authorization`: refresh-токен не является
   * доступом к ресурсам, и отправлять его заголовком значило бы смешать две
   * разные учётные данные. `requestId` приходит от вызывающего: движок сессии
   * обязан переиспользовать его внутри 30-секундного окна.
   */
  refresh(input: RefreshTokenInput): Promise<AuthTokenPair>;
  /**
   * `POST /auth/logout` — отзывает семейство текущей сессии.
   *
   * `401` здесь не повод обновлять токен: сессия уже недействительна, и
   * движок сессии всё равно очистит данные. Поэтому refresh не запускается, а
   * ошибка отдаётся вызывающему как есть — он решает, best-effort это или нет.
   */
  logout(): Promise<void>;
  /** `GET /me` — принципал сессии для `userId` и подписи (AD-36). */
  getCurrentUser(): Promise<AuthUser>;
}

interface SendOptions {
  readonly headers?: HttpHeaders;
  readonly signal?: AbortSignal;
  /** Тело запроса как JSON-строка; вместе с ним ставится `Content-Type`. */
  readonly body?: string;
  /** Отправлять ли `Authorization` (по умолчанию — да). */
  readonly authenticated?: boolean;
  /** Запускать ли single-flight refresh на `401` (по умолчанию — да). */
  readonly reauthorize?: boolean;
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;

  if (error instanceof TransportError) {
    if (error.kind === 'aborted') return ApiError.aborted(error);
    return ApiError.network(error);
  }

  return ApiError.network(error);
}

function isNoteContentBody(value: unknown): value is NoteContentBody {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const body = value as Readonly<Record<string, unknown>>;

  return (
    typeof body['noteId'] === 'string' &&
    typeof body['noteGeneration'] === 'number' &&
    typeof body['schemaVersion'] === 'number' &&
    typeof body['stateVector'] === 'string' &&
    typeof body['update'] === 'string'
  );
}

/**
 * Разбирает тело ответа как JSON-объект; не-JSON — ошибка контракта, а не
 * «пустой ответ»: вызывающему нечего применить, и молчаливая подмена скрыла бы
 * расхождение с контрактом (AD-38).
 */
function parseJsonBody(transport: HttpResponse, what: string): unknown {
  try {
    return JSON.parse(transport.text);
  } catch {
    throw ApiError.invalidResponse(transport.status, `${what} body is not JSON`);
  }
}

function parseNoteContentBody(transport: HttpResponse): NoteContentBody {
  const parsed = parseJsonBody(transport, 'note content');

  if (!isNoteContentBody(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'note content body does not match NoteContent',
    );
  }

  return parsed;
}

function isTokenPair(value: unknown): value is AuthTokenPair {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const pair = value as Readonly<Record<string, unknown>>;

  return (
    typeof pair['accessToken'] === 'string' &&
    typeof pair['accessTokenExpiresAt'] === 'string' &&
    typeof pair['refreshToken'] === 'string' &&
    typeof pair['refreshTokenExpiresAt'] === 'string' &&
    pair['tokenType'] === 'Bearer'
  );
}

function parseTokenPair(transport: HttpResponse): AuthTokenPair {
  const parsed = parseJsonBody(transport, 'token pair');

  if (!isTokenPair(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'token pair body does not match TokenPair',
    );
  }

  return parsed;
}

function isAuthUser(value: unknown): value is AuthUser {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const user = value as Readonly<Record<string, unknown>>;

  return (
    typeof user['id'] === 'string' &&
    typeof user['email'] === 'string' &&
    typeof user['emailVerified'] === 'boolean' &&
    typeof user['createdAt'] === 'string'
  );
}

function parseAuthUser(transport: HttpResponse): AuthUser {
  const parsed = parseJsonBody(transport, 'user');

  if (!isAuthUser(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'user body does not match User',
    );
  }

  return parsed;
}

/**
 * Создаёт клиент: транспорт и методы контракта, без кэша (AD-51).
 *
 * Клиент не решает, когда обновлять сессию: `onUnauthorized` принадлежит
 * движку сессии (E2-S2), а клиент лишь ждёт его и один раз повторяет запрос.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const { transport, onUnauthorized } = options;
  const apiOrigin = options.apiOrigin ?? API_ORIGIN;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? delay;
  const maxAttempts = options.maxAttempts ?? HTTP_MAX_ATTEMPTS;
  const baseDelayMs = options.baseDelayMs ?? HTTP_BASE_DELAY_MS;
  const getAccessToken = options.getAccessToken ?? (() => null);

  function buildHeaders(
    headers: HttpHeaders | undefined,
    authenticated: boolean,
    hasBody: boolean,
  ): HttpHeaders {
    const merged: Record<string, string> = {
      Accept: 'application/json',
      ...headers,
    };

    if (hasBody) {
      merged['Content-Type'] = 'application/json';
    }

    const token = getAccessToken();
    if (authenticated && token !== null && token.length > 0) {
      merged['Authorization'] = `Bearer ${token}`;
    }

    return merged;
  }

  async function pause(
    attempt: number,
    signal: AbortSignal | undefined,
    retryAfterMs?: number,
  ): Promise<void> {
    try {
      await sleep(
        nextDelayMs({ attempt, baseDelayMs, random, retryAfterMs }),
        signal,
      );
    } catch (error) {
      // Отмена во время паузы — тоже отмена серии повторов (AC5), а не
      // «неизвестная ошибка таймера».
      throw toApiError(error);
    }
  }

  /**
   * Выполняет запрос: повторяет только GET по сети/`429`/`503`, не более
   * `maxAttempts` попыток, и один раз переигрывает запрос после `401`.
   */
  async function send(
    method: HttpMethod,
    path: string,
    sendOptions: SendOptions = {},
  ): Promise<HttpResponse> {
    let attempt = 1;
    let reauthorized = false;

    for (;;) {
      const request: HttpRequest = {
        method,
        url: `${apiOrigin}${path}`,
        headers: buildHeaders(
          sendOptions.headers,
          sendOptions.authenticated ?? true,
          sendOptions.body !== undefined,
        ),
        body: sendOptions.body,
        signal: sendOptions.signal,
      };

      let response: HttpResponse;
      try {
        response = await transport.request(request);
      } catch (error) {
        const failure = toApiError(error);
        if (!shouldRetry(method, failure) || attempt >= maxAttempts) {
          throw failure;
        }
        await pause(attempt, sendOptions.signal);
        attempt += 1;
        continue;
      }

      if (response.status === 401) {
        const problem = parseProblemResponse(response);
        // Повторный `401` — терминальный отказ сессии, а не повод для третьей
        // попытки: второй раз обновлять токен бессмысленно, сервер уже
        // отказал (AC6). У запросов без сессии (`login`, `register`,
        // `refresh`) refresh не запускается вовсе: `401` там — отказ в
        // учётных данных, а не истёкший access-токен (AC7).
        if (
          sendOptions.reauthorize === false ||
          reauthorized ||
          onUnauthorized === undefined
        ) {
          throw problem;
        }

        reauthorized = true;
        await onUnauthorized();
        continue;
      }

      if (response.status === 304 || (response.status >= 200 && response.status < 300)) {
        return response;
      }

      const problem = parseProblemResponse(response);
      if (!shouldRetry(method, problem) || attempt >= maxAttempts) {
        throw problem;
      }

      await pause(attempt, sendOptions.signal, problem.retryAfterMs);
      attempt += 1;
    }
  }

  return {
    async getNoteContent(input: GetNoteContentInput): Promise<NoteContentResponse> {
      const headers: Record<string, string> = {};
      if (input.etag !== undefined && input.etag !== null && input.etag.length > 0) {
        headers['If-None-Match'] = input.etag;
      }

      const response = await send('GET', noteContentPath(input.noteId), {
        headers,
        signal: input.signal,
      });

      const etag = readEtag(response.headers);

      if (response.status === 304) {
        if (etag === undefined) {
          throw ApiError.invalidResponse(304, '304 response without ETag');
        }
        return { kind: 'notModified', etag };
      }

      // `200` без валидатора — не «пустой etag»: вызывающему нечем условно
      // перезапросить контент, поэтому это ошибка контракта (AC7).
      if (etag === undefined) {
        throw ApiError.invalidResponse(response.status, '200 response without ETag');
      }

      return { kind: 'content', etag, body: parseNoteContentBody(response) };
    },

    async register(input: PasswordAuthInput): Promise<AuthTokenPair> {
      const response = await send('POST', authPaths.register, {
        body: JSON.stringify({ email: input.email, password: input.password }),
        authenticated: false,
        reauthorize: false,
      });

      return parseTokenPair(response);
    },

    async login(input: PasswordAuthInput): Promise<AuthTokenPair> {
      const response = await send('POST', authPaths.login, {
        body: JSON.stringify({ email: input.email, password: input.password }),
        authenticated: false,
        reauthorize: false,
      });

      return parseTokenPair(response);
    },

    async refresh(input: RefreshTokenInput): Promise<AuthTokenPair> {
      const response = await send('POST', authPaths.refresh, {
        body: JSON.stringify({
          refreshToken: input.refreshToken,
          requestId: input.requestId,
        }),
        authenticated: false,
        // Отказ на refresh (`401`/`409`) терминален: повторять его внутри
        // клиента значило бы самому организовать replay и отозвать семейство
        // токенов (AD-36, AC3).
        reauthorize: false,
      });

      return parseTokenPair(response);
    },

    async logout(): Promise<void> {
      await send('POST', authPaths.logout, { reauthorize: false });
    },

    async getCurrentUser(): Promise<AuthUser> {
      const response = await send('GET', authPaths.me);

      return parseAuthUser(response);
    },
  };
}

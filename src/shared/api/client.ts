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
import { noteContentPath } from './endpoints';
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
import type { NoteContentBody, NoteContentResponse } from './types';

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
}

interface SendOptions {
  readonly headers?: HttpHeaders;
  readonly signal?: AbortSignal;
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

function parseNoteContentBody(transport: HttpResponse): NoteContentBody {
  let parsed: unknown;
  try {
    parsed = JSON.parse(transport.text);
  } catch {
    throw ApiError.invalidResponse(
      transport.status,
      'note content body is not JSON',
    );
  }

  if (!isNoteContentBody(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'note content body does not match NoteContent',
    );
  }

  return parsed;
}

/**
 * Создаёт клиент. Возвращается только то, что нужно потребителям: bootstrap
 * контента. Расширение набора методов — задача следующей стори и её AC.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const { transport, onUnauthorized } = options;
  const apiOrigin = options.apiOrigin ?? API_ORIGIN;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? delay;
  const maxAttempts = options.maxAttempts ?? HTTP_MAX_ATTEMPTS;
  const baseDelayMs = options.baseDelayMs ?? HTTP_BASE_DELAY_MS;
  const getAccessToken = options.getAccessToken ?? (() => null);

  function buildHeaders(headers: HttpHeaders | undefined): HttpHeaders {
    const merged: Record<string, string> = {
      Accept: 'application/json',
      ...headers,
    };

    const token = getAccessToken();
    if (token !== null && token.length > 0) {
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
        headers: buildHeaders(sendOptions.headers),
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
        // отказал (AC6).
        if (reauthorized || onUnauthorized === undefined) throw problem;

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
  };
}

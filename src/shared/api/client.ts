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
  REALTIME_CLOCK_SKEW_MS,
  REALTIME_ORIGIN,
  REALTIME_SUBPROTOCOL,
  REALTIME_TICKET_MAX_AGE_MS,
  REALTIME_TICKET_PATTERN,
} from '../config';
import {
  authPaths,
  noteContentPath,
  pageQuery,
  projectionPaths,
  realtimeTicketPath,
} from './endpoints';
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
  CreateRealtimeTicketInput,
  CreateRealtimeTicketResult,
  ListNotesMetadataInput,
  ListWorkspacesInput,
  NoteContentBody,
  NoteContentResponse,
  NoteMetadata,
  NoteMetadataPage,
  PasswordAuthInput,
  RealtimeTicketBody,
  RefreshTokenInput,
  ValidatedRealtimeTicket,
  Workspace,
  WorkspacePage,
} from './types';

/**
 * Размер страницы проекции по умолчанию (E2-S3, AC1, AC2).
 *
 * Сто, а не пятьдесят: выгрузка идёт полным проходом, и каждая лишняя страница
 * — это лишняя транзакция и лишний round-trip. Значение совпадает с тем, что
 * проверяет AC («страницы по `limit = 100`»), и живёт здесь, потому что это
 * параметр запроса к API, а не лимит хранилища.
 */
export const PROJECTION_PAGE_SIZE = 100;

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
  /**
   * Часы для проверки `expiresAt` тикета (AC2).
   *
   * Инъекция, а не `Date.now()` по месту: «тикет живёт не дольше 60 с плюс 5 с
   * допуска» проверяется тестом на фиксированном `now`, без ожидания реального
   * времени и без зависимости от часов машины.
   */
  readonly now?: () => number;
  /**
   * Текущее поколение сессии (`SessionSnapshot.epoch`, AD-36).
   *
   * Необязателен: без сессии движку нечего защищать. Когда он передан, ответ
   * тикета, пришедший после смены поколения, отбрасывается (`applied: false`) и
   * не «доживает» до новой сессии (AC8).
   */
  readonly getEpoch?: () => number;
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
  /**
   * `GET /workspaces` — страница доступных workspace'ов (E2-S3, AC1).
   *
   * Клиент не выбирает «личный» workspace: он отдаёт страницу как есть, а
   * правило выбора (`PERSONAL` + `READY`, ровно один) живёт в слое проекции.
   */
  listWorkspaces(input?: ListWorkspacesInput): Promise<WorkspacePage>;
  /**
   * `GET /workspaces/{id}/notes` — страница метаданных заметок (E2-S3, AC2).
   *
   * Только метаданные: ни контента, ни заголовка в ответе нет (AD-47).
   */
  listNotes(input: ListNotesMetadataInput): Promise<NoteMetadataPage>;
  /**
   * `POST /notes/{noteId}/realtime-ticket` — одноразовый тикет realtime (E3-S2).
   *
   * Ровно один POST: тело и query-параметры не отправляются, `Authorization`
   * берётся из сессии в момент запроса, автоповтора нет (`shouldRetry('POST')`
   * ложно при любом отказе). `401` обрабатывается как у остальных
   * авторизованных запросов — один refresh через `onUnauthorized` и один повтор.
   *
   * Тикет нигде не сохраняется: ни в модуле, ни в замыкании, ни в БД. Каждый
   * вызов — новый запрос и новое значение (AD-33, AC4).
   */
  createRealtimeTicket(
    input: CreateRealtimeTicketInput,
  ): Promise<CreateRealtimeTicketResult>;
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Разбирает постраничный ответ `{ items, nextCursor }` (AC1, AC2).
 *
 * Проверяется только форма, а не значения enum: `Workspace.kind/lifecycle` и
 * `Note.type/lifecycle` намеренно не сверяются с известными значениями. Иначе
 * незнакомое значение enum отвергло бы всю страницу, хотя AD-38 требует
 * сохранить его как есть и показать как `UNSUPPORTED` при чтении.
 */
function parsePage<T>(
  transport: HttpResponse,
  what: string,
  isItem: (value: unknown) => value is T,
): { readonly items: readonly T[]; readonly nextCursor: string | null } {
  const parsed = parseJsonBody(transport, what);

  if (!isRecord(parsed)) {
    throw ApiError.invalidResponse(transport.status, `${what} body is not an object`);
  }

  const rawItems = parsed['items'];
  if (!Array.isArray(rawItems) || !rawItems.every(isItem)) {
    throw ApiError.invalidResponse(transport.status, `${what} items do not match the contract`);
  }

  const rawCursor = parsed['nextCursor'];
  if (rawCursor !== null && typeof rawCursor !== 'string') {
    throw ApiError.invalidResponse(transport.status, `${what} nextCursor is not a string`);
  }

  return { items: rawItems, nextCursor: rawCursor };
}

function isWorkspace(value: unknown): value is Workspace {
  if (!isRecord(value)) return false;

  return (
    typeof value['id'] === 'string' &&
    typeof value['kind'] === 'string' &&
    typeof value['lifecycle'] === 'string' &&
    typeof value['name'] === 'string' &&
    typeof value['role'] === 'string' &&
    typeof value['ownerId'] === 'string' &&
    typeof value['version'] === 'number' &&
    typeof value['createdAt'] === 'string' &&
    typeof value['updatedAt'] === 'string'
  );
}

function isNoteMetadata(value: unknown): value is NoteMetadata {
  if (!isRecord(value)) return false;

  return (
    typeof value['id'] === 'string' &&
    typeof value['workspaceId'] === 'string' &&
    typeof value['type'] === 'string' &&
    typeof value['lifecycle'] === 'string' &&
    typeof value['noteGeneration'] === 'number' &&
    typeof value['contentSchemaVersion'] === 'number' &&
    typeof value['version'] === 'number' &&
    typeof value['createdBy'] === 'string' &&
    typeof value['createdAt'] === 'string' &&
    typeof value['updatedAt'] === 'string'
  );
}

/** Схема `websocketUrl` из контракта: `format: uri`, `pattern: ^wss://`. */
const WSS_SCHEME = 'wss://';

/**
 * Статус единственного успешного ответа тикета (AC2).
 *
 * Нужен для ошибок `invalid-response` в `buildRealtimeSocketUrl`: эта функция
 * строит URL только из ответа `201`, поэтому и статус в отказе — `201`.
 */
const REALTIME_TICKET_STATUS = 201;

/**
 * RFC 3339 с обязательным смещением (`Z` или `+HH:MM`) и необязательными
 * долями секунды.
 *
 * Разбор свой, а не `Date.parse`: `Date.parse` прощает то, что контракт не
 * разрешает (`2026-11-12` без времени, лишние пробелы), и в Hermes набор
 * прощаемых форм не тот же, что в Node. Здесь важна строгость: `expiresAt` —
 * граница жизни секрета.
 */
const RFC3339 =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;

/**
 * `expiresAt` в миллисекунды эпохи; `null`, если значение не RFC 3339.
 *
 * Компоненты проверяются обратным ходом через `Date.UTC`: `2026-02-30` и
 * `25:00:00` не «нормализуются» в соседнюю дату, а отвергаются.
 */
function parseRfc3339Ms(value: string): number | null {
  const match = RFC3339.exec(value);
  if (match === null) return null;

  const year = Number(match[1] ?? '');
  const month = Number(match[2] ?? '');
  const day = Number(match[3] ?? '');
  const hour = Number(match[4] ?? '');
  const minute = Number(match[5] ?? '');
  const second = Number(match[6] ?? '');

  if (![year, month, day, hour, minute, second].every(Number.isInteger)) {
    return null;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const fraction = match[7];
  const millis =
    fraction === undefined ? 0 : Math.round(Number(`0.${fraction}`) * 1000);

  const offsetHours = Number(match[9] ?? '0');
  const offsetMinutes = Number(match[10] ?? '0');
  if (offsetHours > 23 || offsetMinutes > 59) return null;

  // Сначала проверяем сами компоненты (как если бы смещение было нулевым), и
  // только потом сдвигаем: иначе сравнение с округлившейся датой отвергло бы
  // любой законный `+03:00`.
  const literalMs = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  const normalized = new Date(literalMs);

  if (
    normalized.getUTCFullYear() !== year ||
    normalized.getUTCMonth() !== month - 1 ||
    normalized.getUTCDate() !== day ||
    normalized.getUTCHours() !== hour ||
    normalized.getUTCMinutes() !== minute ||
    normalized.getUTCSeconds() !== second
  ) {
    return null;
  }

  const offsetMs =
    (match[8] === '-' ? -1 : 1) * (offsetHours * 3600 + offsetMinutes * 60) * 1000;

  return literalMs - offsetMs;
}

/**
 * Разбирает и валидирует `201` ответ `createRealtimeTicket` (AC2).
 *
 * Любое нарушение — `ApiError` с `kind: 'invalid-response'` и
 * `code: 'INVALID_REQUEST'`: тикет не «подправляется», не обрезается и не
 * возвращается с `null`-полем. В сообщениях нет значения тикета — только имя
 * поля и причина (AD-39).
 */
function parseRealtimeTicket(
  transport: HttpResponse,
  nowMs: number,
): ValidatedRealtimeTicket {
  const parsed = parseJsonBody(transport, 'realtime ticket');

  if (!isRecord(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'realtime ticket body is not an object',
    );
  }

  const rawTicket = parsed['ticket'];
  if (typeof rawTicket !== 'string' || !REALTIME_TICKET_PATTERN.test(rawTicket)) {
    throw ApiError.invalidResponse(
      transport.status,
      'realtime ticket.ticket does not match REALTIME_TICKET_PATTERN',
    );
  }

  const rawProtocol = parsed['protocol'];
  if (rawProtocol === undefined || rawProtocol !== REALTIME_SUBPROTOCOL) {
    throw ApiError.invalidResponse(
      transport.status,
      `realtime ticket.protocol is not ${REALTIME_SUBPROTOCOL}`,
    );
  }
  const protocol = REALTIME_SUBPROTOCOL;

  const rawGeneration = parsed['noteGeneration'];
  if (
    typeof rawGeneration !== 'number' ||
    !Number.isInteger(rawGeneration) ||
    rawGeneration < 1
  ) {
    throw ApiError.invalidResponse(
      transport.status,
      'realtime ticket.noteGeneration is not an integer >= 1',
    );
  }

  const rawExpiresAt = parsed['expiresAt'];
  if (typeof rawExpiresAt !== 'string') {
    throw ApiError.invalidResponse(
      transport.status,
      'realtime ticket.expiresAt is not a string',
    );
  }

  const expiresAtMs = parseRfc3339Ms(rawExpiresAt);
  if (expiresAtMs === null) {
    throw ApiError.invalidResponse(
      transport.status,
      'realtime ticket.expiresAt is not RFC 3339',
    );
  }

  // «Не позже now + 60 с» с допуском на расхождение часов (AC2, PRD §5).
  if (expiresAtMs > nowMs + REALTIME_TICKET_MAX_AGE_MS + REALTIME_CLOCK_SKEW_MS) {
    throw ApiError.invalidResponse(
      transport.status,
      'realtime ticket.expiresAt exceeds the maximum ticket age',
    );
  }

  const rawWebsocketUrl = parsed['websocketUrl'];
  if (
    typeof rawWebsocketUrl !== 'string' ||
    !rawWebsocketUrl.startsWith(WSS_SCHEME)
  ) {
    throw ApiError.invalidResponse(
      transport.status,
      `realtime ticket.websocketUrl does not start with ${WSS_SCHEME}`,
    );
  }

  return {
    ticket: rawTicket,
    websocketUrl: rawWebsocketUrl,
    protocol,
    noteGeneration: rawGeneration,
    expiresAt: rawExpiresAt,
    expiresAtMs,
  };
}

/**
 * Хост из абсолютного `wss://` URL: authority до первого `/`, `?` или `#`.
 *
 * Разбор свой, а не `new URL`: `URL`/`URLSearchParams` в Hermes зависят от
 * полифила, а здесь нужно ровно одно поле — authority. Регистр приводится к
 * нижнему: хосты регистронезависимы (RFC 3986 §3.2.2), и `WSS://EXAMPLE.COM`
 * не должен выглядеть чужим.
 */
function readRealtimeHost(url: string, what: string): string {
  if (!url.startsWith(WSS_SCHEME)) {
    throw ApiError.invalidResponse(
      REALTIME_TICKET_STATUS,
      `${what} must be an absolute ${WSS_SCHEME} URL`,
    );
  }

  const authority = url.slice(WSS_SCHEME.length).split(/[/?#]/, 1)[0] ?? '';
  if (authority.length === 0) {
    throw ApiError.invalidResponse(
      REALTIME_TICKET_STATUS,
      `${what} has no host`,
    );
  }

  return authority.toLowerCase();
}

/**
 * URL сокета: `websocketUrl` из ответа плюс ровно один query-параметр `ticket`
 * (AC3, AD-45).
 *
 * Источник — только ответ. `REALTIME_ORIGIN` здесь не собирает URL: он задаёт
 * ожидаемый хост, и несовпадение — отказ `UNEXPECTED_REALTIME_HOST`, а не повод
 * «на всякий случай подключиться к своему». Ни `access`, ни `userId`, ни
 * `epoch` в URL не добавляются: сокет авторизуется тикетом, а не сессией.
 *
 * Ожидаемый хост не параметризован намеренно: переопределяемый «ожидаемый хост»
 * был бы ровно тем обходом AD-45, который запрещён («подключимся туда, куда
 * сказали»), поэтому сравнение всегда идёт с закреплённой на сборке средой.
 */
export function buildRealtimeSocketUrl(
  ticket: Pick<RealtimeTicketBody, 'ticket' | 'websocketUrl'>,
): string {
  const expectedHost = readRealtimeHost(REALTIME_ORIGIN, 'REALTIME_ORIGIN');
  const actualHost = readRealtimeHost(ticket.websocketUrl, 'websocketUrl');

  if (actualHost !== expectedHost) {
    throw ApiError.unexpectedRealtimeHost(expectedHost, actualHost);
  }

  // Query у `websocketUrl` — нарушение контракта, а не «приклеим через `&`»:
  // тогда в URL оказался бы чужой параметр, и проверка «ровно один ticket»
  // перестала бы что-либо доказывать.
  if (ticket.websocketUrl.includes('?') || ticket.websocketUrl.includes('#')) {
    throw ApiError.invalidResponse(
      REALTIME_TICKET_STATUS,
      'websocketUrl already carries a query or a fragment',
    );
  }

  if (!REALTIME_TICKET_PATTERN.test(ticket.ticket)) {
    throw ApiError.invalidResponse(
      REALTIME_TICKET_STATUS,
      'ticket does not match REALTIME_TICKET_PATTERN',
    );
  }

  return `${ticket.websocketUrl}?ticket=${encodeURIComponent(ticket.ticket)}`;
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
  const now = options.now ?? Date.now;
  const getEpoch = options.getEpoch;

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

    async listWorkspaces(input: ListWorkspacesInput = {}): Promise<WorkspacePage> {
      // `limit` по умолчанию — размер страницы проекции: выгрузка полного
      // списка workspace'ов идёт тем же проходом, что и заметки (AC1).
      const query = pageQuery({
        cursor: input.cursor ?? null,
        limit: input.limit ?? PROJECTION_PAGE_SIZE,
      });
      const response = await send('GET', `${projectionPaths.workspaces}${query}`, {
        signal: input.signal,
      });

      return parsePage(response, 'workspace page', isWorkspace);
    },

    async listNotes(input: ListNotesMetadataInput): Promise<NoteMetadataPage> {
      const query = pageQuery({
        cursor: input.cursor ?? null,
        limit: input.limit ?? PROJECTION_PAGE_SIZE,
      });
      const response = await send(
        'GET',
        `${projectionPaths.notes(input.workspaceId)}${query}`,
        { signal: input.signal },
      );

      return parsePage(response, 'note metadata page', isNoteMetadata);
    },

    async createRealtimeTicket(
      input: CreateRealtimeTicketInput,
    ): Promise<CreateRealtimeTicketResult> {
      // Поколение фиксируется до запроса: если пользователь выйдет (или войдёт
      // другим аккаунтом), пока ответ едет, тикет уже не «текущий» (AC8).
      const epoch = getEpoch?.();

      // Ровно один POST: тело не передаётся, query-параметров нет, автоповтора
      // не будет — `shouldRetry('POST', ...)` ложно при любом отказе (AC1).
      const response = await send('POST', realtimeTicketPath(input.noteId), {
        signal: input.signal,
      });

      // Поколение сверяется до разбора: ответ мёртвой сессии не разбираем и не
      // отдаём движку ни тикетом, ни ошибкой — только `{ applied: false }` (AC8).
      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      const ticket = parseRealtimeTicket(response, now());

      return {
        applied: true,
        ticket,
        socketUrl: buildRealtimeSocketUrl(ticket),
      };
    },
  };
}

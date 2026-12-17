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
  API_V2_ORIGIN,
  HTTP_BASE_DELAY_MS,
  HTTP_MAX_ATTEMPTS,
  REALTIME_CLOCK_SKEW_MS,
  REALTIME_ORIGIN,
  REALTIME_SUBPROTOCOL,
  REALTIME_TICKET_MAX_AGE_MS,
  REALTIME_TICKET_PATTERN,
} from '../config';
import type { components } from './contract';
import {
  authPaths,
  firstSavedVersionPath,
  leasePaths,
  noteContentPath,
  occurrencePaths,
  pageQuery,
  projectionPaths,
  realtimeTicketPath,
  syncPaths,
  invitationPaths,
  versionQuery,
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
  AcceptInvitationInput,
  AcceptInvitationResult,
  AuthTokenPair,
  AuthUser,
  CreateInvitationInput,
  CreateInvitationResult,
  CreateRealtimeTicketInput,
  CreateRealtimeTicketResult,
  CreateWorkspaceInput,
  CreateWorkspaceResult,
  EditContext,
  FirstSavedVersionRequest,
  FirstSavedVersionResult,
  GetWorkspaceInput,
  Invitation,
  InvitationPage,
  LeaseGrantResult,
  LeaseObservation,
  ListAllWorkspacesInput,
  ListNotesMetadataInput,
  ListWorkspaceInvitationsInput,
  ListWorkspaceMembersInput,
  ListWorkspacesInput,
  MetadataConflict,
  NoteContentBody,
  NoteContentResponse,
  NoteMetadata,
  NoteMetadataPage,
  SaveFirstNoteVersionInput,
  Occurrence,
  OccurrenceListPage,
  PasswordAuthInput,
  PullSyncChangesInput,
  RealtimeTicketBody,
  RefreshTokenInput,
  RemoveWorkspaceMemberInput,
  RemoveWorkspaceMemberResult,
  RevokeWorkspaceInvitationInput,
  RevokeWorkspaceInvitationResult,
  SyncChange,
  SyncCommandResult,
  SyncPullPage,
  SyncPushResult,
  ValidatedRealtimeTicket,
  Workspace,
  WorkspaceDeleteInput,
  WorkspaceListResult,
  WorkspaceMember,
  WorkspaceMembersPage,
  WorkspaceInvitationsResult,
  WorkspaceMembersResult,
  WorkspacePage,
  WorkspaceRestoreInput,
  WorkspaceResult,
  WorkspaceUpdateInput,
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

/**
 * Проход по списку workspace'ов упёрся в объявленный предел страниц (E8-S1, AC1).
 *
 * Типизированный отказ, а не `throw new Error` с текстом: экран различает
 * «сервер вернул тот же курсор» и «сеть упала», и во втором случае предлагает
 * повтор, а в первом — нет, потому что повтор упрётся в ту же границу. Числа в
 * сообщении — только счётчики, ни тел, ни идентификаторов (AD-39).
 *
 * Сам предел приходит из `ListAllWorkspacesInput.maxPages` (в приложении —
 * `PROJECTION_MAX_PAGES`): своего литерала клиент не заводит (NFR5).
 */
export class WorkspacePageLimitError extends Error {
  /** Сколько страниц успели прочитать, включая последнюю. */
  readonly pages: number;
  /** Объявленный предел прохода. */
  readonly maxPages: number;
  /** Код отказа для состояния экрана. */
  readonly code = 'WORKSPACE_LIST_PAGE_LIMIT' as const;

  constructor(pages: number, maxPages: number) {
    super(`Workspace list exceeds ${maxPages} pages`);
    this.name = 'WorkspacePageLimitError';
    this.pages = pages;
    this.maxPages = maxPages;
  }
}

/**
 * Размер страницы change feed по умолчанию (E6-S4, AC1).
 *
 * Двести, а не сто: контракт объявляет `limit` в диапазоне 1…500 и значение по
 * умолчанию 200 (`openapi.yaml:793–795`), и эпик повторяет именно это число
 * («страница pull 200»). Второй литерал запрещён: и клиент, и движок обязаны
 * брать эту константу, иначе «200» станет двумя разными размерами страницы.
 */
export const SYNC_PULL_PAGE_LIMIT = 200;

/**
 * Максимальная длина курсора по контракту (E6-S4, AC1).
 *
 * `maxLength: 2048` у query-параметра `cursor`. Курсор длиннее — не «большой
 * курсор», а нарушение контракта: сервер объявил границу, и клиент не имеет
 * права отправлять значение, которое она запрещает.
 */
const SYNC_CURSOR_MAX_LENGTH = 2048;

/**
 * `Content-Type` тела по умолчанию (E8-S2, AC1).
 *
 * Один литерал на весь клиент: до этой стори он был зашит в `buildHeaders` и
 * перетирал любой явно заданный тип, поэтому `application/merge-patch+json`
 * передать было нечем.
 */
const JSON_CONTENT_TYPE = 'application/json';

/**
 * `Content-Type` переименования workspace (E8-S2, AC1).
 *
 * Не «ещё один JSON»: `PATCH /workspaces/{id}` объявлен в контракте как
 * `application/merge-patch+json`, и подмена типа сделала бы запрос другим.
 */
const MERGE_PATCH_CONTENT_TYPE = 'application/merge-patch+json';

/**
 * Методы, которые объявляет контракт, но не тип транспорта (E8-S2).
 *
 * `HttpRequest.method` (`transport.ts`) объявлен как `'GET' | 'POST'`, а сама
 * стори этот файл менять запрещает. `fetch` принимает метод строкой и передаёт
 * его как есть, поэтому `PATCH`/`DELETE` уходят дословно; приведение типа стоит
 * ровно в одном месте — при сборке запроса в `send`.
 */
type MutationMethod = 'PATCH' | 'DELETE';

/** Метод запроса, который умеет собирать клиент. */
type RequestMethod = HttpMethod | MutationMethod;

/** Ищет значение заголовка без учёта регистра (транспорт нормализует ответ). */
function headerValue(headers: HttpHeaders, name: string): string | undefined {
  const target = name.toLowerCase();

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }

  return undefined;
}

/** Пауза между попытками; заменяется в тестах на записывающую (AC5). */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface ApiClientOptions {
  /** Транспорт запросов; в тестах — `FakeTransport` (AC10). */
  readonly transport: HttpTransport;
  /** База retained `/v1` API; по умолчанию закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
  /**
   * База note-scoped `/v2` API; по умолчанию закреплённая на сборке
   * (`apiV2Origin` контракта 2.0.0, AD-59). Note-scoped операции не идут на
   * `/v1`, даже если `apiOrigin` указывает туда.
   */
  readonly apiV2Origin?: string;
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

/**
 * Вход acquire edit lease (E11-S2; AD-56).
 *
 * `editSessionId` — ULID попытки входа, создаётся клиентом; `requestId` —
 * идентичность конкретного запроса для идемпотентного повтора. Сервер выбирает
 * ровно одного победителя; проигравший получает `409 LEASE_BUSY`.
 */
export interface AcquireEditLeaseInput {
  readonly noteId: string;
  readonly editSessionId: string;
  readonly requestId?: string;
  readonly signal?: AbortSignal;
}

/** Вход release edit lease: право освобождает только его держатель/fence. */
export interface ReleaseEditLeaseInput {
  readonly noteId: string;
  readonly editSessionId: string;
  readonly fence: number;
  readonly signal?: AbortSignal;
}

/** Вход наблюдения права: только чтение, без мутации (E11-S3; AD-56). */
export interface ObserveEditLeaseInput {
  readonly noteId: string;
  readonly signal?: AbortSignal;
}

/** Вход renew: только своё `editSessionId`/`fence` и новый `requestId` (E11-S3). */
export interface RenewEditLeaseInput {
  readonly noteId: string;
  readonly editSessionId: string;
  readonly fence: number;
  readonly requestId?: string;
  readonly signal?: AbortSignal;
}

/**
 * Вход `pushSyncCommands` (E6-S3, AC1).
 *
 * Только сохранённые строки, а не объекты команд: `payload_json` из outbox уже
 * сериализован один раз (AD-29), и любая пересборка в клиенте сделала бы ретрай
 * уже другой командой под тем же `commandId`. Пустой массив не отправляется:
 * контракт требует `minItems: 1`, а «нечего отправлять» — решение движка, а не
 * запрос с пустым батчем.
 */
export interface PushSyncCommandsInput {
  /** `payload_json` сохранённых команд в порядке `rowid`, по одной строке на команду. */
  readonly payloads: readonly string[];
  /**
   * Контекст права для schedule-команд (`PUT_SCHEDULE`/`DELETE_SCHEDULE`),
   * E11-S5. Отдельное поле запроса, никогда не часть `SyncCommand` и его
   * неизменяемых байтов. Без него schedule-команды не отправляются.
   */
  readonly editContexts?: readonly EditContext[];
  readonly signal?: AbortSignal;
}

/**
 * Вход `listNoteOccurrences` (E7-S6, AC2).
 *
 * `from` и `to` обязательны и передаются строками `YYYY-MM-DD` как есть: это
 * транспортный параметр диапазона, а не вычисление расписания (AD-14, AD-40).
 * Значения не нормализуются: `from > to`, пустая строка или `2026-13-01`
 * остаются тем, что ввёл вызывающий, — решает сервер, а клиент не «исправляет»
 * запрос под видом заботы.
 */
export interface ListNoteOccurrencesInput {
  readonly noteId: string;
  readonly from: string;
  readonly to: string;
  readonly signal?: AbortSignal;
}

export interface ApiClient {
  getNoteContent(input: GetNoteContentInput): Promise<NoteContentResponse>;
  /**
   * `POST /v2/notes/{noteId}/lease/acquire` — онлайн-запрос эксклюзивного
   * права записи (E11-S2; AD-56). В outbox не ставится.
   */
  acquireNoteLease(input: AcquireEditLeaseInput): Promise<LeaseGrantResult>;
  /**
   * `POST /v2/notes/{noteId}/lease/renew` — heartbeat текущего держателя
   * (E11-S3; AD-56). Ответ — новый `expiresAt`/grant; `LEASE_*` типизирован.
   */
  renewNoteLease(input: RenewEditLeaseInput): Promise<LeaseGrantResult>;
  /** `GET /v2/notes/{noteId}/lease` — наблюдение (advisory, не право). */
  observeNoteLease(input: ObserveEditLeaseInput): Promise<LeaseObservation>;
  /**
   * `POST /v2/notes/{noteId}/lease/release` — явное освобождение права
   * текущим держателем/fence (204, идемпотентно).
   */
  releaseNoteLease(input: ReleaseEditLeaseInput): Promise<void>;
  /**
   * `POST /v2/notes/{noteId}/first-saved-version` — барьер CREATING→READY
   * (E11-S6, AC2). Атомарно сохраняет первую версию и выдаёт право создателя;
   * повтор с тем же `requestId` идемпотентен.
   */
  saveFirstNoteVersion(input: SaveFirstNoteVersionInput): Promise<FirstSavedVersionResult>;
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
   * `GET /workspaces` — **весь** список, а не одна страница (E8-S1, AC1).
   *
   * Проход идёт до `nextCursor: null`: `limit` — `PROJECTION_PAGE_SIZE` (второго
   * литерала «100» нет), порядок сервера сохранён, повторный `id` отбрасывается.
   * Предел страниц — `input.maxPages` (в приложении `PROJECTION_MAX_PAGES`):
   * одинаковый непустой курсор даёт `WorkspacePageLimitError` ровно на этой
   * странице, а не бесконечный проход.
   *
   * Поколение фиксируется до прохода и сверяется **до разбора** каждой страницы:
   * ответ, пришедший после смены сессии, не разбирается и не отдаётся
   * (`{ applied: false }`, AC6). Кэша нет: каждый вызов — новый проход (AD-51).
   */
  listAllWorkspaces(input: ListAllWorkspacesInput): Promise<WorkspaceListResult>;
  /**
   * `POST /workspaces` — создание `SHARED` прямым REST (E8-S1, AC3–AC6; AD-48).
   *
   * Ровно один POST: тело — `CreateWorkspaceRequest` (`id` клиента и `name`
   * как есть), заголовок `Idempotency-Key` берётся из входа. Автоповтора нет:
   * `shouldRetry('POST', …)` ложно при любом отказе, поэтому сеть, `429` и `503`
   * доходят до вызывающего как отказ, а повтор с тем же ключом и телом — решение
   * пользователя, а не клиента.
   *
   * `401` — один single-flight refresh и одна переигровка **того же** тела с
   * **тем же** ключом (политика `send`). Поколение фиксируется до запроса и
   * сверяется до разбора: ответ мёртвой сессии — `{ applied: false }`, ни
   * элемента, ни ошибки (AC6).
   */
  createWorkspace(input: CreateWorkspaceInput): Promise<CreateWorkspaceResult>;
  /**
   * `GET /workspaces/{id}` — единственный источник `lifecycle` и `version`
   * (E8-S2, AC6; AD-11, AD-46).
   *
   * Второго источника нет: `WORKSPACE_LIFECYCLE` из pull останавливает работу с
   * областью, но статус удаления не переносит, поэтому экран настроек читает
   * только этот запрос. Повтор GET по сети/`429`/`503` — политика `send`; `404`
   * терминален и не ретраится. Поколение фиксируется до запроса и сверяется до
   * разбора: ответ мёртвой сессии — `{ applied: false }`.
   */
  getWorkspace(input: GetWorkspaceInput): Promise<WorkspaceResult>;
  /**
   * `PATCH /workspaces/{id}` — переименование с версией (E8-S2, AC1; AD-48).
   *
   * Ровно один `PATCH` с `Content-Type: application/merge-patch+json` и телом
   * **ровно** `{ name, version }`. `Idempotency-Key` не передаётся: контракт его
   * у операции не объявляет, а придумать заголовок значило бы обещать
   * идемпотентность, которой сервер не обещал. Автоповтора нет:
   * `shouldRetry('PATCH', …)` ложно при любом отказе, поэтому `409 CONFLICT` и
   * `422` доходят до вызывающего, а повтор — явное действие пользователя с
   * версией, прочитанной после конфликта.
   */
  updateWorkspace(input: WorkspaceUpdateInput): Promise<WorkspaceResult>;
  /**
   * `DELETE /workspaces/{id}?version=` — начало саги удаления (E8-S2, AC3; AD-11).
   *
   * Один запрос с обязательной версией; ответ `202` несёт `Workspace` с
   * `lifecycle: 'DELETING'`, и именно он (а не догадка клиента) переводит экран
   * в состояние удаления. Второго `DELETE` клиент не отправляет: состояние уже
   * `DELETING`, а `shouldRetry('DELETE', …)` ложно при любом отказе.
   */
  deleteWorkspace(input: WorkspaceDeleteInput): Promise<WorkspaceResult>;
  /**
   * `POST /workspaces/{id}/restore` — восстановление в окне retention
   * (E8-S2, AC5; AD-46, AD-48).
   *
   * Тело — ровно `{ version }`, заголовок `Idempotency-Key` — из входа (ключ
   * принадлежит намерению, а не попытке). `410 GONE` — серверный сигнал конца
   * окна: он доходит как типизированный `Problem` и не повторяется.
   */
  restoreWorkspace(input: WorkspaceRestoreInput): Promise<WorkspaceResult>;
  /**
   * `GET /workspaces/{id}/members` — участники общей области (E8-S3, AC1, AC2;
   * AD-11, AD-36).
   *
   * Ровно один `GET` без query-строки: у операции нет ни `limit`, ни `cursor`
   * (`openapi.yaml:351–372`), поэтому «страница» — весь список. Контракт не
   * объявляет `403` на эту операцию, и клиент не решает за сервер: запрос уходит
   * при любой роли, а отказ доезжает типизированным `Problem` и показывается, а
   * не превращается в пустой список.
   *
   * Разбор — по форме `WorkspaceMember`: элемент без обязательного поля — это
   * `invalid-response` (AD-38), а не строка с дырками. Значения enum не
   * сверяются: незнакомую роль показывает и называет модель, а не транспорт.
   */
  listWorkspaceMembers(
    input: ListWorkspaceMembersInput,
  ): Promise<WorkspaceMembersResult>;
  /**
   * `DELETE /workspaces/{id}/members/{userId}` — убрать участника
   * (E8-S3, AC3, AC4; AD-48).
   *
   * Ни тела, ни `Idempotency-Key`: контракт их для этой операции не объявляет
   * (`openapi.yaml:373–393`), поэтому ключ не генерируется и не передаётся.
   * `204` — успех без тела; список после него перечитывается запросом, а не
   * патчится локально (AD-51). `403`/`404`/`409`/`503` не ретраятся: `shouldRetry`
   * разрешает повтор только `GET`.
   */
  removeWorkspaceMember(
    input: RemoveWorkspaceMemberInput,
  ): Promise<RemoveWorkspaceMemberResult>;
  /**
   * `GET /workspaces/{id}/invitations` — приглашения общей области
   * (E8-S4, AC5; AD-11, AD-36, AD-51).
   *
   * Ровно один `GET` без query-строки: у операции нет ни `limit`, ни `cursor`
   * (`openapi.yaml:394–420`), поэтому «страница» — весь список. Список читается
   * **только** владельцем по контракту, но клиент не решает это за сервер и не
   * скрывает запрос от `MEMBER`: `403` доезжает типизированным `Problem` и
   * показывается отдельным состоянием, а не превращается в пустой список (AD-11).
   *
   * Разбор — по форме `Invitation`: элемент без обязательного поля — это
   * `invalid-response` (AD-38), а не строка с дырками; значение `status` не
   * сверяется, потому что незнакомый статус обязан назвать модель.
   */
  listWorkspaceInvitations(
    input: ListWorkspaceInvitationsInput,
  ): Promise<WorkspaceInvitationsResult>;
  /**
   * `POST /workspaces/{id}/invitations` — пригласить email прямым REST
   * (E8-S4, AC2, AC3; AD-13, AD-48).
   *
   * Ровно один POST: тело — **ровно** `{ "email": … }` (у requestBody
   * `additionalProperties: false`), `Content-Type: application/json`, заголовок
   * `Idempotency-Key` — из входа (ключ принадлежит намерению, а не попытке).
   * Автоповтора нет: `shouldRetry('POST', …)` ложно при любом отказе, поэтому
   * сеть, `429` и `503` доходят до вызывающего, а повтор с тем же ключом и телом —
   * решение пользователя (AD-48). `401` — один single-flight refresh и одна
   * переигровка того же тела с тем же ключом (AD-36).
   *
   * Ответ — `201` с `Invitation`. Токена приглашения в нём нет и не будет:
   * «The response never contains the raw claim token». Поколение фиксируется до
   * запроса и сверяется до разбора: ответ мёртвой сессии — `{ applied: false }`.
   */
  createWorkspaceInvitation(
    input: CreateInvitationInput,
  ): Promise<CreateInvitationResult>;
  /**
   * `DELETE /workspaces/{id}/invitations/{invitationId}` — отозвать приглашение
   * (E8-S4, AC6; AD-48).
   *
   * Ни тела, ни `Idempotency-Key`: контракт их для этой операции не объявляет
   * (`openapi.yaml:460–474`), поэтому ключ не генерируется и не передаётся.
   * `204` означает «revoked or already inactive» — то есть уже отозванное или
   * истёкшее приглашение тоже успех, а не ошибка. Список после успеха
   * перечитывается запросом, а не патчится локально (AD-51). `403`/`404`/`409` не
   * ретраятся: `shouldRetry` разрешает повтор только `GET`.
   */
  revokeWorkspaceInvitation(
    input: RevokeWorkspaceInvitationInput,
  ): Promise<RevokeWorkspaceInvitationResult>;
  /**
   * `POST /invitations/accept` — принять приглашение по токену (E8-S5, AC3, AC4;
   * AD-13, AD-36, AD-38, AD-48).
   *
   * Ровно один POST: тело — **ровно** `{ "token": … }` (у requestBody
   * `additionalProperties: false`, `openapi.yaml:484–489`), `Content-Type:
   * application/json`. `Idempotency-Key` не передаётся: контракт его для этой
   * операции не объявляет (`openapi.yaml:475–502`), а идентичность операции — сам
   * токен. Поэтому ключ здесь не генерируется ни из токена, ни «на попытку».
   *
   * Токен не попадает ни в URL, ни в query, ни в заголовки: путь — литерал без
   * параметров (`invitationPaths.accept`), а значение уходит только телом. В
   * сообщениях об ошибках его тоже нет: `Problem` даёт `code`/`status`/`traceId`,
   * а разбор тела — статические формулировки (AD-39).
   *
   * Автоповтора нет: `shouldRetry('POST', …)` ложно при любом отказе, поэтому
   * `403`/`409`/`410` доходят до вызывающего первым же ответом, а сетевой отказ —
   * решением пользователя (AD-48). `401` — один single-flight refresh и одна
   * переигровка того же тела (AD-36).
   *
   * Ответ — `200` с `Workspace` («Membership created or returned idempotently»).
   * Контракт объявляет ровно `200`: другой `2xx` — `invalid-response`. Поколение
   * фиксируется до запроса и сверяется до разбора: ответ мёртвой сессии —
   * `{ applied: false }`.
   */
  acceptInvitation(input: AcceptInvitationInput): Promise<AcceptInvitationResult>;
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
  /**
   * `POST /sync/push` — один упорядоченный батч команд намерения (E6-S3).
   *
   * Тело собирается **конкатенацией сохранённых строк**:
   * `{"commands":[<payload_json>,…]}`. Ни `JSON.parse`, ни `JSON.stringify` над
   * командами здесь нет, иначе порядок ключей или форма числа изменились бы, и
   * сервер увидел бы другую команду под тем же `commandId` (AD-29).
   *
   * `Idempotency-Key` не передаётся: идентичность несёт `commandId` внутри
   * payload (контракт: идемпотентная запись повторяется только с тем же
   * `commandId` и теми же байтами). Автоповтора POST нет
   * (`shouldRetry('POST', …)` ложно при любом отказе): решение о повторе
   * принимает движок синхронизации, который знает `attempts` и `Retry-After`.
   * `401` обрабатывается как у остальных авторизованных запросов — один
   * single-flight refresh и одна переигровка **того же** тела.
   */
  pushSyncCommands(input: PushSyncCommandsInput): Promise<SyncPushResult>;
  /**
   * `GET /sync/pull` — одна страница change feed (E6-S4, AC1; AD-7).
   *
   * `cursor` не передаётся вовсе при `null`: только первый запрос initial sync
   * обходится без него, а saved-курсор уходит как одно закодированное значение
   * (не парсится, не синтезируется). `limit` по умолчанию —
   * `SYNC_PULL_PAGE_LIMIT`.
   *
   * Ответ проверяется по форме `SyncPullPage` до того, как его увидит движок:
   * страница без обязательного поля, с пустым `nextCursor`/`watermark`, с
   * `authorizationGeneration < 1` или с курсором длиннее 2048 — это не
   * «страница с особенностями», а ответ, который нельзя применить частично.
   * Такой ответ становится `ApiError` (`kind: 'invalid-response'`), и движок не
   * двигает курсор.
   *
   * Повтор GET по сети/`429`/`503` и один refresh на `401` — политика клиента
   * (`send`); `400` не ретраится: испорченный или просроченный курсор лечится
   * новым проходом, а не тем же запросом (AD-30).
   */
  pullSyncChanges(input?: PullSyncChangesInput): Promise<SyncPullPage>;
  /**
   * `GET /notes/{noteId}/occurrences?from&to` — даты серии за диапазон (E7-S6).
   *
   * Оба параметра обязательны (контракт: `required`, `format: date`) и уходят
   * закодированными значениями; курсора и пагинации у операции нет. Ответ —
   * ровно `{ items: Occurrence[] }`, и он проверяется по форме до движка:
   * `items` не массив, элемент без обязательного поля, `version < 1` или
   * `checklistState` не карта булевых — `ApiError` с `kind: 'invalid-response'`
   * и `INVALID_OCCURRENCE_PAGE`. Применять половину такого ответа нельзя, а
   * выдумать недостающее поле — тем более (AD-38).
   *
   * Значения enum здесь **не** проверяются: неизвестный `noteType` обязан доехать
   * до движка, который ответит `Unsupported` (AD-38), а отказ разбора потерял бы
   * сам факт ответа. Повтор GET по сети/`429`/`503` и один refresh на `401` —
   * политика `send`; `404` терминален и не ретраится (AC2).
   */
  listNoteOccurrences(input: ListNoteOccurrencesInput): Promise<OccurrenceListPage>;
}

interface SendOptions {
  readonly headers?: HttpHeaders;
  readonly signal?: AbortSignal;
  /**
   * Какой origin выбрать: `v1` (retained note-unrelated API) или `v2`
   * (note-scoped API). Признак явный, а не угадывается по форме пути (AD-59).
   */
  readonly api?: 'v1' | 'v2';
  /** Тело запроса как JSON-строка; вместе с ним ставится `Content-Type`. */
  readonly body?: string;
  /**
   * Явный `Content-Type` тела (E8-S2, AC1).
   *
   * Нужен ровно одному запросу — `PATCH /workspaces/{id}` с
   * `application/merge-patch+json`. Без него тип ставится по умолчанию
   * (`application/json`), а у запроса без тела типа нет вовсе.
   */
  readonly contentType?: string;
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
    typeof body['update'] === 'string' &&
    typeof body['savedRevision'] === 'number' &&
    Number.isInteger(body['savedRevision']) &&
    (body['savedRevision'] as number) >= 0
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

function isEditLease(value: unknown): value is components['schemas']['EditLease'] {
  if (!isRecord(value)) return false;

  const fence = value['fence'];
  const noteGeneration = value['noteGeneration'];
  const epoch = value['workspaceAuthorizationEpoch'];

  return (
    typeof value['noteId'] === 'string' &&
    value['noteId'].length > 0 &&
    typeof value['holderUserId'] === 'string' &&
    value['holderUserId'].length > 0 &&
    typeof value['editSessionId'] === 'string' &&
    value['editSessionId'].length > 0 &&
    typeof value['expiresAt'] === 'string' &&
    typeof value['acquiredAt'] === 'string' &&
    typeof fence === 'number' &&
    Number.isInteger(fence) &&
    fence >= 1 &&
    typeof noteGeneration === 'number' &&
    Number.isInteger(noteGeneration) &&
    noteGeneration >= 1 &&
    typeof epoch === 'number' &&
    Number.isInteger(epoch) &&
    epoch >= 1
  );
}

function parseLeaseObservation(transport: HttpResponse): LeaseObservation {
  const parsed = parseJsonBody(transport, 'lease observation');

  if (!isRecord(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'lease observation body does not match LeaseObservation',
    );
  }

  const state = parsed['state'];
  const savedRevision = parsed['savedRevision'];
  const noteGeneration = parsed['noteGeneration'];
  const rawLease = parsed['lease'];

  if (
    typeof parsed['noteId'] !== 'string' ||
    (state !== 'FREE' && state !== 'BUSY') ||
    typeof savedRevision !== 'number' ||
    !Number.isInteger(savedRevision) ||
    savedRevision < 0 ||
    typeof noteGeneration !== 'number' ||
    !Number.isInteger(noteGeneration) ||
    noteGeneration < 1 ||
    typeof parsed['serverTime'] !== 'string' ||
    (rawLease !== null && !isEditLease(rawLease))
  ) {
    throw ApiError.invalidResponse(
      transport.status,
      'lease observation body does not match LeaseObservation',
    );
  }

  return {
    noteId: parsed['noteId'],
    state,
    lease: rawLease as LeaseObservation['lease'],
    savedRevision,
    noteGeneration,
    serverTime: parsed['serverTime'],
  };
}

function parseFirstSavedVersionResult(transport: HttpResponse): FirstSavedVersionResult {
  const parsed = parseJsonBody(transport, 'first saved version');

  if (
    !isRecord(parsed) ||
    !isNoteMetadata(parsed['note']) ||
    !isEditLease(parsed['lease']) ||
    typeof parsed['savedRevision'] !== 'number' ||
    !Number.isInteger(parsed['savedRevision']) ||
    parsed['savedRevision'] < 1 ||
    typeof parsed['stateVector'] !== 'string' ||
    parsed['stateVector'].length === 0 ||
    typeof parsed['duplicate'] !== 'boolean'
  ) {
    throw ApiError.invalidResponse(
      transport.status,
      'first saved version body does not match FirstSavedVersionResult',
    );
  }

  return parsed as unknown as FirstSavedVersionResult;
}

function parseLeaseGrantResult(transport: HttpResponse): LeaseGrantResult {
  const parsed = parseJsonBody(transport, 'lease grant');

  if (
    !isRecord(parsed) ||
    typeof parsed['duplicate'] !== 'boolean' ||
    !isEditLease(parsed['lease'])
  ) {
    throw ApiError.invalidResponse(
      transport.status,
      'lease grant body does not match LeaseGrantResult',
    );
  }

  return {
    lease: parsed['lease'],
    duplicate: parsed['duplicate'],
  };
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

/**
 * Разбирает `201` ответ `createWorkspace` по форме `Workspace` (E8-S1, AC3).
 *
 * Проверяется форма, а не значения enum: `kind`/`lifecycle`/`role` остаются
 * строками, и неизвестное значение доедет до `workspaceCapabilities`, который
 * ответит `Unsupported` (AD-38). Отказ разбора — `invalid-response`, а не
 * «объект с догадками»: половину созданной области применить некуда.
 */
function parseWorkspace(transport: HttpResponse): Workspace {
  const parsed = parseJsonBody(transport, 'workspace');

  if (!isWorkspace(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'workspace body does not match Workspace',
    );
  }

  return parsed;
}

/**
 * Участник по форме `WorkspaceMember` (E8-S3, AC1).
 *
 * Проверяются ровно обязательные поля контракта — `workspaceId`, `userId`,
 * `email`, `role`, `joinedAt` — и только их тип. `role` остаётся строкой:
 * незнакомое значение обязано доехать до модели, которая ответит `Unsupported`
 * (AD-38), а не быть отвергнутым разбором. `email` здесь не нормализуется и не
 * логируется: это данные строки, а не диагностика (AD-39).
 */
function isWorkspaceMember(value: unknown): value is WorkspaceMember {
  if (!isRecord(value)) return false;

  return (
    typeof value['workspaceId'] === 'string' &&
    typeof value['userId'] === 'string' &&
    typeof value['email'] === 'string' &&
    typeof value['role'] === 'string' &&
    typeof value['joinedAt'] === 'string'
  );
}

/**
 * Разбирает `200` ответ `GET /workspaces/{id}/members` — ровно `{ items }`
 * (E8-S3, AC1).
 *
 * Курсора у операции нет, поэтому вместо `parsePage` — своя проверка: элемент
 * без обязательного поля контракта делает недостоверным весь ответ
 * (`invalid-response`), и половина списка не показывается. `items` обязателен
 * (`required: [items]`), так что его отсутствие — тоже нарушение контракта, а не
 * «ноль участников».
 */
function parseWorkspaceMembers(transport: HttpResponse): WorkspaceMembersPage {
  const parsed = parseJsonBody(transport, 'workspace members');

  if (!isRecord(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'workspace members body is not an object',
    );
  }

  const rawItems = parsed['items'];
  if (!Array.isArray(rawItems) || !rawItems.every(isWorkspaceMember)) {
    throw ApiError.invalidResponse(
      transport.status,
      'workspace members items do not match the contract',
    );
  }

  return { items: rawItems };
}

/**
 * Приглашение по форме `Invitation` (E8-S4, AC2, AC5).
 *
 * Проверяются ровно обязательные поля контракта — `id`, `workspaceId`, `email`,
 * `status`, `expiresAt`, `createdAt` — и только их тип. `status` остаётся
 * строкой: незнакомое значение обязано доехать до модели, которая ответит
 * `Unsupported` (AD-38), а не быть отвергнутым разбором. `email` здесь не
 * нормализуется и не логируется: это данные строки, а не диагностика (AD-39).
 *
 * Поля с токеном приглашения в этой форме нет и быть не может: контракт говорит
 * «The response never contains the raw claim token» (AD-13, AC7), поэтому даже
 * лишнее поле ответа клиент не читает и не хранит — оно остаётся за пределами
 * разобранной формы.
 */
function isInvitation(value: unknown): value is Invitation {
  if (!isRecord(value)) return false;

  return (
    typeof value['id'] === 'string' &&
    typeof value['workspaceId'] === 'string' &&
    typeof value['email'] === 'string' &&
    typeof value['status'] === 'string' &&
    typeof value['expiresAt'] === 'string' &&
    typeof value['createdAt'] === 'string'
  );
}

/**
 * Разбирает `200` ответ `GET …/invitations` — ровно `{ items }` (E8-S4, AC5).
 *
 * Курсора у операции нет, поэтому вместо `parsePage` — своя проверка: элемент без
 * обязательного поля контракта делает недостоверным весь ответ
 * (`invalid-response`), и половина списка не показывается. `items` обязателен
 * (`required: [items]`), так что его отсутствие — тоже нарушение контракта, а не
 * «приглашений нет»: пустой список приходит как `items: []` и означает именно
 * «ожидающих приглашений нет» (AC5).
 */
function parseWorkspaceInvitations(transport: HttpResponse): InvitationPage {
  const parsed = parseJsonBody(transport, 'workspace invitations');

  if (!isRecord(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'workspace invitations body is not an object',
    );
  }

  const rawItems = parsed['items'];
  if (!Array.isArray(rawItems) || !rawItems.every(isInvitation)) {
    throw ApiError.invalidResponse(
      transport.status,
      'workspace invitations items do not match the contract',
    );
  }

  return { items: rawItems };
}

/**
 * Разбирает `201` ответ `createWorkspaceInvitation` по форме `Invitation`
 * (E8-S4, AC2).
 *
 * Отказ разбора — `invalid-response`, а не «объект с догадками»: половину
 * созданного приглашения применить некуда. Никакого «достанем токен из `id`»
 * здесь нет и не появится: контракт его не возвращает (AC7).
 */
function parseInvitation(transport: HttpResponse): Invitation {
  const parsed = parseJsonBody(transport, 'invitation');

  if (!isInvitation(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'invitation body does not match Invitation',
    );
  }

  return parsed;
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

/**
 * Поле конфликта: `path` плюс `base`/`local`/`remote` (E6-S3, AC5).
 *
 * Значения трёх последних по контракту — `{}`, то есть любые: сравнивать их с
 * чем-то значило бы «нормализовать» конфликт, который AD-31 требует хранить как
 * есть. Проверяется только наличие полей — форма контракта, не их содержимое.
 */
function isConflictField(value: unknown): boolean {
  if (!isRecord(value)) return false;

  return (
    typeof value['path'] === 'string' &&
    'base' in value &&
    'local' in value &&
    'remote' in value
  );
}

/** `MetadataConflict` из `CONFLICT`-результата: `entityId`, `currentVersion`, `fields[]`. */
function isMetadataConflict(value: unknown): value is MetadataConflict {
  if (!isRecord(value)) return false;

  const currentVersion = value['currentVersion'];
  const fields = value['fields'];

  return (
    typeof value['entityId'] === 'string' &&
    typeof currentVersion === 'number' &&
    Number.isInteger(currentVersion) &&
    currentVersion >= 1 &&
    Array.isArray(fields) &&
    fields.length > 0 &&
    fields.every(isConflictField)
  );
}

/**
 * `Problem` внутри `REJECTED`-результата (E6-S3, AC6).
 *
 * `code` проверяется как непустая строка, а не как значение enum: неизвестный
 * код обязан доехать до вызывающего без подмены (`UNSUPPORTED` решает движок,
 * AD-38), и отказ разбора на нём потерял бы сам отказ сервера.
 */
function isProblemDocument(value: unknown): boolean {
  if (!isRecord(value)) return false;

  const status = value['status'];

  return (
    typeof value['code'] === 'string' &&
    value['code'].length > 0 &&
    typeof status === 'number' &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599 &&
    typeof value['traceId'] === 'string'
  );
}

/**
 * Один результат команды: ровно `SyncCommandResult` контракта (E6-S3, AC2).
 *
 * Дискриминатор — `status`; поля проверяются по ветке. Семантика 1:1 (длина и
 * `commandId` по позиции) здесь **не** проверяется: это correspondence с нашим
 * запросом, а не форма ответа, и её держит движок (`INVALID_SYNC_RESULT`).
 */
function isSyncCommandResult(value: unknown): value is SyncCommandResult {
  if (!isRecord(value)) return false;

  if (typeof value['commandId'] !== 'string' || typeof value['duplicate'] !== 'boolean') {
    return false;
  }

  switch (value['status']) {
    case 'APPLIED': {
      const version = value['version'];

      return (
        typeof value['entityId'] === 'string' &&
        typeof version === 'number' &&
        Number.isInteger(version) &&
        version >= 1
      );
    }
    case 'CONFLICT':
      return isMetadataConflict(value['conflict']);
    case 'REJECTED':
      return isProblemDocument(value['problem']);
    default:
      return false;
  }
}

/**
 * Разбирает `200` ответ `POST /sync/push` (E6-S3, AC2).
 *
 * Тело разбирается как JSON (это ответ, а не сохранённые байты команды), а
 * каждый результат проверяется по форме контракта. Нарушение — `ApiError` с
 * `kind: 'invalid-response'`: ответ, который нельзя применить, не превращается
 * в «ноль результатов» и не применяется частично.
 */
function parseSyncPushResult(transport: HttpResponse): SyncPushResult {
  const parsed = parseJsonBody(transport, 'sync push');

  if (!isRecord(parsed)) {
    throw ApiError.invalidResponse(transport.status, 'sync push body is not an object');
  }

  const rawResults = parsed['results'];

  if (!Array.isArray(rawResults) || !rawResults.every(isSyncCommandResult)) {
    throw ApiError.invalidResponse(
      transport.status,
      'sync push results do not match SyncCommandResult',
    );
  }

  const results: SyncCommandResult[] = rawResults;

  return { results };
}

/**
 * Поля `ChangeBase`, которые читает любое изменение (E6-S4, AC1).
 *
 * `kind` проверяется как непустая строка, а не как значение enum контракта:
 * неизвестный вид обязан доехать до движка, который ответит типизированным
 * `Unsupported` (AD-38), а отказ разбора на нём потерял бы само изменение и
 * превратил бы «мы такого не знаем» в «сервер прислал мусор».
 */
function isSyncChangeBase(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return false;

  const version = value['version'];

  return (
    typeof value['changeId'] === 'string' &&
    value['changeId'].length > 0 &&
    typeof value['kind'] === 'string' &&
    value['kind'].length > 0 &&
    typeof value['entityId'] === 'string' &&
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= 1 &&
    typeof value['changedAt'] === 'string'
  );
}

/**
 * `data` известного вида: проверяется ровно то, что движок будет читать.
 *
 * Глубокая сверка с контрактом здесь была бы вредна: страница содержит и виды,
 * которые эта сборка не потребляет (`WORKSPACE_UPSERT`, `MEMBERSHIP_UPSERT`), и
 * отвергать её из-за их полей значило бы останавливать синхронизацию на данных,
 * которых мы не касаемся. Для потребляемых видов проверяются поля, без которых
 * строку проекции нельзя записать честно: идентификатор, workspace, версия,
 * жизненный цикл и метка времени. Формы `SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`
 * проверяет движок (`sync/changes.ts`): `Unsupported` на изменение — его решение,
 * а не отказ разбора страницы.
 */
function isConsumedChangeData(
  kind: unknown,
  data: Readonly<Record<string, unknown>>,
): boolean {
  switch (kind) {
    case 'NOTE_UPSERT': {
      const generation = data['noteGeneration'];
      const version = data['version'];

      return (
        typeof data['id'] === 'string' &&
        data['id'].length > 0 &&
        typeof data['workspaceId'] === 'string' &&
        data['workspaceId'].length > 0 &&
        typeof data['type'] === 'string' &&
        typeof data['lifecycle'] === 'string' &&
        typeof generation === 'number' &&
        Number.isInteger(generation) &&
        generation >= 1 &&
        typeof version === 'number' &&
        Number.isInteger(version) &&
        version >= 1 &&
        typeof data['updatedAt'] === 'string'
      );
    }
    case 'TOMBSTONE':
      return (
        typeof data['workspaceId'] === 'string' &&
        data['workspaceId'].length > 0 &&
        typeof data['entityType'] === 'string' &&
        typeof data['deletedAt'] === 'string' &&
        typeof data['purgeAfter'] === 'string'
      );
    case 'WORKSPACE_LIFECYCLE':
      return (
        typeof data['id'] === 'string' &&
        data['id'].length > 0 &&
        typeof data['lifecycle'] === 'string'
      );
    default:
      return true;
  }
}

/** Одно изменение страницы: `ChangeBase` плюс `data`-объект (E6-S4, AC1). */
function isSyncChange(value: unknown): boolean {
  if (!isSyncChangeBase(value)) return false;

  const data = value['data'];

  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return false;
  }

  return isConsumedChangeData(value['kind'], data as Readonly<Record<string, unknown>>);
}

/**
 * Разбирает `200` ответ `GET /sync/pull` (E6-S4, AC1).
 *
 * Отсутствие любого обязательного поля — `INVALID_SYNC_PAGE` у движка; здесь это
 * `ApiError` с `kind: 'invalid-response'`, потому что страницу нельзя применить
 * частично и нельзя выдумать `nextCursor`. `nextCursor` длиннее 2048 не
 * обрезается: контракт объявляет `maxLength`, и обрезанный курсор был бы другим
 * курсором.
 */
function parseSyncPullPage(transport: HttpResponse): SyncPullPage {
  const parsed = parseJsonBody(transport, 'sync pull');

  if (!isRecord(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'INVALID_SYNC_PAGE: sync pull body is not an object',
    );
  }

  const rawChanges = parsed['changes'];
  if (!Array.isArray(rawChanges) || !rawChanges.every(isSyncChange)) {
    throw ApiError.invalidResponse(
      transport.status,
      'INVALID_SYNC_PAGE: changes do not match SyncChange',
    );
  }

  const rawNextCursor = parsed['nextCursor'];
  if (
    typeof rawNextCursor !== 'string' ||
    rawNextCursor.length === 0 ||
    rawNextCursor.length > SYNC_CURSOR_MAX_LENGTH
  ) {
    throw ApiError.invalidResponse(
      transport.status,
      'INVALID_SYNC_PAGE: nextCursor is not a non-empty string within maxLength',
    );
  }

  const rawWatermark = parsed['watermark'];
  if (typeof rawWatermark !== 'string' || rawWatermark.length === 0) {
    throw ApiError.invalidResponse(
      transport.status,
      'INVALID_SYNC_PAGE: watermark is not a non-empty string',
    );
  }

  if (typeof parsed['hasMore'] !== 'boolean') {
    throw ApiError.invalidResponse(
      transport.status,
      'INVALID_SYNC_PAGE: hasMore is not a boolean',
    );
  }

  if (typeof parsed['snapshot'] !== 'boolean') {
    throw ApiError.invalidResponse(
      transport.status,
      'INVALID_SYNC_PAGE: snapshot is not a boolean',
    );
  }

  const generation = parsed['authorizationGeneration'];
  if (typeof generation !== 'number' || !Number.isInteger(generation) || generation < 1) {
    throw ApiError.invalidResponse(
      transport.status,
      'INVALID_SYNC_PAGE: authorizationGeneration is not an integer >= 1',
    );
  }

  const changes: SyncChange[] = rawChanges;

  return {
    changes,
    nextCursor: rawNextCursor,
    hasMore: parsed['hasMore'],
    snapshot: parsed['snapshot'],
    watermark: rawWatermark,
    authorizationGeneration: generation,
  };
}

/**
 * Карта `checklistState`: объект `ULID → boolean` (E7-S6; AD-20).
 *
 * Проверяются значения, а не ключи: ключ — идентификатор пункта документа, и
 * переписывать или валидировать его форму клиенту нельзя (AD-49). `null` и
 * отсутствие ключа различаются: `null` контракт для поля не объявляет.
 */
function isChecklistStateMap(value: unknown): boolean {
  if (!isRecord(value)) return false;

  return Object.values(value).every((checked) => typeof checked === 'boolean');
}

/**
 * Один элемент `{ items }` ответа окна (E7-S6, AC2).
 *
 * Проверяется ровно то, без чего строку проекции нельзя записать честно:
 * идентификаторы, `localDate` строкой, `version` ≥ 1 и карта `checklistState`,
 * если поле пришло. Значения `noteType`/`scheduleKind`/`status` остаются
 * строками: неизвестное значение — решение движка (`Unsupported`, AD-38), а не
 * повод отбросить весь ответ.
 */
function isOccurrenceItem(value: unknown): boolean {
  if (!isRecord(value)) return false;

  const version = value['version'];
  const checklistState = value['checklistState'];

  return (
    typeof value['id'] === 'string' &&
    value['id'].length > 0 &&
    typeof value['noteId'] === 'string' &&
    value['noteId'].length > 0 &&
    typeof value['scheduleId'] === 'string' &&
    value['scheduleId'].length > 0 &&
    typeof value['noteType'] === 'string' &&
    typeof value['scheduleKind'] === 'string' &&
    typeof value['localDate'] === 'string' &&
    value['localDate'].length > 0 &&
    typeof value['status'] === 'string' &&
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= 1 &&
    (checklistState === undefined || isChecklistStateMap(checklistState))
  );
}

/**
 * Разбирает `200` ответ `GET /notes/{noteId}/occurrences` (E7-S6, AC2).
 *
 * Форма проверяется целиком до движка: окно применяет `items` одной
 * транзакцией, и «применить то, что разобралось» дало бы частично применённый
 * ответ. Поэтому любое расхождение — `invalid-response` с кодом
 * `INVALID_OCCURRENCE_PAGE` в `detail`, и окно не пишет ни одной строки.
 */
function parseOccurrenceListPage(transport: HttpResponse): OccurrenceListPage {
  const parsed = parseJsonBody(transport, 'occurrence list');

  if (!isRecord(parsed)) {
    throw ApiError.invalidResponse(
      transport.status,
      'INVALID_OCCURRENCE_PAGE: occurrence list body is not an object',
    );
  }

  const rawItems = parsed['items'];

  if (!Array.isArray(rawItems) || !rawItems.every(isOccurrenceItem)) {
    throw ApiError.invalidResponse(
      transport.status,
      'INVALID_OCCURRENCE_PAGE: items do not match Occurrence',
    );
  }

  const items: Occurrence[] = rawItems;

  return { items };
}

/**
 * Схема `websocketUrl` из контракта: `format: uri`, `pattern: ^wss://`.
 */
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
interface RealtimeOriginParts {
  readonly host: string;
  readonly path: string;
}

function readRealtimeOriginParts(url: string, what: string): RealtimeOriginParts {
  if (!url.startsWith(WSS_SCHEME)) {
    throw ApiError.invalidResponse(
      REALTIME_TICKET_STATUS,
      `${what} must be an absolute ${WSS_SCHEME} URL`,
    );
  }

  const rest = url.slice(WSS_SCHEME.length);
  const authority = rest.split(/[/?#]/, 1)[0] ?? '';
  if (authority.length === 0) {
    throw ApiError.invalidResponse(
      REALTIME_TICKET_STATUS,
      `${what} has no host`,
    );
  }

  const afterAuthority = rest.slice(authority.length);
  const path = afterAuthority.split(/[?#]/, 1)[0] ?? '';

  return { host: authority.toLowerCase(), path };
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
  const expected = readRealtimeOriginParts(REALTIME_ORIGIN, 'REALTIME_ORIGIN');
  const actual = readRealtimeOriginParts(ticket.websocketUrl, 'websocketUrl');

  if (actual.host !== expected.host) {
    throw ApiError.unexpectedRealtimeHost(expected.host, actual.host);
  }

  // Путь закреплённой среды — `/v2/realtime` (AD-59). Комната идёт глубже
  // (`…/notes/{noteId}`); чужой префикс — не та среда, куда собирался клиент.
  const expectedPath = expected.path.replace(/\/+$/u, '');
  if (
    expectedPath.length > 0 &&
    actual.path !== expectedPath &&
    !actual.path.startsWith(`${expectedPath}/`)
  ) {
    throw ApiError.invalidResponse(
      REALTIME_TICKET_STATUS,
      'websocketUrl is outside the pinned realtime path',
    );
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
  const apiV2Origin = options.apiV2Origin ?? API_V2_ORIGIN;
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
    contentType: string | undefined,
  ): HttpHeaders {
    const merged: Record<string, string> = {
      Accept: 'application/json',
      ...headers,
    };

    // Тип содержимого не перетирается: явный параметр и явный заголовок
    // вызывающего важнее значения по умолчанию (E8-S2, AC1). У запроса без
    // тела типа нет вовсе — `GET` и `DELETE` его не ставят.
    if (hasBody) {
      merged['Content-Type'] =
        contentType ?? headerValue(merged, 'content-type') ?? JSON_CONTENT_TYPE;

      // Один заголовок — одно имя: если вызывающий задал `content-type` в другом
      // регистре, дубликат удаляется, иначе запрос унёс бы два значения.
      for (const key of Object.keys(merged)) {
        if (key !== 'Content-Type' && key.toLowerCase() === 'content-type') {
          delete merged[key];
        }
      }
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
   *
   * `PATCH` и `DELETE` политика повторов не трогает: `shouldRetry` разрешает
   * повтор только `GET`, поэтому онлайн-мутации доходят до вызывающего первым же
   * отказом (AD-48, AC1, AC3).
   */
  async function send(
    method: RequestMethod,
    path: string,
    sendOptions: SendOptions = {},
  ): Promise<HttpResponse> {
    let attempt = 1;
    let reauthorized = false;

    for (;;) {
      const request: HttpRequest = {
        // Приведение типа — единственное место, где метод шире объявления
        // транспорта: `fetch` принимает строку и передаёт её как есть, а сам
        // `transport.ts` этой стори менять запрещено (граница эпика, E8-S2).
        method: method as HttpMethod,
        url: `${sendOptions.api === 'v2' ? apiV2Origin : apiOrigin}${path}`,
        headers: buildHeaders(
          sendOptions.headers,
          sendOptions.authenticated ?? true,
          sendOptions.body !== undefined,
          sendOptions.contentType,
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
        api: 'v2',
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

    async acquireNoteLease(input: AcquireEditLeaseInput): Promise<LeaseGrantResult> {
      const body: Record<string, string> = { editSessionId: input.editSessionId };
      if (input.requestId !== undefined) body['requestId'] = input.requestId;

      const response = await send('POST', leasePaths.acquire(input.noteId), {
        body: JSON.stringify(body),
        signal: input.signal,
        api: 'v2',
      });

      return parseLeaseGrantResult(response);
    },

    async renewNoteLease(input: RenewEditLeaseInput): Promise<LeaseGrantResult> {
      const body: Record<string, string | number> = {
        editSessionId: input.editSessionId,
        fence: input.fence,
      };
      if (input.requestId !== undefined) body['requestId'] = input.requestId;

      const response = await send('POST', leasePaths.renew(input.noteId), {
        body: JSON.stringify(body),
        signal: input.signal,
        api: 'v2',
      });

      return parseLeaseGrantResult(response);
    },

    async observeNoteLease(input: ObserveEditLeaseInput): Promise<LeaseObservation> {
      const response = await send('GET', leasePaths.observe(input.noteId), {
        signal: input.signal,
        api: 'v2',
      });

      return parseLeaseObservation(response);
    },

    async saveFirstNoteVersion(
      input: SaveFirstNoteVersionInput,
    ): Promise<FirstSavedVersionResult> {
      const body: FirstSavedVersionRequest = {
        editSessionId: input.editSessionId,
        requestId: input.requestId,
        update: input.update,
      };
      const response = await send('POST', firstSavedVersionPath(input.noteId), {
        body: JSON.stringify(body),
        signal: input.signal,
        api: 'v2',
      });

      return parseFirstSavedVersionResult(response);
    },

    async releaseNoteLease(input: ReleaseEditLeaseInput): Promise<void> {
      const response = await send('POST', leasePaths.release(input.noteId), {
        body: JSON.stringify({
          editSessionId: input.editSessionId,
          fence: input.fence,
        }),
        signal: input.signal,
        api: 'v2',
      });

      if (response.status !== 204) {
        throw ApiError.invalidResponse(response.status, 'lease release must answer 204');
      }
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

    async listAllWorkspaces(
      input: ListAllWorkspacesInput,
    ): Promise<WorkspaceListResult> {
      // Поколение фиксируется до прохода: пользователь может выйти посреди
      // выгрузки, и страницы мёртвой сессии не должны попасть на экран (AC6).
      const epoch = getEpoch?.();
      const pageSize = input.pageSize ?? PROJECTION_PAGE_SIZE;
      const items: Workspace[] = [];
      const seen = new Set<string>();
      let cursor: string | null = null;
      let pages = 0;

      for (;;) {
        const response = await send(
          'GET',
          `${projectionPaths.workspaces}${pageQuery({ cursor, limit: pageSize })}`,
          { signal: input.signal },
        );

        // Сверка **до разбора**: ответ мёртвой сессии не разбираем и не отдаём
        // ни списком, ни ошибкой (тот же приём, что у тикета).
        if (getEpoch !== undefined && getEpoch() !== epoch) {
          return { applied: false };
        }

        const page = parsePage(response, 'workspace page', isWorkspace);
        pages += 1;

        for (const workspace of page.items) {
          // Порядок сервера сохраняется, повтор `id` отбрасывается: два
          // одинаковых элемента — не два workspace'а (AC1).
          if (seen.has(workspace.id)) continue;

          seen.add(workspace.id);
          items.push(workspace);
        }

        if (page.nextCursor === null) {
          return { applied: true, list: { items, pages } };
        }

        // Тот же непустой курсор: проход прекращается типизированным отказом
        // ровно на объявленной границе, а не крутится вечно (AC1).
        if (pages >= input.maxPages) {
          throw new WorkspacePageLimitError(pages, input.maxPages);
        }

        cursor = page.nextCursor;
      }
    },

    async createWorkspace(
      input: CreateWorkspaceInput,
    ): Promise<CreateWorkspaceResult> {
      // Поколение фиксируется до запроса, как у тикета (AC6).
      const epoch = getEpoch?.();

      // Ровно один POST: `Content-Type` ставится по наличию тела, ключ
      // идемпотентности — из входа, а не «сгенерируем на попытку». Повтор с тем
      // же ключом и тем же телом — решение пользователя (AD-48, AC4).
      const response = await send('POST', projectionPaths.workspaces, {
        body: JSON.stringify({ id: input.id, name: input.name }),
        headers: { 'Idempotency-Key': input.idempotencyKey },
        signal: input.signal,
      });

      // Сверка до разбора: ответ старого поколения отбрасывается целиком —
      // ни элемента списка, ни состояния успеха, ни сообщения об ошибке.
      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      return { applied: true, workspace: parseWorkspace(response) };
    },

    async getWorkspace(input: GetWorkspaceInput): Promise<WorkspaceResult> {
      // Поколение фиксируется до запроса: смена сессии посреди чтения делает
      // ответ мёртвым (AC6).
      const epoch = getEpoch?.();

      const response = await send('GET', projectionPaths.workspace(input.workspaceId), {
        signal: input.signal,
      });

      // Сверка до разбора: ответ прошлой сессии не разбираем и не отдаём.
      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      return { applied: true, workspace: parseWorkspace(response) };
    },

    async updateWorkspace(input: WorkspaceUpdateInput): Promise<WorkspaceResult> {
      const epoch = getEpoch?.();

      // Тело — ровно два поля и ровно тот тип содержимого, который объявлен
      // контрактом (AC1). Порядок ключей фиксирован: `name`, затем `version`.
      const response = await send('PATCH', projectionPaths.workspace(input.workspaceId), {
        body: JSON.stringify({ name: input.name, version: input.version }),
        contentType: MERGE_PATCH_CONTENT_TYPE,
        signal: input.signal,
      });

      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      return { applied: true, workspace: parseWorkspace(response) };
    },

    async deleteWorkspace(input: WorkspaceDeleteInput): Promise<WorkspaceResult> {
      const epoch = getEpoch?.();

      // Версия — обязательный query-параметр контракта (AC3): без неё сервер
      // отказывает, а клиент не имеет права «подставить последнюю известную».
      const path = `${projectionPaths.workspace(input.workspaceId)}${versionQuery(
        input.version,
      )}`;
      const response = await send('DELETE', path, { signal: input.signal });

      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      // `202` разбирается тем же `parseWorkspace`: тело — `Workspace` с
      // `lifecycle: 'DELETING'`, и статус берётся из ответа, а не додумывается.
      return { applied: true, workspace: parseWorkspace(response) };
    },

    async restoreWorkspace(input: WorkspaceRestoreInput): Promise<WorkspaceResult> {
      const epoch = getEpoch?.();

      const response = await send('POST', projectionPaths.workspaceRestore(input.workspaceId), {
        body: JSON.stringify({ version: input.version }),
        headers: { 'Idempotency-Key': input.idempotencyKey },
        signal: input.signal,
      });

      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      return { applied: true, workspace: parseWorkspace(response) };
    },
    async listWorkspaceMembers(
      input: ListWorkspaceMembersInput,
    ): Promise<WorkspaceMembersResult> {
      // Поколение фиксируется до запроса: смена сессии посреди чтения делает
      // ответ мёртвым (AD-36).
      const epoch = getEpoch?.();

      // Ровно один GET и ни одного query-параметра: пагинации у операции нет.
      const response = await send('GET', projectionPaths.members(input.workspaceId), {
        signal: input.signal,
      });

      // Сверка **до разбора**: ответ другой сессии не разбираем и не отдаём ни
      // списком, ни ошибкой (тот же приём, что у остальных workspace-операций).
      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      return { applied: true, page: parseWorkspaceMembers(response) };
    },

    async removeWorkspaceMember(
      input: RemoveWorkspaceMemberInput,
    ): Promise<RemoveWorkspaceMemberResult> {
      const epoch = getEpoch?.();

      // Ни тела, ни заголовка идемпотентности: контракт их не объявляет, а
      // `shouldRetry('DELETE', …)` ложно при любом отказе — второй запрос был бы
      // вторым намерением (AD-48, AC3).
      await send('DELETE', projectionPaths.member(input.workspaceId, input.userId), {
        signal: input.signal,
      });

      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      // `204` без тела: успех — это факт ответа, а не разобранный объект. Тело не
      // читается, поэтому и разбирать нечего.
      return { applied: true };
    },

    async listNotes(input: ListNotesMetadataInput): Promise<NoteMetadataPage> {
      const query = pageQuery({
        cursor: input.cursor ?? null,
        limit: input.limit ?? PROJECTION_PAGE_SIZE,
      });
      const response = await send(
        'GET',
        `${projectionPaths.notes(input.workspaceId)}${query}`,
        { signal: input.signal, api: 'v2' },
      );

      return parsePage(response, 'note metadata page', isNoteMetadata);
    },

    async listWorkspaceInvitations(
      input: ListWorkspaceInvitationsInput,
    ): Promise<WorkspaceInvitationsResult> {
      // Поколение фиксируется до запроса: смена сессии посреди чтения делает
      // ответ мёртвым (AD-36).
      const epoch = getEpoch?.();

      // Ровно один GET и ни одного query-параметра: пагинации у операции нет.
      const response = await send('GET', projectionPaths.invitations(input.workspaceId), {
        signal: input.signal,
      });

      // Сверка **до разбора**: ответ другой сессии не разбираем и не отдаём ни
      // списком, ни ошибкой (тот же приём, что у участников E8-S3).
      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      return { applied: true, page: parseWorkspaceInvitations(response) };
    },

    async createWorkspaceInvitation(
      input: CreateInvitationInput,
    ): Promise<CreateInvitationResult> {
      const epoch = getEpoch?.();

      // Тело — ровно одно поле, и в нём email как введён: ни нормализации, ни
      // обрезки, ни «дополнительных» полей (`additionalProperties: false`).
      // Ключ идемпотентности приходит из входа: он принадлежит намерению, а не
      // попытке, поэтому повтор уходит с тем же ключом и тем же телом (AD-48).
      const response = await send('POST', projectionPaths.invitations(input.workspaceId), {
        body: JSON.stringify({ email: input.email }),
        headers: { 'Idempotency-Key': input.idempotencyKey },
        signal: input.signal,
      });

      // Сверка до разбора: ответ старого поколения отбрасывается целиком —
      // ни приглашения, ни состояния успеха, ни сообщения об ошибке (AD-36).
      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      // Контракт объявляет у создания ровно `201`: другой `2xx` — это не
      // «приглашение создано», а ответ, которого операция не предусматривает.
      if (response.status !== 201) {
        throw ApiError.invalidResponse(
          response.status,
          'createWorkspaceInvitation must answer 201',
        );
      }

      return { applied: true, invitation: parseInvitation(response) };
    },

    async revokeWorkspaceInvitation(
      input: RevokeWorkspaceInvitationInput,
    ): Promise<RevokeWorkspaceInvitationResult> {
      const epoch = getEpoch?.();

      // Ни тела, ни заголовка идемпотентности: контракт их не объявляет, а
      // `shouldRetry('DELETE', …)` ложно при любом отказе — второй запрос был бы
      // вторым намерением (AD-48, AC6).
      const response = await send(
        'DELETE',
        projectionPaths.invitation(input.workspaceId, input.invitationId),
        { signal: input.signal },
      );

      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      // `204` — «revoked or already inactive», единственный успех операции.
      // Любой другой `2xx` не выдаётся за отзыв: клиент не имеет права объявить
      // строку отозванной по ответу, которого контракт не описывает.
      if (response.status !== 204) {
        throw ApiError.invalidResponse(
          response.status,
          'revokeWorkspaceInvitation must answer 204',
        );
      }

      // Тела нет: успех — это факт ответа, а не разобранный объект. Список после
      // него перечитывается запросом, а не патчится локально (AD-51).
      return { applied: true };
    },

    async acceptInvitation(
      input: AcceptInvitationInput,
    ): Promise<AcceptInvitationResult> {
      const epoch = getEpoch?.();

      // Тело — ровно одно поле (`additionalProperties: false`), и в нём токен как
      // есть: ни нормализации, ни обрезки, ни email рядом (AD-13). Ключа
      // идемпотентности нет — контракт его для этой операции не объявляет, и
      // клиент не выдумывает его из токена (AC3).
      const response = await send('POST', invitationPaths.accept, {
        body: JSON.stringify({ token: input.token }),
        signal: input.signal,
      });

      // Сверка до разбора: ответ старого поколения отбрасывается целиком — ни
      // области, ни состояния успеха, ни сообщения об ошибке (AD-36).
      if (getEpoch !== undefined && getEpoch() !== epoch) {
        return { applied: false };
      }

      // Контракт объявляет у приёма ровно `200`: другой `2xx` — это не «принято»,
      // а ответ, которого операция не предусматривает.
      if (response.status !== 200) {
        throw ApiError.invalidResponse(
          response.status,
          'acceptInvitation must answer 200',
        );
      }

      // `Workspace`, в который пригласили: используется только для показа и
      // никуда не кешируется (AD-51).
      return { applied: true, workspace: parseWorkspace(response) };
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
        api: 'v2',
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

    async pushSyncCommands(input: PushSyncCommandsInput): Promise<SyncPushResult> {
      // Тело — конкатенация сохранённых строк: открывающая скобка, `"commands":`,
      // массив, сохранённые строки через запятую, закрывающие скобки. Ни одного
      // `JSON.parse`/`JSON.stringify` над командами: порядок ключей и форма числа
      // остаются теми, что записаны в outbox (AD-29), иначе ретрай стал бы другой
      // командой под тем же `commandId`.
      const editContexts =
        input.editContexts === undefined || input.editContexts.length === 0
          ? ''
          : `,"editContexts":${JSON.stringify(input.editContexts)}`;
      const body = `{"commands":[${input.payloads.join(',')}]${editContexts}}`;

      // Ровно один POST: `Content-Type` ставится по наличию тела, `Authorization`
      // берётся из сессии в заголовке, `Idempotency-Key` не передаётся. Повтор
      // POST клиентом не выполняется — этим владеет движок синхронизации.
      const response = await send('POST', syncPaths.push, {
        body,
        signal: input.signal,
        api: 'v2',
      });

      return parseSyncPushResult(response);
    },

    async pullSyncChanges(
      input: PullSyncChangesInput = {},
    ): Promise<SyncPullPage> {
      // Без курсора query не содержит параметра вовсе: `pageQuery` пропускает
      // `null`, а первый запрос initial sync обязан обойтись без курсора
      // (иначе сервер принял бы пустую строку за значение).
      const query = pageQuery({
        cursor: input.cursor ?? null,
        limit: input.limit ?? SYNC_PULL_PAGE_LIMIT,
      });

      // Ровно один GET: повтор по сети/`429`/`503` и одна переигровка после
      // `401` — политика `send`. `400` не ретраится: испорченный курсор лечится
      // новым проходом (AD-30).
      const response = await send('GET', `${syncPaths.pull}${query}`, {
        signal: input.signal,
        api: 'v2',
      });

      return parseSyncPullPage(response);
    },

    async listNoteOccurrences(
      input: ListNoteOccurrencesInput,
    ): Promise<OccurrenceListPage> {
      // Ровно один GET: диапазон — два обязательных query-параметра, курсора нет.
      // Повтор по сети/`429`/`503` и одна переигровка после `401` — политика
      // `send`; `404` терминален (`NOT_FOUND` — «дат больше нет»), и повторять его
      // значило бы показывать офлайн вместо честного «недоступно» (AC2).
      const response = await send(
        'GET',
        occurrencePaths.list(input.noteId, { from: input.from, to: input.to }),
        { signal: input.signal, api: 'v2' },
      );

      return parseOccurrenceListPage(response);
    },
  };
}

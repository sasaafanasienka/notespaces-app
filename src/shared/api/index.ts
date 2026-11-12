/**
 * Публичный API среза `shared/api` (AD-50).
 *
 * Наружу уходят: сгенерированные типы контракта (единственная дверь —
 * `contract.ts`), клиент с его типами результата, типизированные ошибки и
 * транспорт с политикой повторов. `FakeTransport` и пиновые транскрипции
 * фикстур сюда не входят: они живут в `__tests__` и импортируются тестами по
 * прямому пути, чтобы в бандл приложения не попадал тестовый код.
 */

export type { components, operations, paths } from './contract';
export {
  createApiClient,
  PROJECTION_PAGE_SIZE,
  type ApiClient,
  type ApiClientOptions,
  type GetNoteContentInput,
  type Sleep,
} from './client';
export { authPaths, noteContentPath, pageQuery, projectionPaths } from './endpoints';
export type { PageQuery } from './endpoints';
export {
  ApiError,
  isProblemCode,
  parseProblemResponse,
  PROBLEM_CODES,
  readEtag,
  type ApiErrorKind,
  type ProblemCode,
  type ProblemCodeValue,
  type ProblemErrorInput,
  type ProblemResponse,
} from './errors';
export {
  fullJitterDelayMs,
  isRetryableStatus,
  nextDelayMs,
  shouldRetry,
  type NextDelayOptions,
  type RetryFailure,
} from './retry';
export {
  createFetchTransport,
  DEFAULT_HTTP_TIMEOUT_MS,
  delay,
  getHeader,
  parseRetryAfterMs,
  TransportError,
  type FetchTransportOptions,
  type HttpHeaders,
  type HttpMethod,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
  type TransportErrorKind,
} from './transport';
export type {
  AuthTokenPair,
  AuthUser,
  ListNotesMetadataInput,
  ListWorkspacesInput,
  NoteContentBody,
  NoteContentResponse,
  NoteMetadata,
  NoteMetadataPage,
  PasswordAuthInput,
  ProblemDocument,
  RefreshTokenInput,
  Workspace,
  WorkspacePage,
} from './types';

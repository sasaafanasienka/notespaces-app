/**
 * Публичный API среза `shared/api` (AD-50).
 *
 * Наружу уходят: сгенерированные типы контракта (единственная дверь —
 * `contract.ts`), клиент с его типами результата, типизированные ошибки и
 * транспорт с политикой повторов. Отдельно — тикет realtime: путь, сборка URL
 * сокета, redaction и закрытый набор действий движка (E3-S2). `FakeTransport` и
 * пиновые транскрипции фикстур сюда не входят: они живут в `__tests__` и
 * импортируются тестами по прямому пути, чтобы в бандл приложения не попадал
 * тестовый код.
 */

export type { components, operations, paths } from './contract';
export {
  buildRealtimeSocketUrl,
  createApiClient,
  PROJECTION_PAGE_SIZE,
  SYNC_PULL_PAGE_LIMIT,
  WorkspacePageLimitError,
  type ApiClient,
  type ApiClientOptions,
  type GetNoteContentInput,
  type ListNoteOccurrencesInput,
  type PushSyncCommandsInput,
  type Sleep,
} from './client';
export {
  authPaths,
  invitationPaths,
  noteContentPath,
  occurrencePaths,
  pageQuery,
  projectionPaths,
  realtimeTicketPath,
  syncPaths,
  versionQuery,
} from './endpoints';
export type { OccurrenceRangeQuery, PageQuery } from './endpoints';
export {
  ApiError,
  isProblemCode,
  parseProblemResponse,
  PROBLEM_CODES,
  readEtag,
  realtimeTicketAction,
  type ApiErrorKind,
  type ClientProblemCode,
  type ProblemCode,
  type ProblemCodeValue,
  type ProblemErrorInput,
  type ProblemResponse,
  type RealtimeTicketAction,
} from './errors';
export {
  redactTicket,
  redactTicketUrl,
  REDACTED_TICKET,
  TICKET_PATTERN,
} from './redaction';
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
export {
  isRestorableLifecycle,
  RESTORABLE_LIFECYCLE,
  type RestorableLifecycle,
} from './workspaceLifecycle';
export type {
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
  GetWorkspaceInput,
  Invitation,
  InvitationPage,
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
  Occurrence,
  OccurrenceListPage,
  OccurrenceMutableFields,
  PasswordAuthInput,
  ProblemDocument,
  PullSyncChangesInput,
  RealtimeTicketBody,
  Recurrence,
  RefreshTokenInput,
  RemoveWorkspaceMemberInput,
  RemoveWorkspaceMemberResult,
  RevokeWorkspaceInvitationInput,
  RevokeWorkspaceInvitationResult,
  Schedule,
  ScheduleValue,
  SyncChange,
  SyncChangeKind,
  SyncCommand,
  SyncCommandResult,
  SyncPullPage,
  SyncPushResult,
  ValidatedRealtimeTicket,
  Workspace,
  WorkspaceDeleteInput,
  WorkspaceInvitationsResult,
  WorkspaceList,
  WorkspaceListResult,
  WorkspaceMember,
  WorkspaceMembersPage,
  WorkspaceMembersResult,
  WorkspacePage,
  WorkspaceRestoreInput,
  WorkspaceResult,
  WorkspaceUpdateInput,
} from './types';

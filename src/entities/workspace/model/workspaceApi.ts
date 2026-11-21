/**
 * Сборка онлайн-клиента workspace-операций (E8-S1, AC5, AC6; AD-36, AD-48, AD-50).
 *
 * Почему отдельная сборка, а не `createApiClient` по месту в хуке. Клиент
 * workspace-операций обязан получать `getEpoch` и не должен получать ничего
 * лишнего: сегодня `usePersonalWorkspace` собирает свой клиент без поколения, а
 * движку проекции оно не нужно — он сверяет epoch сам. Здесь ровно один клиент
 * для списка и создания, и поколение в нём есть, поэтому ответ, пришедший после
 * выхода или входа другим аккаунтом, отбрасывается до разбора (AC6).
 *
 * Предел прохода приходит **отсюда**: `PROJECTION_MAX_PAGES` объявлен в
 * `shared/lib/sync/projection.ts`, который сам импортирует `shared/api`, поэтому
 * клиент не может его импортировать без цикла. Число по-прежнему одно и то же —
 * то, что объявлено движком проекции (NFR5: второго литерала «1000» нет).
 *
 * Чего здесь нет: кэша клиента и повторных попыток. Клиент создаётся на
 * монтирование среза и не хранит ответов (AD-51); автоматического повтора
 * `POST` нет вовсе (AD-48).
 */

import {
  createApiClient,
  createFetchTransport,
  type AcceptInvitationInput,
  type AcceptInvitationResult,
  type ApiClient,
  type CreateInvitationInput,
  type CreateInvitationResult,
  type CreateWorkspaceInput,
  type CreateWorkspaceResult,
  type HttpTransport,
  type RemoveWorkspaceMemberInput,
  type RemoveWorkspaceMemberResult,
  type RevokeWorkspaceInvitationInput,
  type RevokeWorkspaceInvitationResult,
  type WorkspaceDeleteInput,
  type WorkspaceInvitationsResult,
  type WorkspaceListResult,
  type WorkspaceMembersResult,
  type WorkspaceRestoreInput,
  type WorkspaceResult,
  type WorkspaceUpdateInput,
} from '@/shared/api';
import { PROJECTION_MAX_PAGES } from '@/shared/lib/sync';

/**
 * Доступ к сессии, нужный онлайн-операциям.
 *
 * Структурный тип, а не импорт `entities/session`: срезы одного слоя не
 * импортируют друг друга (AD-50), а страница передаёт объект аргументом —
 * `sessionAuth` подходит сюда по форме, без приведения типов.
 */
export interface WorkspaceSessionAuth {
  /** Access-токен; спрашивается в момент запроса, не копируется. */
  getAccessToken(): string | null;
  /** Один single-flight refresh на `401` (AD-36). */
  refreshAccess(): Promise<void>;
  /** Поколение сессии: ответ прошлой сессии не применяется. */
  getEpoch(): number;
}

/** Вход сборки: сессия и точки подмены для тестов (AD-45). */
export interface WorkspaceApiOptions {
  readonly auth: WorkspaceSessionAuth;
  /** Транспорт; по умолчанию — `fetch` (AD-45). */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
}

/** Две онлайн-операции среза: прочитать список целиком и создать `SHARED`. */
export interface WorkspaceOperations {
  /** Все страницы `GET /workspaces` до `nextCursor: null` (AC1). */
  listWorkspaces(): Promise<WorkspaceListResult>;
  /** Один `POST /workspaces` с ключом идемпотентности (AC3, AC4). */
  createWorkspace(input: CreateWorkspaceInput): Promise<CreateWorkspaceResult>;
}

/**
 * Операции жизненного цикла одной области (E8-S2, AC1–AC6; AD-11, AD-48).
 *
 * Отдельная группа, а не расширение списка: у неё другой вход (идентификатор и
 * версия одной области) и другой потребитель — экран настроек. Ни одна из
 * четырёх не ставится в очередь и не повторяется автоматически.
 */
export interface WorkspaceLifecycleOperations {
  /** `GET /workspaces/{id}` — единственный источник `lifecycle`/`version` (AC6). */
  getWorkspace(workspaceId: string): Promise<WorkspaceResult>;
  /** `PATCH` с merge-patch-телом `{name, version}` (AC1). */
  renameWorkspace(input: WorkspaceUpdateInput): Promise<WorkspaceResult>;
  /** `DELETE` с обязательным `?version=` (AC3). */
  deleteWorkspace(input: WorkspaceDeleteInput): Promise<WorkspaceResult>;
  /** `POST /restore` с `{version}` и ключом намерения (AC5). */
  restoreWorkspace(input: WorkspaceRestoreInput): Promise<WorkspaceResult>;
}

/**
 * Операции с участниками общей области (E8-S3, AC1, AC3; AD-18, AD-48).
 *
 * Отдельная группа по той же причине, что и жизненный цикл: другой вход
 * (область и `userId` строки) и другой потребитель — секция участников на экране
 * настроек. Ни одна из двух не ставится в очередь, не повторяется автоматически
 * и не получает ключ идемпотентности: контракт объявляет его только там, где он
 * есть, а у `GET`/`DELETE` участников его нет.
 */
export interface WorkspaceMemberOperations {
  /** `GET /workspaces/{id}/members` — ровно `{ items }`, без пагинации (AC1). */
  listMembers(workspaceId: string): Promise<WorkspaceMembersResult>;
  /** `DELETE /workspaces/{id}/members/{userId}` без тела и без ключа (AC3). */
  removeMember(input: RemoveWorkspaceMemberInput): Promise<RemoveWorkspaceMemberResult>;
}

/**
 * Клиент `shared/api` с поколением сессии (AC6).
 *
 * `getEpoch` передаётся функцией, а не значением: поколение читается в момент
 * ответа, поэтому смена сессии посреди запроса видна без пересоздания клиента.
 */
export function createWorkspaceApiClient(options: WorkspaceApiOptions): ApiClient {
  const { auth } = options;

  return createApiClient({
    transport: options.transport ?? createFetchTransport(),
    apiOrigin: options.apiOrigin,
    getAccessToken: () => auth.getAccessToken(),
    onUnauthorized: () => auth.refreshAccess(),
    getEpoch: () => auth.getEpoch(),
  });
}

/**
 * Операции среза: клиент плюс единственное место, где назван предел прохода.
 *
 * Своего повтора здесь нет: повтор `POST` — жест пользователя с тем же ключом и
 * телом (AD-48, AC4), а `GET` повторяет сам клиент по своей политике.
 */
export function createWorkspaceOperations(
  options: WorkspaceApiOptions,
): WorkspaceOperations {
  const client = createWorkspaceApiClient(options);

  return {
    listWorkspaces: () => client.listAllWorkspaces({ maxPages: PROJECTION_MAX_PAGES }),
    createWorkspace: (input) => client.createWorkspace(input),
  };
}

/**
 * Операции жизненного цикла: тот же клиент, другая дверь (E8-S2, AC6).
 *
 * Клиент собирается здесь, а не в хуке: только срез знает, что поколение
 * сессии обязательно, а `shared/api` не знает про сессию вовсе.
 */
export function createWorkspaceLifecycleOperations(
  options: WorkspaceApiOptions,
): WorkspaceLifecycleOperations {
  const client = createWorkspaceApiClient(options);

  return {
    getWorkspace: (workspaceId) => client.getWorkspace({ workspaceId }),
    renameWorkspace: (input) => client.updateWorkspace(input),
    deleteWorkspace: (input) => client.deleteWorkspace(input),
    restoreWorkspace: (input) => client.restoreWorkspace(input),
  };
}

/**
 * Операции участников: тот же клиент, третья дверь (E8-S3, AC1, AC3).
 *
 * Клиент собирается здесь, а не в хуке: только срез знает, что поколение сессии
 * обязательно, а `shared/api` не знает про сессию вовсе (AD-50). Своего повтора
 * здесь нет: `DELETE` пользователь повторяет жестом, а `GET` повторяет клиент по
 * своей политике, и только он.
 */
export function createWorkspaceMemberOperations(
  options: WorkspaceApiOptions,
): WorkspaceMemberOperations {
  const client = createWorkspaceApiClient(options);

  return {
    listMembers: (workspaceId) => client.listWorkspaceMembers({ workspaceId }),
    removeMember: (input) => client.removeWorkspaceMember(input),
  };
}

/**
 * Операции с приглашениями общей области (E8-S4, AC2, AC5, AC6; AD-13, AD-18,
 * AD-48, AD-51).
 *
 * Отдельная группа по той же причине, что и предыдущие две: другой вход (область,
 * email или `invitationId` строки) и другой потребитель — секция приглашений на
 * экране настроек. Ни одна из трёх не ставится в очередь и не повторяется
 * автоматически. Ключ идемпотентности передаёт вызывающий срез: он принадлежит
 * намерению, и клиент не имеет права генерировать его «на попытку».
 */
export interface WorkspaceInvitationOperations {
  /** `GET /workspaces/{id}/invitations` — ровно `{ items }`, без пагинации (AC5). */
  listInvitations(workspaceId: string): Promise<WorkspaceInvitationsResult>;
  /** `POST /workspaces/{id}/invitations` с `{email}` и ключом (AC2, AC3). */
  createInvitation(input: CreateInvitationInput): Promise<CreateInvitationResult>;
  /** `DELETE /workspaces/{id}/invitations/{invitationId}` без тела и без ключа (AC6). */
  revokeInvitation(
    input: RevokeWorkspaceInvitationInput,
  ): Promise<RevokeWorkspaceInvitationResult>;
}

/**
 * Операции приглашений: тот же клиент, четвёртая дверь (E8-S4, AC2, AC5, AC6).
 *
 * Клиент собирается здесь, а не в хуке: только срез знает, что поколение сессии
 * обязательно, а `shared/api` не знает про сессию вовсе (AD-50). Своего повтора
 * здесь нет: `POST`/`DELETE` пользователь повторяет жестом с тем же ключом и телом,
 * а `GET` повторяет клиент по своей политике, и только он.
 */
export function createWorkspaceInvitationOperations(
  options: WorkspaceApiOptions,
): WorkspaceInvitationOperations {
  const client = createWorkspaceApiClient(options);

  return {
    listInvitations: (workspaceId) => client.listWorkspaceInvitations({ workspaceId }),
    createInvitation: (input) => client.createWorkspaceInvitation(input),
    revokeInvitation: (input) => client.revokeWorkspaceInvitation(input),
  };
}

/**
 * Приём приглашения (E8-S5, AC3; AD-13, AD-18, AD-36, AD-48).
 *
 * Отдельная группа, а не метод в списке приглашений: другой вход (секрет
 * приглашения, а не область и адрес) и другой потребитель — экран приёма. Ключа
 * идемпотентности у операции нет: контракт его не объявляет, а идентичность
 * операции — сам секрет, который уходит только телом.
 *
 * Поколение сессии обязательно: клиент собирается здесь, потому что только срез
 * знает, что ответ мёртвой сессии не применяется (AD-36, AD-50).
 */
export interface WorkspaceInvitationAcceptOperations {
  /** `POST /invitations/accept` — ровно одно поле в теле, ответ `200` (AC3). */
  acceptInvitation(input: AcceptInvitationInput): Promise<AcceptInvitationResult>;
}

/** Приём приглашения: тот же клиент, пятая дверь (E8-S5, AC3). */
export function createInvitationAcceptOperations(
  options: WorkspaceApiOptions,
): WorkspaceInvitationAcceptOperations {
  const client = createWorkspaceApiClient(options);

  return {
    acceptInvitation: (input) => client.acceptInvitation(input),
  };
}

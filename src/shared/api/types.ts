/**
 * Локальные типы `shared/api` **поверх** сгенерированного контракта (AC1).
 *
 * Ни одно поле здесь не переписано руками: `NoteContentBody` — это ровно
 * `components['schemas']['NoteContent']`, а `ProblemDocument` — ровно
 * `components['schemas']['Problem']`. Если контракт изменится, изменится и тип;
 * если бы здесь лежала копия полей, она пережила бы изменение контракта и
 * разошлась бы с ним молча.
 *
 * Надстройка, которая действительно нужна клиенту, — результат `getNoteContent`:
 * контракт различает `200` и `304` статусом, а вызывающему удобнее различать их
 * значением, потому что `304` не несёт тела и разбирать его нечем (AD-54).
 */

import type { components, operations } from './contract';

/** Тело `200` ответа `GET /notes/{noteId}/content`. */
export type NoteContentBody = components['schemas']['NoteContent'];

/** Пара токенов `register`/`login`/`refresh` (E2-S2, AD-36). */
export type AuthTokenPair = components['schemas']['TokenPair'];

/** `GET /me` — принципал сессии (E2-S2, AD-36). */
export type AuthUser = components['schemas']['User'];

/**
 * Workspace из `GET /workspaces` (E2-S3, AC1).
 *
 * Ровно схема контракта: `kind` и `lifecycle` не переписаны локальными
 * объединениями, иначе выбор «личного» workspace перестал бы сверяться с
 * контрактом, а незнакомое значение enum пришлось бы подменять (AD-38).
 */
export type Workspace = components['schemas']['Workspace'];

/**
 * Метаданные заметки из `GET /workspaces/{id}/notes` (E2-S3, AC2, AC4).
 *
 * Контента и заголовка здесь нет по контракту (AD-47): `title` появляется
 * только после скачивания Y.Doc контентным слоем (E2-S4).
 */
export type NoteMetadata = components['schemas']['Note'];

/** Страница `GET /workspaces`: элементы плюс курсор следующей (AC1). */
export interface WorkspacePage {
  readonly items: readonly Workspace[];
  /** `null` — страниц больше нет. */
  readonly nextCursor: string | null;
}

/** Страница `GET /workspaces/{id}/notes` (AC2). */
export interface NoteMetadataPage {
  readonly items: readonly NoteMetadata[];
  /** `null` — страниц больше нет. */
  readonly nextCursor: string | null;
}

/** Вход `listWorkspaces`: только пагинация и отмена (AC1). */
export interface ListWorkspacesInput {
  /** Курсор предыдущей страницы; `null`/`undefined` — первая. */
  readonly cursor?: string | null;
  /** Размер страницы; по умолчанию — `PROJECTION_PAGE_SIZE`. */
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/** Вход `listNotes`: workspace, пагинация и отмена (AC2). */
export interface ListNotesMetadataInput extends ListWorkspacesInput {
  readonly workspaceId: string;
}

/**
 * Вход `createWorkspace` (E8-S1, AC3, AC4; AD-48).
 *
 * Три поля, и все три обязательны, потому что каждое принадлежит намерению, а
 * не попытке:
 * - `id` — ULID, сгенерированный клиентом **один раз** (`CreateWorkspaceRequest`
 *   контракта: `additionalProperties: false`, других полей в теле нет);
 * - `name` — 1…120 символов как есть: клиент не обрезает и не нормализует;
 * - `idempotencyKey` — тот же ключ на повтор того же намерения. Ключ — вход, а
 *   не внутреннее состояние клиента: клиент не хранит его и не переиспользует
 *   между вызовами, иначе повтор стал бы другой операцией.
 */
export interface CreateWorkspaceInput {
  /** ULID клиента; в теле уходит как `id`. */
  readonly id: string;
  /** Имя области как ввёл пользователь: 1…120, без обрезки. */
  readonly name: string;
  /** `Idempotency-Key` (16…128 по контракту); один на намерение. */
  readonly idempotencyKey: string;
  readonly signal?: AbortSignal;
}

/**
 * Результат `createWorkspace` (E8-S1, AC6; AD-36).
 *
 * Ветка `applied: false` — ответ пришёл после смены поколения сессии: он не
 * разобран и не отдан вызывающему ни успехом, ни ошибкой. Ветка `applied: true`
 * несёт `Workspace` из `201` контракта.
 */
export type CreateWorkspaceResult =
  | { readonly applied: false }
  | { readonly applied: true; readonly workspace: Workspace };

/**
 * Вход `listAllWorkspaces` — полный проход по страницам (E8-S1, AC1).
 *
 * `maxPages` обязателен намеренно: предел прохода объявлен один раз в
 * `PROJECTION_MAX_PAGES` (`shared/lib/sync/projection.ts`), а `shared/api` не
 * может его импортировать — `shared/lib/sync` сам импортирует `shared/api`, и
 * получился бы цикл. Поэтому число передаёт вызывающий срез, а клиент не
 * заводит второго литерала «1000» (NFR5).
 */
export interface ListAllWorkspacesInput {
  /** Размер страницы; по умолчанию — `PROJECTION_PAGE_SIZE`. */
  readonly pageSize?: number;
  /** Предел прохода; в приложении — `PROJECTION_MAX_PAGES`. */
  readonly maxPages: number;
  readonly signal?: AbortSignal;
}

/**
 * Прочитанный список workspace'ов (E8-S1, AC1).
 *
 * `items` — все страницы в порядке сервера и без дубликатов `id`; `pages` —
 * число запросов, которое понадобилось. Ни того, ни другого клиент не хранит:
 * список живёт в состоянии экрана и перечитывается заново (AD-51).
 */
export interface WorkspaceList {
  readonly items: readonly Workspace[];
  readonly pages: number;
}

/**
 * Результат `listAllWorkspaces` (E8-S1, AC6; AD-36).
 *
 * `applied: false` — поколение сессии сменилось посреди прохода: прочитанное не
 * отдаётся, потому что оно принадлежит мёртвой сессии.
 */
export type WorkspaceListResult =
  | { readonly applied: false }
  | { readonly applied: true; readonly list: WorkspaceList };

/**
 * Вход `getWorkspace` (E8-S2, AC6).
 *
 * Кроме идентификатора — только отмена: у `GET /workspaces/{id}` нет ни query,
 * ни тела, а версия и `lifecycle` приходят ответом, а не параметром.
 */
export interface GetWorkspaceInput {
  readonly workspaceId: string;
  readonly signal?: AbortSignal;
}

/**
 * Вход `updateWorkspace` — `PATCH /workspaces/{id}` (E8-S2, AC1; AD-48).
 *
 * `name` и `version` — ровно те два поля, которые требует merge-patch контракта
 * (`additionalProperties: false`): тело собирается из них, и ни одного другого
 * поля в нём не появляется. `version` — из подтверждённого `Workspace`, а не
 * «последняя известная на глаз»: устаревшая версия и есть `409 CONFLICT`,
 * который показывается, а не обходится.
 */
export interface WorkspaceUpdateInput {
  readonly workspaceId: string;
  /** Новое имя как ввёл пользователь: 1…120, без обрезки и нормализации. */
  readonly name: string;
  /** Версия подтверждённого `Workspace`; обязательна по контракту. */
  readonly version: number;
  readonly signal?: AbortSignal;
}

/**
 * Вход `deleteWorkspace` — `DELETE /workspaces/{id}?version=` (E8-S2, AC3).
 *
 * `version` — обязательный query-параметр контракта. Клиент не «повышает» его
 * сам: удаление начинается только против версии, которую пользователь видел.
 */
export interface WorkspaceDeleteInput {
  readonly workspaceId: string;
  /** Версия подтверждённого `Workspace`; обязательна по контракту. */
  readonly version: number;
  readonly signal?: AbortSignal;
}

/**
 * Вход `restoreWorkspace` — `POST /workspaces/{id}/restore` (E8-S2, AC5; AD-48).
 *
 * `idempotencyKey` — вход, а не внутреннее состояние клиента: ключ принадлежит
 * намерению, и повтор после сетевого отказа обязан уйти с тем же ключом и тем же
 * телом. Клиент его не генерирует и не переиспользует между вызовами.
 */
export interface WorkspaceRestoreInput {
  readonly workspaceId: string;
  /** Версия `TOMBSTONED`-области из `GET /workspaces/{id}`. */
  readonly version: number;
  /** `Idempotency-Key` (16…128 по контракту); один на намерение. */
  readonly idempotencyKey: string;
  readonly signal?: AbortSignal;
}

/**
 * Результат одной операции над workspace (E8-S2, AC1, AC3, AC5, AC6; AD-36).
 *
 * Ветка `applied: false` — ответ пришёл после смены поколения сессии: он не
 * разобран и не отдан вызывающему ни успехом, ни ошибкой. Ветка `applied: true`
 * несёт `Workspace` из ответа: `200` (чтение, `PATCH`, restore) или `202`
 * (`DELETE`, где `lifecycle` в теле — `DELETING`).
 */
export type WorkspaceResult =
  | { readonly applied: false }
  | { readonly applied: true; readonly workspace: Workspace };

/**
 * Участник общей области из `GET /workspaces/{id}/members` (E8-S3, AC1).
 *
 * Ровно `components['schemas']['WorkspaceMember']` контракта 1.1.0: `workspaceId`,
 * `userId`, `email`, `role`, `joinedAt` и ничего другого (`additionalProperties:
 * false`). Локальной копии полей нет — иначе она пережила бы изменение
 * контракта и разошлась бы с ним молча (AD-15).
 *
 * `userId` — идентификатор действия и ключ строки, но не текст: показываются
 * `email`, `role` и `joinedAt`. `email` не логируется нигде (AD-39).
 */
export type WorkspaceMember = components['schemas']['WorkspaceMember'];

/**
 * Ответ `GET /workspaces/{id}/members` — ровно `{ items }` (E8-S3, AC1).
 *
 * Пагинации у операции нет: контракт не объявляет ни `limit`, ни `cursor`, ни
 * `nextCursor` (`openapi.yaml:351–372`), поэтому «страница участников» — это
 * весь список, а не первый его кусок. Второй запрос за продолжением не
 * выполняется: продолжения не существует.
 */
export interface WorkspaceMembersPage {
  readonly items: readonly WorkspaceMember[];
}

/** Вход `listWorkspaceMembers`: область и отмена (E8-S3, AC1). */
export interface ListWorkspaceMembersInput {
  readonly workspaceId: string;
  readonly signal?: AbortSignal;
}

/**
 * Результат `listWorkspaceMembers` (E8-S3, AC1, AC6; AD-36).
 *
 * `applied: false` — ответ пришёл после смены поколения сессии: он не разобран и
 * не отдан вызывающему ни списком, ни ошибкой (тот же приём, что у workspace-
 * операций E8-S2).
 */
export type WorkspaceMembersResult =
  | { readonly applied: false }
  | { readonly applied: true; readonly page: WorkspaceMembersPage };

/**
 * Вход `removeWorkspaceMember` — `DELETE /workspaces/{id}/members/{userId}`
 * (E8-S3, AC3; AD-48).
 *
 * Ни тела, ни ключа идемпотентности: контракт объявляет только `204` и коды
 * отказа, а `Idempotency-Key` для этой операции не описан. `version` тоже нет —
 * удаление участника не двигает метаданные области.
 */
export interface RemoveWorkspaceMemberInput {
  readonly workspaceId: string;
  /** Кого убираем: `WorkspaceMember.userId`, а не email (AD-39). */
  readonly userId: string;
  readonly signal?: AbortSignal;
}

/**
 * Результат `removeWorkspaceMember` (E8-S3, AC3; AD-36).
 *
 * `204` не несёт тела, поэтому успех — это факт `applied: true`, а не разобранный
 * объект: список после успеха перечитывается запросом (AD-51).
 */
export type RemoveWorkspaceMemberResult =
  | { readonly applied: false }
  | { readonly applied: true };

/**
 * Приглашение общей области из контракта 1.1.0 (E8-S4, AC2, AC5).
 *
 * Ровно `components['schemas']['Invitation']` (`openapi.yaml:1089–1099`): `id`,
 * `workspaceId`, `email`, `status`, `expiresAt`, `createdAt` и ничего другого
 * (`additionalProperties: false`). Локальной копии полей нет — иначе она пережила
 * бы изменение контракта и разошлась бы с ним молча (AD-15).
 *
 * **Токена здесь нет и не будет.** Контракт говорит дословно: «The response never
 * contains the raw claim token». Поэтому тип не содержит поля с секретом, клиент
 * не восстанавливает его из `id` и не собирает из него ссылку (AD-13, AC7).
 *
 * `status` — строка enum контракта, но разбор её не сверяет: незнакомое значение
 * обязано доехать до модели, которая ответит `Unsupported` (AD-38), а не быть
 * отвергнутым вместе со всей страницей.
 */
export type Invitation = components['schemas']['Invitation'];

/**
 * Ответ `GET /workspaces/{id}/invitations` — ровно `{ items }` (E8-S4, AC5).
 *
 * Пагинации у операции нет: контракт не объявляет ни `limit`, ни `cursor`, ни
 * `nextCursor` (`openapi.yaml:402–413`), поэтому «страница приглашений» — это весь
 * список. Второй запрос за продолжением не выполняется: продолжения нет.
 */
export interface InvitationPage {
  readonly items: readonly Invitation[];
}

/**
 * Вход `createWorkspaceInvitation` — `POST …/invitations` (E8-S4, AC2, AC3; AD-48).
 *
 * Ровно три поля, и каждое принадлежит намерению, а не попытке:
 * - `email` — как ввёл пользователь: 1…320, печатный ASCII, один `@`. Клиент не
 *   приводит регистр, не переписывает `+` и точки и не обрезает края: канонизация
 *   (`ASCII lower`) объявлена серверной, а обрезанное значение — другой email;
 * - `idempotencyKey` — `Idempotency-Key` (16…128 по контракту), один на намерение
 *   «пригласить этот email в эту область». Клиент его не генерирует и не
 *   переиспользует между вызовами, иначе повтор стал бы другой операцией;
 * - `workspaceId` — область из маршрута.
 *
 * Других полей в теле нет: `additionalProperties: false` у requestBody.
 */
export interface CreateInvitationInput {
  readonly workspaceId: string;
  /** Email как введён; нормализации нет. */
  readonly email: string;
  /** `Idempotency-Key` (16…128); тот же на повтор того же намерения. */
  readonly idempotencyKey: string;
  readonly signal?: AbortSignal;
}

/**
 * Результат `createWorkspaceInvitation` (E8-S4, AC2, AC3; AD-36).
 *
 * `applied: false` — ответ пришёл после смены поколения сессии: он не разобран и
 * не отдан вызывающему ни успехом, ни ошибкой. `applied: true` несёт `Invitation`
 * из `201` контракта — без токена, которого в ответе нет.
 */
export type CreateInvitationResult =
  | { readonly applied: false }
  | { readonly applied: true; readonly invitation: Invitation };

/** Вход `listWorkspaceInvitations`: область и отмена (E8-S4, AC5). */
export interface ListWorkspaceInvitationsInput {
  readonly workspaceId: string;
  readonly signal?: AbortSignal;
}

/**
 * Результат `listWorkspaceInvitations` (E8-S4, AC5; AD-36).
 *
 * `applied: false` — поколение сессии сменилось: прочитанное не отдаётся, потому
 * что оно принадлежит мёртвой сессии (тот же приём, что у участников E8-S3).
 */
export type WorkspaceInvitationsResult =
  | { readonly applied: false }
  | { readonly applied: true; readonly page: InvitationPage };

/**
 * Вход `revokeWorkspaceInvitation` — `DELETE …/invitations/{id}` (E8-S4, AC6; AD-48).
 *
 * Ни тела, ни ключа идемпотентности: контракт объявляет только `204` и коды
 * отказа, а `Idempotency-Key` для этой операции не описан (`openapi.yaml:460–474`).
 * `email` здесь нет намеренно: ключ строки — `invitationId`, а почта — данные
 * строки, которые не должны попадать ни в запрос, ни в лог (AD-39).
 */
export interface RevokeWorkspaceInvitationInput {
  readonly workspaceId: string;
  /** `Invitation.id`, а не email (AD-39). */
  readonly invitationId: string;
  readonly signal?: AbortSignal;
}

/**
 * Результат `revokeWorkspaceInvitation` (E8-S4, AC6; AD-36).
 *
 * `204` не несёт тела и означает «revoked or already inactive»: успех — это факт
 * `applied: true`, а не разобранный объект. Список после успеха перечитывается
 * запросом, а не патчится локально (AD-51).
 */
export type RevokeWorkspaceInvitationResult =
  | { readonly applied: false }
  | { readonly applied: true };

/**
 * Вход `acceptInvitation` — `POST /invitations/accept` (E8-S5, AC3, AC6; AD-13,
 * AD-48).
 *
 * Ровно одно поле и ни одного «на всякий случай»:
 * - `token` — строка 32…512 из контракта (`openapi.yaml:489`). Она приходит из
 *   deep link или из поля ввода и уходит **только телом**: ни в URL, ни в query,
 *   ни в заголовки она не попадает. Нормализации нет — значение передаётся как
 *   пришло;
 * - `signal` — отмена запроса экраном.
 *
 * `Idempotency-Key` здесь нет и не появится: контракт его для этой операции не
 * объявляет, а идентичность операции — сам токен. `email` тоже нет: клиент не
 * подставляет адрес из сессии и не решает за сервер, совпадает ли он с адресом
 * приглашения (AD-13).
 */
export interface AcceptInvitationInput {
  readonly token: string;
  readonly signal?: AbortSignal;
}

/**
 * Результат `acceptInvitation` (E8-S5, AC3; AD-36, AD-51).
 *
 * `applied: false` — ответ пришёл после смены поколения сессии: он не разобран и
 * не отдан вызывающему ни успехом, ни ошибкой. `applied: true` несёт `Workspace`
 * из `200` — ту область, в которую пригласили; она используется только для
 * показа и никуда не кешируется (AD-51).
 */
export type AcceptInvitationResult =
  | { readonly applied: false }
  | { readonly applied: true; readonly workspace: Workspace };


/**
 * Тело `POST /auth/register` и `POST /auth/login` (E2-S2, AD-13).
 *
 * Локальный алиас поверх схемы контракта: пароль — транспортный вход, а не
 * поле проекции, поэтому хранить его где-либо, кроме тела запроса, нельзя.
 */
export interface PasswordAuthInput {
  readonly email: string;
  readonly password: string;
}

/**
 * Тело `POST /auth/refresh` (E2-S2, AD-12).
 *
 * `requestId` — ULID из `shared/lib/core/ulid`: сервер принимает повтор с тем же
 * `requestId` и тем же refresh-токеном только внутри 30-секундного окна.
 */
export interface RefreshTokenInput {
  readonly refreshToken: string;
  readonly requestId: string;
}

/** Документ `application/problem+json` как есть. */
export type ProblemDocument = components['schemas']['Problem'];

/**
 * Команда очереди намерения (E6-S3, AC1; AD-29).
 *
 * `SyncCommand` — `oneOf` из шести команд контракта 1.1.0 с дискриминатором
 * `type`. Алиас, а не локальная копия: клиент отправляет ровно ту команду,
 * которую сохранил S2, и разойтись с контрактом ей негде.
 */
export type SyncCommand = components['schemas']['SyncCommand'];

/**
 * Результат одной команды (E6-S3, AC2; AD-30).
 *
 * `APPLIED` / `CONFLICT` / `REJECTED` с дискриминатором `status`; у всех трёх
 * есть `duplicate`, и он терминален ровно как исходный результат.
 */
export type SyncCommandResult = components['schemas']['SyncCommandResult'];

/**
 * Тело `200` ответа `POST /sync/push` — `{ results }` (E6-S3, AC2).
 *
 * Тип берётся из операции, а не пишется руками: у ответа нет именованной схемы
 * в контракте, и локальная копия поля `results` пережила бы изменение контракта.
 * Длина и порядок результатов не типизируются (это рантайм-инвариант 1:1) —
 * проверку делает движок и отвечает `INVALID_SYNC_RESULT`.
 */
export type SyncPushResult =
  operations['pushSyncCommands']['responses'][200]['content']['application/json'];

/**
 * Страница change feed `GET /sync/pull` (E6-S4, AC1; AD-7, AD-25, AD-30).
 *
 * Ровно схема контракта: `changes[]`, `nextCursor` (непустая строка), `hasMore`,
 * `snapshot`, `watermark` (непустая строка) и `authorizationGeneration` (целое
 * ≥ 1). Локальной копии полей нет: страница — то, что обязано быть применено
 * целиком и записано одной транзакцией, и разойтись с контрактом ей негде.
 */
export type SyncPullPage = components['schemas']['SyncPullPage'];

/**
 * Одно изменение страницы (E6-S4, AC4, AC6; AD-38).
 *
 * `oneOf` из восьми видов с дискриминатором `kind`. Неизвестный `kind` не
 * отбрасывается клиентом: он доезжает до движка, который отвечает типизированным
 * `Unsupported`, а не пропускает изменение молча.
 */
export type SyncChange = components['schemas']['SyncChange'];

/**
 * Вид изменения из контракта 1.1.0 (E6-S4, AC6).
 *
 * Не отдельный enum, а `kind` самого объединения: если контракт добавит вид,
 * изменится и этот тип, и `switch` движка перестанет покрывать все случаи —
 * вместо тихого пропуска появится ошибка компиляции.
 */
export type SyncChangeKind = SyncChange['kind'];

/**
 * Вход `pullSyncChanges` (E6-S4, AC1).
 *
 * `cursor` передаётся только для продолжения ленты: `null`/`undefined` — первый
 * запрос initial sync, и тогда параметра в URL нет вовсе. `limit` — размер
 * страницы из `SYNC_PULL_PAGE_LIMIT`; отсутствие — значение по умолчанию
 * клиента, а не сервера.
 */
export interface PullSyncChangesInput {
  /** Сохранённый курсор `sync_state`; `null`/`undefined` — initial sync. */
  readonly cursor?: string | null;
  /** Размер страницы; по умолчанию — `SYNC_PULL_PAGE_LIMIT`. */
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

/**
 * `MetadataConflict` из `CONFLICT`-результата (E6-S3, AC5; AD-31).
 *
 * `entityId`, `currentVersion` и `fields[]` с `path`/`base`/`local`/`remote`.
 * Хранится в `outbox.conflict_json` как есть, без пересборки: это ответ
 * сервера, а не наша структура.
 */
export type MetadataConflict = components['schemas']['MetadataConflict'];

/**
 * Расписание заметки из контракта 1.1.0 (E7-S1, AC5; AR6).
 *
 * Ровно `components['schemas']['Schedule']`: `id`, `noteId`, `generation`,
 * `startDate` (формат `date`), `timezone`, `recurrence`. Локальной копии полей
 * нет — иначе она пережила бы изменение контракта и разошлась бы с ним молча.
 * `startDate` остаётся строкой `YYYY-MM-DD`: это календарный день серии, а не
 * инстант (AD-40), и разбирать его в дату клиент не имеет права (AD-14).
 */
export type Schedule = components['schemas']['Schedule'];

/**
 * Значение расписания в командах и теле `PUT` (E7-S1; AD-21, AD-29).
 *
 * `PutScheduleValue` — расписание без `noteId` и `generation`: их владелец —
 * заметка и сервер. Локальное имя короче, но тип — контрактный: второй формы
 * расписания в клиенте не появляется (AR6).
 */
export type ScheduleValue = components['schemas']['PutScheduleValue'];

/**
 * Правило повторения из контракта 1.1.0 (E7-S1, AC5; AD-14, AD-40).
 *
 * `frequency`, `interval`, необязательные `weekdays` и `end`
 * (`{untilDate}` | `{count}` | `null`). Клиент это правило только валидирует по
 * форме (E7-S5) и хранит как пришло: даты повторения и `occurrence.id` считает
 * сервер, поэтому `interval`, `weekdays` и `end` здесь — данные, а не алгоритм.
 */
export type Recurrence = components['schemas']['Recurrence'];

/**
 * Occurrence — материализованная сервером дата серии (E7-S1, AC5; AD-14, AD-40).
 *
 * Ровно `components['schemas']['Occurrence']`. `localDate` — `YYYY-MM-DD` в
 * таймзоне серии, `id` — строка, собранная сервером, которую клиент хранит
 * дословно и никогда не собирает. `checklistState` необязателен по контракту:
 * он есть только у `CHECKLIST` + `RECURRING`, и это же условие определяет
 * авторитетность overlay (AD-20, AD-49).
 */
export type Occurrence = components['schemas']['Occurrence'];

/**
 * Ответ `GET /notes/{noteId}/occurrences` (E7-S6, AC2; AD-14, AD-24).
 *
 * Ровно `{ items: Occurrence[] }` контракта (`openapi.yaml:686–697`): тела с
 * другим набором полей не бывает, поэтому локальная форма не заводится. Массив
 * читается как страница целиком: частично применённых дат не существует, как и
 * частично применённой страницы pull (AD-25).
 */
export interface OccurrenceListPage {
  readonly items: readonly Occurrence[];
}

/**
 * Поля occurrence, которые можно менять командой `PATCH_OCCURRENCE` (E7-S1; AD-49).
 *
 * `status` и `checklistState` — и только они. Тип берётся из контракта, поэтому
 * `PATCH_OCCURRENCE` не сможет унести поле, которого контракт не разрешает.
 */
export type OccurrenceMutableFields =
  components['schemas']['OccurrenceMutableFields'];

/**
 * Тело `201` ответа `POST /notes/{noteId}/realtime-ticket` (E3-S2, AC2).
 *
 * Ровно схема закреплённого контракта: `ticket` 43 символа, `websocketUrl`
 * `^wss://`, `protocol` — константа, `noteGeneration ≥ 1`, `expiresAt` — RFC 3339.
 * Локальной копии полей нет: контракт изменится — изменится и этот тип.
 */
export type RealtimeTicketBody = components['schemas']['RealtimeTicket'];

/**
 * Провалидированный тикет (AC2).
 *
 * Надстройка над схемой, а не копия: тип — пересечение с контрактным телом.
 * Единственное добавленное поле — `expiresAtMs`: разобранное `expiresAt`,
 * чтобы вызывающий проверял возраст тикета числом, а не разбирал RFC 3339
 * второй раз и не зависел от `Date.parse` в рантайме.
 */
export type ValidatedRealtimeTicket = RealtimeTicketBody & {
  /** `expiresAt` в миллисекундах эпохи (UTC). */
  readonly expiresAtMs: number;
};

/** Вход `createRealtimeTicket`: заметка и отмена (AC1). */
export interface CreateRealtimeTicketInput {
  readonly noteId: string;
  readonly signal?: AbortSignal;
}

/**
 * Результат `createRealtimeTicket` (AC2, AC3, AC8).
 *
 * Ветка `applied: false` — ответ пришёл после смены `epoch` сессии: тикет
 * отброшен и движку не отдаётся (AD-36). Ветка `applied: true` несёт тикет и
 * готовый URL сокета — единственную строку, которую можно передать `WebSocket`.
 */
export type CreateRealtimeTicketResult =
  | { readonly applied: false }
  | {
      readonly applied: true;
      /** Провалидированный ответ `201`. */
      readonly ticket: ValidatedRealtimeTicket;
      /** `websocketUrl` из ответа плюс ровно один query-параметр `ticket`. */
      readonly socketUrl: string;
    };

/**
 * Результат `GET /notes/{noteId}/content` (AC7).
 *
 * `etag` есть в обеих ветках: `304` обязан вернуть валидатор, иначе вызывающий
 * не сможет повторить условный запрос. Ветка `notModified` не несёт тела — его
 * на `304` нет по контракту.
 */
export type NoteContentResponse =
  | {
      readonly kind: 'notModified';
      readonly etag: string;
    }
  | {
      readonly kind: 'content';
      readonly etag: string;
      readonly body: NoteContentBody;
    };

/*
 * Контракт 2.0.0: edit lease, сохранённая версия и барьер первой версии
 * (S1 закрепляет типы; сетевые вызовы добавляют S2–S4/S6).
 */

/** `EditLease` — выданное сервером право записи (AD-56). */
export type EditLease = components['schemas']['EditLease'];

/** Тело `POST /v2/notes/{noteId}/lease/acquire`. */
export type LeaseRequest = components['schemas']['LeaseRequest'];

/** Тело `POST /v2/notes/{noteId}/lease/renew`. */
export type RenewLeaseRequest = components['schemas']['RenewLeaseRequest'];

/** Тело `POST /v2/notes/{noteId}/lease/release`. */
export type ReleaseLeaseRequest = components['schemas']['ReleaseLeaseRequest'];

/** Ответ acquire: выданное право плюс признак идемпотентного повтора. */
export type LeaseGrantResult = components['schemas']['LeaseGrantResult'];

/** Ответ `GET /v2/notes/{noteId}/lease` — наблюдение (advisory, не право). */
export type LeaseObservation = components['schemas']['LeaseObservation'];

/** Тело `POST /v2/notes/{noteId}/first-saved-version` (барьер CREATING→READY). */
export type FirstSavedVersionRequest = components['schemas']['FirstSavedVersionRequest'];

/** Ответ `first-saved-version`: READY + атомарно выданное право создателя. */
export type FirstSavedVersionResult = components['schemas']['FirstSavedVersionResult'];

/** Вход `POST /v2/notes/{noteId}/first-saved-version` (барьер CREATING→READY). */
export interface SaveFirstNoteVersionInput {
  readonly noteId: string;
  readonly editSessionId: string;
  readonly requestId: string;
  /** Канонический base64 Yjs-апдейта текущего локального документа. */
  readonly update: string;
  readonly signal?: AbortSignal;
}

/** Тело `POST /v2/notes/{noteId}/content/save` (REST-путь контрактен, но приложение его не вызывает). */
export type SaveNoteContentRequest = components['schemas']['SaveNoteContentRequest'];

/** Ответ REST-сохранения контента. */
export type SaveContentResult = components['schemas']['SaveContentResult'];

/** Контекст права для schedule-команд в `POST /v2/sync/push` (вне тела команд). */
export type EditContext = components['schemas']['EditContext'];

/** Тело `POST /v2/workspaces/{workspaceId}/notes`. */
export type CreateNoteRequest = components['schemas']['CreateNoteRequest'];

/** Тело ответа `200`/`201` с note-scoped операциями. */
export type NoteBody = components['schemas']['Note'];

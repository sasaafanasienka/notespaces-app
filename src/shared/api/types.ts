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

import type { components } from './contract';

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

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

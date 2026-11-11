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

/**
 * Bootstrap-контент заметки: условный `GET`, применение, снапшот, заголовок —
 * AC3–AC6 (AD-26, AD-35, AD-43, AD-54).
 *
 * Здесь заканчивается «провод» и начинается контентный слой: байты update'а
 * применяются к нативному `Y.Doc` (AD-27), снапшот пишется одной транзакцией,
 * заголовок пересчитывается единственным писателем с дебаунсом 300 мс (AD-26).
 *
 * Что важно в порядке операций:
 * 1. сначала читается сохранённый ETag — из него собирается `If-None-Match`;
 * 2. `304` не читает тело и ничего не применяет: обновляется только
 *    `last_used_at` (AD-54);
 * 3. размер base64 проверяется **до** декодирования: ответ больше 512 KiB
 *    документа — это отказ, а не «попробуем декодировать»;
 * 4. `404`/`409` терминальны и помечают контент недоступным, снапшот не
 *    пишется (AD-38, AD-54); `429`/`503`/сеть не типизируются здесь вовсе —
 *    их уже повторил клиент `shared/api` (AC3, E2-S1);
 * 5. guard'ы схемы и generation выполняются до записи: несовпадение — отказ без
 *    «исправления» и без записи (AD-35, AD-43);
 * 6. снапшот пишется **до** планирования заголовка: заголовок — производная от
 *    уже сохранённого контента, и при падении в окне дебаунса он пересчитается
 *    при следующей загрузке (AC6).
 */

import * as Y from 'yjs';

import {
  ApiError,
  type GetNoteContentInput,
  type NoteContentBody,
  type NoteContentResponse,
  type ProblemCodeValue,
} from '../../api';
import { CONTENT_MAX_BASE64_CHARS, CONTENT_MAX_NOTE_BYTES } from '../../config';
import { openAppDatabase, writeSavedRevision, type Db, type SqlDriver } from '../storage';
import { enforceContentBudgetInTransaction } from './budget/eviction';
import { decodeBase64 } from './codec';
import { applyNoteContent } from './document';
import { readLocalNotePreview } from './snapshot/localPreview';
import {
  readSnapshot,
  readSnapshotMeta,
  touchSnapshot,
  writeSnapshot,
} from './snapshot/snapshotRepository';
import {
  clearContentUnavailable,
  markContentUnavailable,
  type NoteContentUnavailableReason,
} from './state';
import { countUnpublished } from './tail/tailRepository';
import { getTitleWriter, type TitleWriter } from './title/titleWriter';

/**
 * Отказ контентного слоя, который не является «сетевой ошибкой» (AD-38).
 *
 * `CONTENT_TOO_LARGE` — ответ превысил лимит контракта; `INVALID_CONTENT_BODY` —
 * тело `NoteContent` не той формы (а в tail-пути — сообщение `sync-v1` не несёт
 * апдейта). Обе ошибки терминальны для этого ответа и не
 * переводят заметку в «недоступно»: сервер жив, ответ просто неприменим.
 * Ошибки самого кодека (`Base64Error`) летят наружу как есть — у них свои коды
 * на каждое правило AC1.
 *
 * `MESSAGE_TOO_LARGE` и `TAIL_PERSIST_FAILED` приходят из tail-пути (E3-S4):
 * первый — апдейт/кадр не проходит лимиты 900 KiB/1 MiB и поэтому не
 * персистится и не отправляется (AC3), второй — `yjs_updates` не записала
 * строку, и вызывающий обязан знать, что правка не durable.
 *
 * `ACCESS_REVOKED` (E6-S5, AC2) — запись заметки отвергнута fence'ом: доступ к её
 * workspace отозван, и строка `yjs_updates` не должна появиться ни при каком
 * прогрессе. Код отдельный, а не `INVALID_CONTENT_BODY`: вызывающий обязан
 * показать «доступ отозван», а не «неверные байты».
 */
export type ContentErrorCode =
  | 'CONTENT_TOO_LARGE'
  | 'INVALID_CONTENT_BODY'
  | 'MESSAGE_TOO_LARGE'
  | 'TAIL_PERSIST_FAILED'
  | 'ACCESS_REVOKED';

/** Типизированный отказ контентного слоя. */
export class ContentError extends Error {
  readonly code: ContentErrorCode;
  readonly detail: string;

  constructor(code: ContentErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = 'ContentError';
    this.code = code;
    this.detail = detail;
  }
}

/** Узкая зависимость от HTTP-клиента: контентному слою нужен один метод. */
export interface NoteContentClient {
  getNoteContent(input: GetNoteContentInput): Promise<NoteContentResponse>;
}

/** Причина недоступности по статусу ответа; `null` — статус не терминальный. */
function toTerminalReason(status: number): 'NOT_FOUND' | 'CONFLICT' | null {
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';

  return null;
}

/** Результат одного условного запроса контента (AC3). */
export type NoteContentFetchResult =
  | { readonly kind: 'not-modified'; readonly etag: string; readonly preview?: string }
  | { readonly kind: 'content'; readonly etag: string; readonly body: NoteContentBody }
  | {
      readonly kind: 'unavailable';
      readonly reason: 'NOT_FOUND' | 'CONFLICT';
      /** Код проблемы из ответа; неизвестный код — `UNSUPPORTED` (AD-38). */
      readonly code: ProblemCodeValue;
      readonly status: number;
    };

/** Вход одного условного запроса. */
export interface FetchNoteContentInput {
  readonly client: NoteContentClient;
  readonly noteId: string;
  /** Сохранённый валидатор в strong-форме; `null`/`undefined` — без `If-None-Match`. */
  readonly etag?: string | null;
  readonly signal?: AbortSignal;
}

/**
 * Выполняет `GET /notes/{id}/content` и разбирает исход по смыслу.
 *
 * `429`/`503`/сетевые отказы не становятся «недоступностью»: они уходят
 * вызывающему как `ApiError` с `retryable: true`, потому что решение о повторе
 * уже принято клиентом (AC3: «`429`/`503` уходят в retry E2-S1»).
 */
export async function fetchNoteContent(
  input: FetchNoteContentInput,
): Promise<NoteContentFetchResult> {
  try {
    const response = await input.client.getNoteContent({
      noteId: input.noteId,
      etag: input.etag ?? null,
      signal: input.signal,
    });

    if (response.kind === 'notModified') {
      return { kind: 'not-modified', etag: response.etag };
    }

    return { kind: 'content', etag: response.etag, body: response.body };
  } catch (error) {
    if (error instanceof ApiError && error.status !== undefined) {
      const reason = toTerminalReason(error.status);

      if (reason !== null) {
        return {
          kind: 'unavailable',
          reason,
          code: error.code ?? 'UNSUPPORTED',
          status: error.status,
        };
      }
    }

    throw error;
  }
}

/**
 * Проверяет лимиты ответа и декодирует update (AC3, AC1).
 *
 * Длина base64 проверяется до декодирования: строка в 700 000 символов — это
 * отказ ещё до работы с байтами, а декодированная длина — вторая, независимая
 * проверка того же лимита (она ловит расхождение «base64 короче, байтов
 * больше», которое канонический кодек пропустить не должен).
 */
export function decodeNoteContentUpdate(body: NoteContentBody): Uint8Array {
  if (typeof body.update !== 'string' || typeof body.stateVector !== 'string') {
    throw new ContentError('INVALID_CONTENT_BODY', 'update and stateVector must be strings');
  }

  if (body.update.length > CONTENT_MAX_BASE64_CHARS) {
    throw new ContentError(
      'CONTENT_TOO_LARGE',
      `update is ${body.update.length} base64 characters, limit is ${CONTENT_MAX_BASE64_CHARS}`,
    );
  }

  const update = decodeBase64(body.update);

  if (update.length > CONTENT_MAX_NOTE_BYTES) {
    throw new ContentError(
      'CONTENT_TOO_LARGE',
      `update is ${update.length} bytes, limit is ${CONTENT_MAX_NOTE_BYTES}`,
    );
  }

  return update;
}

/** Зависимости загрузки контента. */
export interface LoadNoteContentOptions {
  /** HTTP-клиент (обычно `shared/api` с токеном и single-flight refresh). */
  readonly client: NoteContentClient;
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
  /** Писатель заголовка; по умолчанию — общий на процесс (`getTitleWriter`). */
  readonly titleWriter?: TitleWriter;
  /** Часы для `last_used_at`; подменяются в тестах. */
  readonly now?: () => number;
}

/** Вход одной загрузки: что скачать и чему обязано соответствовать (AC4). */
export interface LoadNoteContentInput {
  readonly noteId: string;
  /** `notes.type` из локальной проекции. */
  readonly noteType: string;
  /** `notes.note_generation` из локальной проекции. */
  readonly noteGeneration: number;
  readonly signal?: AbortSignal;
}

/** Итог загрузки контента (AC3–AC6). */
export type NoteContentLoadResult =
  | { readonly kind: 'not-modified'; readonly etag: string; readonly preview?: string }
  | {
      readonly kind: 'applied';
      readonly etag: string;
      /** Заголовок, записанный (или запланированный к записи); `null` — пустой. */
      readonly title: string | null;
      /** Начало текста заметки для строки списка; undefined — превью нет. */
      readonly preview?: string;
      /** Длина записанного `state` в байтах (AC5: `length(state) > 0`). */
      readonly stateBytes: number;
      /** Серверная ревизия сохранённой версии из `NoteContent` 2.0.0. */
      readonly savedRevision: number;
      /**
       * Длина скачанного `update` в байтах — тела ответа, а не base64 (AC3 E2-S5).
       *
       * Именно это число учитывает бюджет сессии prefetch: base64 раздувает
       * объём на треть, и учёт по строке остановил бы prefetch раньше лимита.
       */
      readonly updateBytes: number;
    }
  | {
      readonly kind: 'unavailable';
      readonly reason: NoteContentUnavailableReason;
      /** Код проблемы для `404`/`409`; для guard'ов схемы/generation — `null`. */
      readonly code: ProblemCodeValue | null;
    };

/**
 * Доводит `notes.title` из сохранённого снапшота, если он пуст (E2-S5, AC5).
 *
 * Зачем. `304` означает «контент не изменился», и применять его незачем. Но
 * заголовок — производная от контента, и он мог не записаться: процесс убили в
 * окне дебаунса 300 мс (AD-26) или запись упала. Если в такой ситуации оставить
 * `title` пустым, строка навсегда останется с плейсхолдером: повторный `200` не
 * придёт, пока не сменится generation. Поэтому при `304` заголовок
 * восстанавливается из уже скачанного снапшота — без сети, без применения
 * контента и без второго владельца значения.
 *
 * Проверка дешёвая: сначала читается сама колонка, и только если она пуста —
 * снапшот.
 */
async function restoreTitleFromSnapshot(
  driver: SqlDriver,
  input: LoadNoteContentInput,
  titleWriter: TitleWriter,
): Promise<void> {
  const rows = await driver.getAll<{ title: string | null }>(
    'SELECT title FROM notes WHERE id = ?',
    [input.noteId],
  );
  const currentTitle = rows[0]?.title?.trim() ?? '';

  if (currentTitle !== '') {
    return;
  }

  const snapshot = await readSnapshot(driver, input.noteId, input.noteGeneration);

  if (snapshot === null) {
    return;
  }

  const doc = new Y.Doc();

  try {
    Y.applyUpdate(doc, snapshot.state);
  } catch {
    // Испорченный снапшот — не повод падать: контент перезапишется следующим
    // `200`, а пока строка остаётся с плейсхолдером (AD-47).
    doc.destroy();

    return;
  }

  titleWriter.schedule(input.noteId, doc);
}

/**
 * Скачивает и применяет контент заметки (AC3–AC6).
 *
 * Функция — единственная дверь к контенту для слоя сущностей: она не знает про
 * сессию (клиент приходит готовым, AD-50), не пишет проекцию (AD-26 — только
 * `title`), не открывает соединений (AD-27) и не решает, когда её звать (это
 * окно prefetch в E2-S5).
 */
export async function loadNoteContent(
  options: LoadNoteContentOptions,
  input: LoadNoteContentInput,
): Promise<NoteContentLoadResult> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const now = options.now ?? (() => Date.now());
  const titleWriter = options.titleWriter ?? getTitleWriter();
  const db = await openDatabase();
  const snapshotMeta = await readSnapshotMeta(db.driver, input.noteId, input.noteGeneration);
  const fetched = await fetchNoteContent({
    client: options.client,
    noteId: input.noteId,
    etag: snapshotMeta?.etag ?? null,
    signal: input.signal,
  });

  if (fetched.kind === 'not-modified') {
    // `304`: тело не читается, контент не применяется, обновляется только
    // «использованность» строки (AC3, AD-54).
    await touchSnapshot(db.driver, input.noteId, input.noteGeneration, now());
    clearContentUnavailable(input.noteId, input.noteGeneration);
    // Заголовок мог не записаться в прошлый раз (падение в окне дебаунса,
    // прерванный процесс). Восстанавливаем его из уже сохранённого снапшота:
    // это локальное чтение, сети и применения контента здесь нет (AD-26, AD-47).
    await restoreTitleFromSnapshot(db.driver, input, titleWriter);

    return {
      kind: 'not-modified',
      etag: fetched.etag,
      preview: await readLocalNotePreview(db.driver, {
        noteId: input.noteId,
        noteGeneration: input.noteGeneration,
      }),
    };
  }

  if (fetched.kind === 'unavailable') {
    markContentUnavailable(input.noteId, input.noteGeneration, fetched.reason);

    return { kind: 'unavailable', reason: fetched.reason, code: fetched.code };
  }

  // E11-S4 AC7: bootstrap/prefetch never overwrites a note that still has an
  // unpublished local tail. The tail stays durable and will be saved (or
  // resolved as a conflict) under the lease; its base revision is not moved by
  // a server version that has not been applied. Returning the existing local
  // validator makes the prefetch window treat this as "no new content".
  if (
    (await countUnpublished(db.driver, {
      noteId: input.noteId,
      generation: input.noteGeneration,
    })) > 0
  ) {
    return {
      kind: 'not-modified',
      etag: snapshotMeta?.etag ?? fetched.etag,
      preview: await readLocalNotePreview(db.driver, {
        noteId: input.noteId,
        noteGeneration: input.noteGeneration,
      }),
    };
  }

  const update = decodeNoteContentUpdate(fetched.body);
  const applied = applyNoteContent({
    update,
    noteType: input.noteType,
    noteGeneration: input.noteGeneration,
    content: {
      noteGeneration: fetched.body.noteGeneration,
      schemaVersion: fetched.body.schemaVersion,
    },
  });

  if (!applied.ok) {
    // Снапшот не пишется, `title` не меняется: «исправлять» чужой документ
    // запрещено (AD-35, AD-43).
    markContentUnavailable(input.noteId, input.noteGeneration, applied.reason);

    return { kind: 'unavailable', reason: applied.reason, code: null };
  }

  const state = Y.encodeStateAsUpdate(applied.doc);

  await writeSnapshot(
    db.driver,
    {
      noteId: input.noteId,
      generation: input.noteGeneration,
      state,
      etag: fetched.etag,
      lastUsedAt: now(),
    },
    {
      // Учёт объёма и (если бюджет превышен) вытеснение — в той же транзакции,
      // что и запись снапшота (E2-S6, AC2; AD-25, AD-55). Готовность к этому
      // решает не загрузчик, а guard'ы вытеснения: при открытой заметке или
      // идущей пачке prefetch проход вернётся, ничего не удалив.
      afterWrite: (tx) => enforceContentBudgetInTransaction(tx).then(() => undefined),
    },
  );

  await writeSavedRevision(db.driver, {
    noteId: input.noteId,
    generation: input.noteGeneration,
    savedRevision: fetched.body.savedRevision,
  });

  clearContentUnavailable(input.noteId, input.noteGeneration);
  // Документ живёт дальше только в писателе заголовка: он прочитает из него
  // текст в момент срабатывания дебаунса, а не сейчас (AD-26).
  titleWriter.schedule(input.noteId, applied.doc);

  return {
    kind: 'applied',
    etag: fetched.etag,
    title: applied.title,
    preview: applied.preview,
    stateBytes: state.length,
    savedRevision: fetched.body.savedRevision,
    updateBytes: update.length,
  };
}


/**
 * Репозиторий заметок: чтение проекции страницами и запись пачкой (AC1–AC4,
 * AC9).
 *
 * Что здесь есть и чего нет:
 * - только keyset-пагинация. Смещение (`OFFSET`) не используется: список
 *   читается во время записи сида и повторных чтений, и `OFFSET` на
 *   изменяющихся данных даёт дубли и пропуски (AD-25). Курсор — непрозрачная
 *   строка: вызывающий получает её из `nextCursor` и возвращает как есть,
 *   парсить и собирать её он не должен;
 * - порядок `updated_at DESC, id DESC` — тот же, что у индекса
 *   `idx_notes_workspace_updated` из миграции v1, поэтому страница не требует
 *   сортировки в памяти. `id` в ключе разрешает строки с равным `updated_at`;
 * - фильтр жизненного цикла есть у `listByWorkspace` и у `count`, и по
 *   умолчанию это `READY` (AD-46): `PURGING` в обычных списках не показывается,
 *   а сумма страниц обязана совпадать с `count`;
 * - публичная поверхность — чтение страницы, подсчёт, идемпотентная вставка сида
 *   (`insertMany`), сходящаяся к серверу запись проекции (`upsertMany`, E2-S3) и
 *   писатели строки для change feed (`upsertProjectionNote`, `applyTombstone`,
 *   `writeNoteScheduleFieldInTransaction`, E6-S4/E7-S2). Ни поиска, ни `getById`,
 *   ни транзакционных обёрток «на будущее»: у них нет потребителя.
 */

import type { Schedule } from '../../../api';
import type { SqlDriver, SqlValue } from '../db/driver';
import { NOTE_COLUMNS, toNoteProjection, toNoteRow, type NoteRow } from './noteMapping';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
  type CountNotesOptions,
  type ListNotesOptions,
  type NoteInput,
  type NoteLifecycle,
  type NoteProjection,
  type NotesAnchor,
  type NotesPage,
} from './types';

/** Фильтр обычного списка: `PURGING`/`PURGED` в нём не показываются (AD-46). */
const DEFAULT_LIFECYCLE: NoteLifecycle = 'READY';

/**
 * Жизненный цикл удалённой заметки: корзина, а не терминальное состояние (AD-46).
 *
 * Строкой, а не литералом по месту: удаление пишется в двух местах (`applyTombstone`
 * и сравнение идемпотентности), а корзина читает ровно это значение — разойтись
 * они не должны.
 */
const TOMBSTONED_LIFECYCLE: NoteLifecycle = 'TOMBSTONED';

/** Сколько строк пишется за один проход внутри транзакции (AC6). */
const INSERT_CHUNK_SIZE = 200;

const SELECT_COLUMNS = NOTE_COLUMNS.join(', ');

/**
 * Глобальная выборка корзины: `TOMBSTONED` всех областей (E6-S8, AC6).
 *
 * Без `workspace_id`: корзина одна на устройство, а не по папке. Порядок,
 * курсор и лимит — те же, что у списка, поэтому SQL собирается из тех же
 * констант (`SELECT_COLUMNS`, `KEY_PREFIX_SQL`, `KEY_AFTER_CURSOR_SQL`), а
 * отличается только отсутствующим условием области: две копии запроса
 * разъехались бы по порядку, и корзина молча теряла бы строки на стыке страниц.
 */
const SELECT_TRASH_SQL = `
SELECT ${SELECT_COLUMNS}
FROM notes
WHERE lifecycle = ?
`;

const COUNT_TRASH_SQL = 'SELECT COUNT(*) AS total FROM notes WHERE lifecycle = ?';

const SELECT_PAGE_SQL = `
SELECT ${SELECT_COLUMNS}
FROM notes
WHERE workspace_id = ? AND lifecycle = ?
`;

const COUNT_SQL = 'SELECT COUNT(*) AS total FROM notes WHERE workspace_id = ? AND lifecycle = ?';

const INSERT_NOTE_SQL = `
INSERT INTO notes (${SELECT_COLUMNS})
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO NOTHING
`;

/**
 * Запись проекции из сервера с обновлением существующей строки (AC3).
 *
 * В `DO UPDATE SET` нет `id` (он ключ конфликта) и нет `title`: `title` —
 * производная колонка с единственным писателем — контентным слоем (AD-26).
 * Сервер заголовка не знает (AD-47), поэтому `upsert` из ответа `Note`
 * обязательно стёр бы уже вычисленный заголовок на каждом обновлении.
 * `raw_json` обновляется целиком: строка проекции — снимок последнего ответа,
 * включая поля, которых эта сборка не понимает (AD-38).
 */
const UPSERT_NOTE_SQL = `
INSERT INTO notes (${SELECT_COLUMNS})
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  workspace_id = excluded.workspace_id,
  type = excluded.type,
  lifecycle = excluded.lifecycle,
  note_generation = excluded.note_generation,
  version = excluded.version,
  raw_json = excluded.raw_json,
  updated_at = excluded.updated_at
`;

/**
 * Значения колонок строки в порядке `NOTE_COLUMNS` (общий путь `INSERT` и
 * `UPSERT`: список колонок и список значений не могут разъехаться).
 */
function toSqlValues(row: NoteRow): SqlValue[] {
  return [
    row.id,
    row.workspace_id,
    row.title,
    row.type,
    row.lifecycle,
    row.note_generation,
    row.version,
    row.raw_json,
    row.updated_at,
  ];
}

const KEY_PREFIX_SQL = 'ORDER BY updated_at DESC, id DESC LIMIT ?';

/**
 * Условие «строго после курсора» в порядке `updated_at DESC, id DESC`.
 *
 * Составной ключ сравнивается целиком: строки с равным `updated_at` не
 * теряются и не повторяются, потому что внутри равной метки порядок задаёт
 * `id` (AC2).
 */
const KEY_AFTER_CURSOR_SQL =
  'AND (updated_at < ? OR (updated_at = ? AND id < ?))';

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const BASE64URL_VALUES = new Map(
  BASE64URL_ALPHABET.split('').map((character, index) => [character, index] as const),
);

/** Разделитель частей курсора: `updated_at` и `id` не могут его содержать. */
const CURSOR_SEPARATOR = '\u0000';

/** Сообщение о испорченном курсоре: он приходит только из `nextCursor`. */
const INVALID_CURSOR = 'Invalid notes page cursor';

interface NotesCursor {
  readonly updatedAt: string;
  readonly id: string;
}

function utf8Bytes(text: string): number[] {
  const bytes: number[] = [];

  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;

    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }

  return bytes;
}

function utf8Text(bytes: readonly number[]): string {
  let text = '';
  let index = 0;

  while (index < bytes.length) {
    const first = bytes[index] ?? 0;
    let size = 1;
    let codePoint = first;

    if (first >= 0xf0) {
      size = 4;
      codePoint = first & 0x07;
    } else if (first >= 0xe0) {
      size = 3;
      codePoint = first & 0x0f;
    } else if (first >= 0xc0) {
      size = 2;
      codePoint = first & 0x1f;
    } else if (first >= 0x80) {
      throw new Error(INVALID_CURSOR);
    }

    if (index + size > bytes.length) {
      throw new Error(INVALID_CURSOR);
    }

    for (let offset = 1; offset < size; offset += 1) {
      const continuation = bytes[index + offset] ?? 0;
      if ((continuation & 0xc0) !== 0x80) {
        throw new Error(INVALID_CURSOR);
      }
      codePoint = (codePoint << 6) | (continuation & 0x3f);
    }

    text += String.fromCodePoint(codePoint);
    index += size;
  }

  return text;
}

/**
 * base64url без выравнивания — свой, а не `btoa`/`Buffer`: в runtime Expo нет
 * ни того, ни другого, а тянуть пакет ради курсора нельзя (AD-50).
 */
function encodeBase64Url(text: string): string {
  const bytes = utf8Bytes(text);
  let encoded = '';

  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const triple = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);

    encoded += BASE64URL_ALPHABET[(triple >> 18) & 0x3f];
    encoded += BASE64URL_ALPHABET[(triple >> 12) & 0x3f];
    encoded += second === undefined ? '' : BASE64URL_ALPHABET[(triple >> 6) & 0x3f];
    encoded += third === undefined ? '' : BASE64URL_ALPHABET[triple & 0x3f];
  }

  return encoded;
}

function decodeBase64Url(token: string): string {
  // Длина вида 4n+1 невозможна в base64; всё, что не из алфавита, — порча.
  if (token.length % 4 === 1) {
    throw new Error(INVALID_CURSOR);
  }

  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;

  for (const character of token) {
    const value = BASE64URL_VALUES.get(character);

    if (value === undefined) {
      throw new Error(INVALID_CURSOR);
    }

    buffer = (buffer << 6) | value;
    bits += 6;

    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }

  return utf8Text(bytes);
}

/** Курсор — непрозрачная для вызывающего base64url-строка (AC1). */
function encodeCursor(anchor: NotesAnchor): string {
  return encodeBase64Url(`${anchor.updatedAt}${CURSOR_SEPARATOR}${anchor.id}`);
}

function decodeCursor(cursor: string): NotesCursor {
  const payload = decodeBase64Url(cursor);
  const separator = payload.indexOf(CURSOR_SEPARATOR);

  if (separator <= 0 || separator === payload.length - 1) {
    throw new Error(INVALID_CURSOR);
  }

  return {
    updatedAt: payload.slice(0, separator),
    id: payload.slice(separator + 1),
  };
}

/** `limit` прижимается к 1…200; мусорное значение даёт размер по умолчанию. */
function resolveLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_PAGE_SIZE;
  }

  return Math.min(MAX_PAGE_SIZE, Math.max(MIN_PAGE_SIZE, Math.trunc(limit)));
}

/**
 * Читает одну страницу выборки в общем порядке `updated_at DESC, id DESC` (AC1).
 *
 * Общая часть `listByWorkspace` и `listTrash`: отличаются только SQL-фильтр и
 * его параметры, а лимит, проверка курсора, дочитывание лишней строки и сборка
 * `nextCursor` обязаны совпадать — иначе одна из выборок потеряет строки на
 * стыке страниц или отдаст курсор в пустоту.
 *
 * `nextCursor` равен `null` на последней странице, даже если она заполнена
 * ровно до `limit`: лишняя строка дочитывается, чтобы не отдавать курсор в
 * пустоту (AC2 — «ровно 20 страниц» для 1000 строк по 50).
 */
async function readPage(
  driver: SqlDriver,
  selectSql: string,
  filterParams: readonly SqlValue[],
  options: { readonly limit?: number; readonly cursor?: string | null },
): Promise<NotesPage> {
  const limit = resolveLimit(options.limit);
  const cursor = options.cursor ?? null;
  const anchor = cursor === null ? null : decodeCursor(cursor);

  const params: SqlValue[] = [...filterParams];
  let keyset = '';

  if (anchor !== null) {
    keyset = KEY_AFTER_CURSOR_SQL;
    params.push(anchor.updatedAt, anchor.updatedAt, anchor.id);
  }

  params.push(limit + 1);

  const rows = await driver.getAll<NoteRow>(`${selectSql}${keyset} ${KEY_PREFIX_SQL}`, params);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];

  return {
    rows: page.map(toNoteProjection),
    // Курсор строится по последней отданной строке, а не по дочитанной:
    // иначе следующая страница начиналась бы после строки, которую ещё не
    // видели.
    nextCursor:
      rows.length > limit && last !== undefined
        ? encodeCursor({ updatedAt: last.updated_at, id: last.id })
        : null,
  };
}

/** Читает страницу одной области в порядке `updated_at DESC, id DESC` (AC1). */
export async function listByWorkspace(
  driver: SqlDriver,
  workspaceId: string,
  options: ListNotesOptions = {},
): Promise<NotesPage> {
  const lifecycle = options.lifecycle ?? DEFAULT_LIFECYCLE;

  return readPage(driver, SELECT_PAGE_SQL, [workspaceId, lifecycle], options);
}

/**
 * Читает строки проекции по идентификаторам (E2-S5, AC1, AC9).
 *
 * Зачем отдельная функция. Окну prefetch нужны метаданные ровно тех строк,
 * которые видит экран (`note_generation`, `type`, `lifecycle`, `updated_at`), и
 * страница по контракту передаёт только их id (AC9). Читать ради этого весь
 * список или открывать второй способ доступа к `notes` нельзя: срез остаётся
 * единственным читателем проекции, а выборка — keyset-страницей, у которой
 * параметр `id`.
 *
 * Порядок результата не определён: SQL не сортирует выборку по `IN`. Окно
 * строится по порядку списка, который приносит вызывающий, поэтому порядок строк
 * здесь не нужен и не обещается.
 */
export async function listByIds(
  driver: SqlDriver,
  noteIds: readonly string[],
): Promise<readonly NoteProjection[]> {
  if (noteIds.length === 0) {
    return [];
  }

  const placeholders = noteIds.map(() => '?').join(', ');
  const rows = await driver.getAll<NoteRow>(
    `SELECT ${SELECT_COLUMNS} FROM notes WHERE id IN (${placeholders})`,
    [...noteIds],
  );

  return rows.map(toNoteProjection);
}

/**
 * Читает страницу, начинающуюся сразу после известной строки (E2-S5, AC1).
 *
 * Курсор остаётся внутренним (AC1): вызывающий отдаёт позицию уже прочитанной
 * строки, а не разбирает и не собирает `nextCursor`. Окну prefetch это и нужно —
 * «следующие n строк списка после последней видимой» — иначе ему пришлось бы
 * листать список с начала, чтобы дойти до места, где остановился скролл.
 */
export async function listAfter(
  driver: SqlDriver,
  workspaceId: string,
  anchor: NotesAnchor,
  options: ListNotesOptions = {},
): Promise<NotesPage> {
  return listByWorkspace(driver, workspaceId, {
    ...options,
    cursor: encodeCursor(anchor),
  });
}

/**
 * Читает страницу корзины: тот же keyset-порядок, что у списка, другой фильтр (E6-S8, AC6).
 *
 * Корзина одна на устройство, а не по папке: `TOMBSTONED` читается без
 * `workspace_id`, поэтому удалённые заметки всех областей приходят одной
 * выборкой. Отдельная функция, а не параметр «на месте»: режим `trash` — это
 * выборка `TOMBSTONED` без области, и вызывающий не должен помнить, что
 * фильтр надо передать (иначе одна ветка UI молча покажет `READY`).
 *
 * `limit`, `cursor` и `nextCursor` — того же вида, что у списка; курсор остаётся
 * непрозрачным и действителен только для этой выборки.
 */
export async function listTrash(
  driver: SqlDriver,
  options: { readonly limit?: number; readonly cursor?: string | null } = {},
): Promise<NotesPage> {
  return readPage(driver, SELECT_TRASH_SQL, [TOMBSTONED_LIFECYCLE], options);
}

/**
 * Число строк корзины: тот же фильтр, что у `listTrash` (E6-S8, AC6).
 *
 * Отдельно от `count`, потому что область здесь не участвует: подпись «Всего» в
 * корзине обязана совпадать с тем, что видно, а `count` считает одну область.
 */
export async function countTrash(driver: SqlDriver): Promise<number> {
  const rows = await driver.getAll<{ total: number }>(COUNT_TRASH_SQL, [TOMBSTONED_LIFECYCLE]);

  return rows[0]?.total ?? 0;
}

/** Минимальный `raw_json` очищенной заметки: только флаг (AD-46, E6-S8 AC5). */
const PURGED_RAW_JSON = JSON.stringify({ lifecycle: 'PURGED' });

/** Очистка контента заметки: снапшот и tail всех generation (AD-46). */
const PURGE_SNAPSHOT_SQL = 'DELETE FROM yjs_snapshot WHERE note_id = ?';
const PURGE_TAIL_SQL = 'DELETE FROM yjs_updates WHERE note_id = ?';
const PURGE_SAVED_REVISIONS_SQL = 'DELETE FROM note_saved_revisions WHERE note_id = ?';

/**
 * Оставляет от заметки идентификатор и флаг (E6-S8, AC5; AD-46).
 *
 * `title` стирается: заголовок — производная удалённого контента, и оставить его
 * значило бы показать в корзине текст, которого больше нет. `workspace_id` и
 * `id` остаются: без них строка не принадлежала бы ни одному workspace, а
 * идентификатор — единственное, что AC разрешает сохранить. Новых колонок нет:
 * `PURGED` живёт в `lifecycle`, минимальный `raw_json` — в существующей колонке.
 *
 * Идемпотентна: повторная очистка уже `PURGED` строки не переписывает
 * `updated_at` и не трогает соседние заметки.
 */
export async function applyPurgeInTransaction(
  tx: SqlDriver,
  noteId: string,
  updatedAt: string,
): Promise<boolean> {
  const rows = await tx.getAll<{ lifecycle: string }>(
    'SELECT lifecycle FROM notes WHERE id = ?',
    [noteId],
  );
  const row = rows[0];

  if (row === undefined || row.lifecycle === 'PURGED') {
    return false;
  }

  await tx.run(PURGE_SNAPSHOT_SQL, [noteId]);
  await tx.run(PURGE_TAIL_SQL, [noteId]);
  await tx.run(PURGE_SAVED_REVISIONS_SQL, [noteId]);
  await tx.run('UPDATE notes SET lifecycle = ?, title = NULL, raw_json = ?, updated_at = ? WHERE id = ?', [
    'PURGED',
    PURGED_RAW_JSON,
    updatedAt,
    noteId,
  ]);

  return true;
}

/**
 * Число строк workspace с тем же фильтром, что у `listByWorkspace` (AC3, AC4). *
 * Сумма всех страниц обязана совпадать с этим числом, поэтому фильтр
 * жизненного цикла здесь не отдельная опция «для удобства», а тот же
 * `READY` по умолчанию.
 */
export async function count(
  driver: SqlDriver,
  workspaceId: string,
  options: CountNotesOptions = {},
): Promise<number> {
  const lifecycle = options.lifecycle ?? DEFAULT_LIFECYCLE;
  const rows = await driver.getAll<{ total: number }>(COUNT_SQL, [workspaceId, lifecycle]);

  return rows[0]?.total ?? 0;
}

/**
 * Пишет заметки одной эксклюзивной транзакцией, пачками по 200 строк (AC6).
 *
 * Почему не `INSERT OR REPLACE`: сид запускается повторно, и `REPLACE`
 * удалил бы строку перед вставкой — вместе с полями, которых клиент не знает
 * (`raw_json`), если бы они разошлись с новым входом. `DO NOTHING` оставляет
 * уже записанную строку нетронутой: повторный запуск сида не дублирует и не
 * перезаписывает данные.
 *
 * Строки пишутся по одной, а не одним многострочным `VALUES`: у SQLite
 * ограничено число параметров на инструкцию, и пачка из 200 строк по 9 колонок
 * уже выходит за старый лимит 999. Границей работы остаётся пачка — точка
 * возврата управления между сотнями строк внутри одной транзакции.
 */
export async function insertMany(
  driver: SqlDriver,
  notes: readonly NoteInput[],
): Promise<void> {
  await writeNotesInChunks(driver, notes, INSERT_NOTE_SQL);
}

/**
 * Пишет страницу проекции, обновляя уже существующие строки (AC3, AC2).
 *
 * Второй писатель рядом с `insertMany`, а не его замена: у двух функций разные
 * намерения. Сид обязан быть идемпотентным и не перетирать уже записанное,
 * поэтому он остаётся на `DO NOTHING`; выгрузка с сервера обязана сходиться к
 * последнему ответу, поэтому она делает `DO UPDATE` по всем колонкам, кроме
 * `id` и `title` (AD-26).
 *
 * Транзакция здесь ровно одна на вызов: оркестратор проекции вызывает функцию
 * постранично, поэтому обрыв на второй странице оставляет первую применённой и
 * не оставляет частично применённой вторую (AD-25, AC2).
 */
export async function upsertMany(
  driver: SqlDriver,
  notes: readonly NoteInput[],
): Promise<void> {
  await writeNotesInChunks(driver, notes, UPSERT_NOTE_SQL);
}

/**
 * Общий писатель пачек для `insertMany` и `upsertMany`.
 *
 * Отличается только SQL: разбиение на пачки, порядок значений и одна
 * эксклюзивная транзакция на вызов обязаны совпадать у обеих функций, иначе
 * одна из них начнёт нарушать лимит параметров или коммитить по строке.
 */
async function writeNotesInChunks(
  driver: SqlDriver,
  notes: readonly NoteInput[],
  sql: string,
): Promise<void> {
  if (notes.length === 0) {
    return;
  }

  await driver.withExclusiveTransaction(async (tx) => {
    for (let offset = 0; offset < notes.length; offset += INSERT_CHUNK_SIZE) {
      const chunk = notes.slice(offset, offset + INSERT_CHUNK_SIZE);

      for (const note of chunk) {
        await tx.run(sql, toSqlValues(toNoteRow(note)));
      }
    }
  });
}

/** Текущая версия строки: guard применения `NOTE_UPSERT` (E6-S4, AC4). */
const SELECT_NOTE_VERSION_SQL = 'SELECT version FROM notes WHERE id = ?';

/** Строка для tombstone: жизненный цикл, версия и `raw_json`, который надо слить. */
const SELECT_TOMBSTONE_ROW_SQL = 'SELECT lifecycle, raw_json FROM notes WHERE id = ?';

/**
 * Применение `TOMBSTONE` (E6-S4, AC4; E6-S8, AC4).
 *
 * `title` не трогается (AD-26), новых колонок нет: `deletedAt` и `purgeAfter`
 * живут внутри `raw_json`, как и все остальные поля ответа (AD-38),
 * `updated_at` берётся из изменения. Строка для неизвестной локально заметки не
 * создаётся: `TOMBSTONE` без `NOTE_UPSERT` не подтверждает существование заметки.
 *
 * `version` здесь не поднимается: `TombstoneChange.version` — версия изменения, а
 * не заметки (контрактная фикстура `noteLifecycle` удаляет и восстанавливает
 * заметку без роста `Note.version`, `src/test/contract/pullFixtures.test.ts`).
 * `RESTORE_NOTE` отправляет текущую версию проекции, а разошедшуюся версию
 * разрешает существующий путь `409` (E6-S8, AC4).
 */
const TOMBSTONE_SQL =
  'UPDATE notes SET lifecycle = ?, raw_json = ?, updated_at = ? WHERE id = ?';

/** Что стало со строкой проекции при записи изменения (E6-S4, AC4, AC5). */
export interface ProjectionWriteOutcome {
  /** Строка записана (вставлена или обновлена). */
  readonly written: boolean;
  /** Строка уже была до записи. */
  readonly existed: boolean;
}

/** Поля tombstone-изменения, которые попадают в строку проекции (E6-S4, AC4). */
export interface TombstoneInput {
  /** Идентификатор заметки: `entityId` изменения. */
  readonly noteId: string;
  /** Когда сущность удалена (RFC 3339 из изменения). */
  readonly deletedAt: string;
  /** Когда сервер вправе стереть (RFC 3339 из изменения) — показывается, не вычисляется (AD-46). */
  readonly purgeAfter: string;
  /** Метка изменения: единственный источник `updated_at` (AC4). */
  readonly updatedAt: string;
}

/**
 * Сливает `deletedAt`/`purgeAfter` в `raw_json`, не теряя неизвестных полей.
 *
 * `null` — исходная строка не JSON-объект. Это не повод стирать её: неизвестное
 * содержимое сохраняется как есть, а жизненный цикл всё равно переходит в
 * `TOMBSTONED`. Выдумывать JSON вместо испорченного значило бы потерять данные,
 * которых клиент не понимает (AD-38).
 */
export function mergeTombstone(
  rawJson: string,
  fields: { readonly deletedAt: string; readonly purgeAfter: string },
): string | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  // Спред сохраняет порядок и известных, и неизвестных полей, а два поля
  // замещаются на месте, поэтому повторное применение даёт те же байты.
  return JSON.stringify({
    ...(parsed as Readonly<Record<string, unknown>>),
    deletedAt: fields.deletedAt,
    purgeAfter: fields.purgeAfter,
  });
}

/**
 * Применяет `NOTE_UPSERT` к проекции внутри уже открытой транзакции (AC4).
 *
 * Принимает `tx`, а не драйвер: страница применяется одной эксклюзивной
 * транзакцией (AD-25), а вложенных транзакций в очереди писателя нет — вызов
 * `withExclusiveTransaction` из колбэка был бы ожиданием самого себя.
 *
 * Строка пишется только если `version` изменения больше локальной или строки ещё
 * нет: монотонность версии и есть идемпотентность повторной доставки (AC5).
 * `title` не пишется никогда — единственный писатель контентный слой (AD-26).
 */
export async function upsertProjectionNote(
  tx: SqlDriver,
  note: NoteInput,
): Promise<ProjectionWriteOutcome> {
  const row = toNoteRow(note);
  const existing = await tx.getAll<{ version: number }>(SELECT_NOTE_VERSION_SQL, [row.id]);
  const current = existing[0];

  if (current === undefined) {
    await tx.run(UPSERT_NOTE_SQL, toSqlValues(row));

    return { written: true, existed: false };
  }

  if (note.version > current.version) {
    await tx.run(UPSERT_NOTE_SQL, toSqlValues(row));

    return { written: true, existed: true };
  }

  return { written: false, existed: true };
}

/**
 * Применяет `TOMBSTONE` к проекции внутри уже открытой транзакции (AC4, AC5).
 *
 * Идемпотентность — по содержимому: если строка уже `TOMBSTONED` и слитый
 * `raw_json` совпал с текущим, записи нет вовсе (ни `updated_at`, ни `raw_json`
 * не переписываются). Версия здесь не сравнивается: порядок изменений задан
 * страницей, а version-guard для tombstone ослабил бы удаление, не будучи
 * объявленным в AC.
 */
export async function applyTombstone(
  tx: SqlDriver,
  input: TombstoneInput,
): Promise<ProjectionWriteOutcome> {
  const rows = await tx.getAll<{ lifecycle: string; raw_json: string }>(
    SELECT_TOMBSTONE_ROW_SQL,
    [input.noteId],
  );
  const row = rows[0];

  if (row === undefined) {
    return { written: false, existed: false };
  }

  const merged = mergeTombstone(row.raw_json, input);
  const rawJson = merged ?? row.raw_json;

  if (row.lifecycle === TOMBSTONED_LIFECYCLE && rawJson === row.raw_json) {
    return { written: false, existed: true };
  }

  await tx.run(TOMBSTONE_SQL, [
    TOMBSTONED_LIFECYCLE,
    rawJson,
    input.updatedAt,
    input.noteId,
  ]);

  return { written: true, existed: true };
}

const SELECT_RAW_JSON_SQL = 'SELECT raw_json FROM notes WHERE id = ?';

const WRITE_RAW_JSON_SQL = 'UPDATE notes SET raw_json = ? WHERE id = ?';

/**
 * Приводит поле `schedule` в `raw_json` к подтверждённому расписанию (E7-S2, AC4).
 *
 * Зачем это нужно. `Note` контракта несёт `schedule`, и у одного факта «какое
 * расписание у заметки» два писателя: `NOTE_UPSERT` (поле внутри заметки) и
 * `SCHEDULE_UPSERT` (отдельное изменение). Если они не сходятся, проекция даёт
 * два разных ответа на один вопрос — ровно то, что AC4 запрещает. Поэтому оба
 * пути приводят `raw_json.schedule` к тому значению, которое реально легло в
 * таблицу `schedules`, — включая случай, когда входящее правило проиграло guard
 * по `generation` и в проекции осталось более новое.
 *
 * Что НЕ меняется. `version`, `updated_at` и `title` не трогаются: меняется
 * только поле, о котором пришло подтверждение, а не заметка целиком. Неизвестные
 * поля сохраняются, потому что объект сливается, а не переписывается (AD-38).
 * Нераспознанный `raw_json` не «чинится»: выдумывать JSON вместо испорченного
 * значило бы потерять данные, которых клиент не понимает, — функция честно
 * возвращает `false`, и инвариант для такой строки не проверяется.
 *
 * Идемпотентность — по содержимому: если каноническое значение уже совпадает,
 * записи нет вовсе (повторная доставка страницы не меняет ни байта).
 */
export async function writeNoteScheduleFieldInTransaction(
  tx: SqlDriver,
  noteId: string,
  schedule: Schedule | null,
): Promise<boolean> {
  const rows = await tx.getAll<{ raw_json: string }>(SELECT_RAW_JSON_SQL, [noteId]);
  const row = rows[0];

  if (row === undefined) {
    return false;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.raw_json);
  } catch {
    return false;
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }

  const record = parsed as Readonly<Record<string, unknown>>;
  const current = record['schedule'];

  // Обе стороны означают «расписания нет»: `null` и отсутствие ключа — одно и то
  // же по контракту (`schedule?: Schedule | null`), и добавлять ключ `null` в
  // `raw_json` заметки, у которой расписания не было, значило бы менять байты
  // без подтверждения.
  if (schedule === null) {
    if (current === undefined || current === null) {
      return false;
    }

    await tx.run(WRITE_RAW_JSON_SQL, [JSON.stringify({ ...record, schedule: null }), noteId]);

    return true;
  }

  const serialized = JSON.stringify(schedule);

  if (current !== undefined && current !== null && JSON.stringify(current) === serialized) {
    return false;
  }

  await tx.run(WRITE_RAW_JSON_SQL, [JSON.stringify({ ...record, schedule }), noteId]);

  return true;
}

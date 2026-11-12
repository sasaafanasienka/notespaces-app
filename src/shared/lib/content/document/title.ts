/**
 * Заголовок документа: чтение и нормализация (AC6, AD-26).
 *
 * Заголовок — производная величина, а не поле контента: он всегда пересчитывается
 * из `Y.Text('title')`, поэтому нормализация живёт рядом с чтением, а не в
 * экране. Правило простое: `trim`, пустая строка → `NULL` в SQLite. `NULL`
 * означает «заголовка ещё нет» и требует плейсхолдера в UI (AD-47); пустая
 * строка означала бы «заголовок есть, и он пустой», то есть тот же плейсхолдер,
 * но без возможности отличить одно от другого.
 */

import type * as Y from 'yjs';

import { TITLE_ROOT } from './schema';

/**
 * Нормализует заголовок из документа.
 *
 * `trim` снимает ведущие и хвостовые пробелы (включая неразрывный): серверная
 * производная считает заголовком строку текста, а не «строку с отступами».
 * Внутренние пробелы и переводы строк не трогаются — это текст пользователя.
 */
export function normalizeNoteTitle(raw: string): string | null {
  const trimmed = raw.trim();

  return trimmed.length === 0 ? null : trimmed;
}

/** Сырой текст корня `title` (материализует корень, если его не было). */
export function readDocumentTitle(doc: Y.Doc): string {
  return doc.getText(TITLE_ROOT).toString();
}

/** Заголовок для записи в `notes.title`: уже нормализованный (AC6). */
export function readNormalizedNoteTitle(doc: Y.Doc): string | null {
  return normalizeNoteTitle(readDocumentTitle(doc));
}

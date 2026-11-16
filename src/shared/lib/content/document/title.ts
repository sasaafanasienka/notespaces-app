/**
 * Заголовок документа: чтение, нормализация и единая точка «какой он» (AC6, AD-26,
 * AD-47, E9-S4).
 *
 * Заголовок — производная величина, а не поле контента: он всегда пересчитывается
 * из документа, поэтому нормализация живёт рядом с чтением, а не в экране. Правило
 * простое: `trim`, пустая строка → `NULL` в SQLite. `NULL` означает «заголовка ещё
 * нет» и требует плейсхолдера в UI (AD-47); пустая строка означала бы «заголовок
 * есть, и он пустой», то есть тот же плейсхолдер, но без возможности отличить одно
 * от другого.
 *
 * У `CHECKLIST` заголовок — не только ручной текст: если ручного нет, он берётся из
 * первого непустого пункта (`deriveChecklistTitle`, E9-S4). Поэтому «какой заголовок
 * у этого документа» — одна функция `resolveNoteTitle`: её зовут писатель
 * (`title/titleWriter.ts`) и модель экрана (`entities/note`). Второй такой точки не
 * появляется, иначе правило разъехалось бы между списком и экраном (AD-26).
 */

import type * as Y from 'yjs';

import { readChecklistItems } from '../checklist/read';
import { deriveChecklistTitle } from './checklistTitle';
import { normalizeNoteTitle } from './normalize';
import { META_ROOT, TITLE_ROOT } from './schema';

/*
 * Нормализация живёт в листовом `document/normalize.ts` и реэкспортируется здесь:
 * её зовёт и правило чек-листа, а импорт «правило → title.ts → правило» был бы
 * циклом. Публичный API (`document/index.ts`, существующие импорты) не меняется.
 */
export { normalizeNoteTitle } from './normalize';

/** Сырой текст корня `title` (материализует корень, если его не было). */
export function readDocumentTitle(doc: Y.Doc): string {
  return doc.getText(TITLE_ROOT).toString();
}

/** Заголовок для записи в `notes.title`: уже нормализованный (AC6). */
export function readNormalizedNoteTitle(doc: Y.Doc): string | null {
  return normalizeNoteTitle(readDocumentTitle(doc));
}

/**
 * Ответ `resolveNoteTitle`.
 *
 * - `string` — заголовок есть и он такой;
 * - `null` — заголовка ещё нет (в UI плейсхолдер, AD-47);
 * - `undefined` — прочитать нельзя: документ вне схемы v1 (корни не того типа,
 *   пункт без ULID `id`, `text` строкой, дубликат `id`). Это не значение, а
 *   отсутствие ответа: запись `NULL` затёрла бы последний производный заголовок,
 *   поэтому писатель такой ответ пропускает (AD-38, AD-43). Экраны приводят оба
 *   пустых исхода к пустой строке.
 *
 * Политика «неизвестная `schemaVersion` — не пересчитывать» здесь не решается:
 * чтение схеме не подчинено (AD-55, E4), а производную колонку не пересчитывает
 * писатель — тот и проверяет `schemaVersion` (AD-35, AC4).
 */
export type ResolvedNoteTitle = string | null | undefined;

/** Тип заметки из `meta` без материализации корней; `null` — `meta` нет или он нечитаем. */
function readDocumentNoteType(doc: Y.Doc): string | null {
  if (!doc.share.has(META_ROOT)) {
    return null;
  }

  const meta = doc.getMap<unknown>(META_ROOT);
  const noteType = meta.get('noteType');

  return typeof noteType === 'string' ? noteType : null;
}

/**
 * Сырой текст ручного заголовка **без материализации** корня (AD-43).
 *
 * `readDocumentTitle` вызывает `doc.getText('title')` и тем самым создаёт корень,
 * если его не было, — то есть правило заголовка писало бы в документ фактом
 * чтения. Здесь корень читается только если он уже есть; отсутствие корня — это
 * «ручного заголовка нет», а не повод его создать.
 */
function readManualTitleIfPresent(doc: Y.Doc): string {
  return doc.share.has(TITLE_ROOT) ? doc.getText(TITLE_ROOT).toString() : '';
}

/**
 * Единая точка: какой заголовок у этого документа (E9-S4, AC1–AC3).
 *
 * Для не-`CHECKLIST` поведение прежнее: `readNormalizedNoteTitle` (так же читает
 * сиротские документы без `meta`).
 *
 * Для `CHECKLIST` действует правило E9-S4:
 * - ручной `title` читается без материализации корня и авторитетнее пунктов,
 *   поэтому документ с испорченным пунктом всё равно показывает свой заголовок;
 * - пункты читаются только если ручного заголовка нет; отказ чтения (`строковый
 *   text`, неизвестное поле, дубликат `id`) — `undefined`, а не исключение:
 *   функция вызывается из дебаунс-цикла писателя и обязана быть тотальной.
 *
 * Чтение здесь не подчинено схеме (так же, как чтение тела в E4): документ
 * неизвестной версии показывается тем, что удалось прочитать, а «не
 * пересчитывать» решает единственный писатель `notes.title` (AD-35, AD-43).
 */
export function resolveNoteTitle(doc: Y.Doc): ResolvedNoteTitle {
  try {
    if (readDocumentNoteType(doc) !== 'CHECKLIST') {
      return readNormalizedNoteTitle(doc);
    }

    const manualTitle = readManualTitleIfPresent(doc);

    // Приоритет AC1: ручной заголовок решает без чтения пунктов — читать их
    // «заодно» значило бы отказывать в существующем заголовке из-за формы пункта.
    if (normalizeNoteTitle(manualTitle) !== null) {
      return deriveChecklistTitle({ manualTitle, items: [] });
    }

    // Пункт отдаёт `{ id, text }`, правилу нужен только `text`: второй передачи
    // через промежуточную копию нет.
    return deriveChecklistTitle({ manualTitle, items: readChecklistItems(doc) });
  } catch {
    // Документ не проходит v1 (корни не того типа, пункт без ULID `id`, `text`
    // строкой, дубликат `id`): значение не выдумываем (AD-38, AD-43). Писатель
    // такой ответ пропустит, экран покажет пустую строку.
    return undefined;
  }
}

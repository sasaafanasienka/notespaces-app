/**
 * Схема документа заметки v1 на границе (AC4, AD-4, AD-43).
 *
 * Что проверяется и почему именно так:
 * - набор корней: `meta`, `title` и ровно один корень контента (`body` для
 *   `TEXT`, `items` для `CHECKLIST`). Посторонний корень — документ вне схемы, а
 *   не «расширение»; два корня контента одновременно — тоже;
 * - `meta` обязателен: без него документ не несёт `schemaVersion`/`noteType`,
 *   то есть неизвестно, что в нём лежит;
 * - `schemaVersion` и `noteType` обязаны быть числом и строкой: подмена типа
 *   значения в `meta` — это документ вне схемы, а не «похожий» документ.
 *
 * Почему типы корней проверяются presence'ом, а не `instanceof`. В формате
 * обновления Yjs **имя** корня передаётся, а его класс — нет: читатель создаёт
 * корень как generic `AbstractType` и превращает его в `Y.Map`/`Y.Text`/
 * `Y.XmlFragment`/`Y.Array` только при первом `doc.get*`. Поэтому `instanceof`
 * после `applyUpdate` всегда даёт false, а после `doc.get*` — всегда true, и
 * проверять им нечего. Реальные различия, которые видны на границе: есть ли
 * корень, сколько их, и совпадает ли набор с типом заметки. Этого достаточно,
 * чтобы отвергнуть документ вне схемы до записи (AD-43); «угадать» класс корня
 * сверх этого формат не позволяет, и выдумывать проверку, которая всегда
 * проходит, было бы хуже, чем её отсутствие.
 *
 * Пустые `title`/`body`/`items` не кодируются в state update вообще (у пустого
 * типа нет операций), поэтому отсутствие этих корней в применённом документе —
 * норма, а не ошибка: они материализуются детерминированно по `noteType`
 * (`materializeDocumentRoots`), как и описано в пиновой фикстуре `yjsSchema`
 * («empty title/body roots are re-materialized by note document helpers after
 * rehydrate»).
 *
 * Функции этого модуля **материализуют** корни, которые в документе уже есть
 * (это единственный способ прочитать их через публичный API Yjs), но никогда не
 * создают отсутствующие: `doc.getMap('meta')` на документе без `meta` вернул бы
 * пустую карту и «исправил» бы документ, который обязан быть отвергнут.
 */

import * as Y from 'yjs';

/** Версия схемы документа, которую понимает эта сборка (AD-4, AD-43). */
export const DOCUMENT_SCHEMA_VERSION = 1;

/** Имена корней схемы v1. */
export const META_ROOT = 'meta';
export const TITLE_ROOT = 'title';
export const TEXT_ROOT = 'body';
/**
 * Корень чек-листа: `Y.Array` из `Y.Map` (E9-S1, AD-4).
 *
 * Guard этого модуля проверяет только присутствие корня: класс типа на границе
 * обновления не виден (см. шапку). Форма **элемента** — `id` (immutable ULID),
 * `text` (`Y.Text`), `checked` (boolean) и запрет неизвестных полей — живёт в
 * `content/checklist/item.ts`; здесь она не дублируется, иначе два описания
 * разошлись бы молча.
 */
export const CHECKLIST_ROOT = 'items';

/** Типы заметок, для которых у схемы v1 есть корень контента. */
export const DOCUMENT_NOTE_TYPES = ['TEXT', 'CHECKLIST'] as const;

const ALLOWED_ROOTS: ReadonlySet<string> = new Set([
  META_ROOT,
  TITLE_ROOT,
  TEXT_ROOT,
  CHECKLIST_ROOT,
]);

/** Разобранная схема документа: только то, что нужно guard'у и заголовку. */
export interface DocumentShape {
  readonly meta: Y.Map<unknown>;
  readonly schemaVersion: number;
  readonly noteType: string;
}

/**
 * Читает и проверяет форму документа v1; `null` — документ вне схемы (AD-43).
 */
export function readDocumentShape(doc: Y.Doc): DocumentShape | null {
  for (const root of doc.share.keys()) {
    if (!ALLOWED_ROOTS.has(root)) {
      return null;
    }
  }

  if (!doc.share.has(META_ROOT)) {
    return null;
  }

  // Корень уже существует, поэтому `getMap` не создаёт новый, а превращает
  // generic-тип в `Y.Map` — без этого `get` на нём не работает.
  const meta = doc.getMap<unknown>(META_ROOT);

  const schemaVersion = meta.get('schemaVersion');
  if (typeof schemaVersion !== 'number') {
    return null;
  }

  const noteType = meta.get('noteType');
  if (typeof noteType !== 'string') {
    return null;
  }

  if (doc.share.has(TITLE_ROOT)) {
    try {
      doc.getText(TITLE_ROOT);
    } catch {
      return null;
    }
  }

  const hasTextRoot = doc.share.has(TEXT_ROOT);
  const hasChecklistRoot = doc.share.has(CHECKLIST_ROOT);

  if (hasTextRoot && hasChecklistRoot) {
    return null;
  }

  if (noteType === 'TEXT') {
    if (hasChecklistRoot) {
      return null;
    }
    if (hasTextRoot) {
      doc.getXmlFragment(TEXT_ROOT);
    }
  } else if (noteType === 'CHECKLIST') {
    if (hasTextRoot) {
      return null;
    }
    if (hasChecklistRoot) {
      doc.getArray(CHECKLIST_ROOT);
    }
  } else if (hasTextRoot || hasChecklistRoot) {
    // Неизвестный тип с контентом: сам тип отвергнется как `TYPE_MISMATCH`,
    // но документ с корнем «чужого» типа персистить всё равно нельзя.
    return null;
  }

  return { meta, schemaVersion, noteType };
}

/**
 * `meta.schemaVersion` открытого документа или `null`, если документ не по схеме.
 *
 * Нужен гейту редактора (E4-S2): странице нельзя импортировать движок (AD-50), а
 * «известная схема» — это решение контентного слоя, а не страницы. Функция не
 * материализует корни и ничего не «исправляет»: `null` означает «показывать
 * read-only», а не «привести к v1».
 */
export function readDocumentSchemaVersion(doc: Y.Doc): number | null {
  const shape = readDocumentShape(doc);

  return shape === null ? null : shape.schemaVersion;
}

/**
 * Материализует пустые корни схемы v1 после применения state (AC5).
 *
 * Пустые `Y.Text`/`Y.XmlFragment`/`Y.Array` не попадают в закодированный state,
 * поэтому после `Y.applyUpdate` их в документе нет. Без этого шага чтение
 * снапшота давало бы документ без `title`/`body`, и `doc.getText('title')`
 * создавал бы корень уже во время чтения заголовка — то есть в другом месте и
 * без проверки схемы.
 *
 * Функция вызывается только после успешных guard'ов: у отвергнутого документа
 * ничего не достраивается.
 */
export function materializeDocumentRoots(doc: Y.Doc, noteType: string): void {
  doc.getText(TITLE_ROOT);

  if (noteType === 'TEXT') {
    doc.getXmlFragment(TEXT_ROOT);
  } else if (noteType === 'CHECKLIST') {
    doc.getArray(CHECKLIST_ROOT);
  }
}

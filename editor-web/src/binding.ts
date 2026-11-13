/**
 * Отображение документа между Yjs и ProseMirror (AD-4, AD-27, AD-43; AC1, AC2).
 *
 * Владелец контента — нативный `Y.Doc` (AD-27). Здесь живёт только зеркало:
 * чтение `Y.XmlFragment('body')` в ProseMirror-дерево, запись обратно и
 * `Y.Text('title')`. Ни персиста, ни соединений, ни решений «что хранить» этот
 * модуль не принимает.
 *
 * Почему чтение идёт через одноразовую копию, а не прямо по фрагменту. Проверено
 * пробой на `y-prosemirror` 1.3.7: на узле вне схемы v1
 * `yXmlFragmentToProseMirrorRootNode` **удаляет этот узел из Y.Doc** и теряет его
 * текст — так ведут себя неизвестный элемент, вложенный элемент, чужой mark и
 * `heading` с `level` 3 (последний ещё и создаётся как заголовок третьего
 * уровня). Отдать ему живой документ значило бы потерять чужой текст и нарушить
 * AC2. Поэтому сначала строится нормализованная копия (только узлы и marks v1,
 * текст непонятого — параграфом), а конверсию делает тот же `y-prosemirror`.
 * Исходный фрагмент не мутируется ни на одном пути.
 *
 * Почему после записи нужна канонизация marks. `prosemirrorToYXmlFragment`
 * кладёт атрибут mark'а как `mark.attrs`, то есть `{}` для mark'а без
 * атрибутов, а контракт 1.1.0 требует `true` или отсутствие. Канонизация
 * возвращает документ к контрактной форме; без неё нативный читатель увидел бы
 * `bold: {}` и был бы вынужден толковать это сам.
 */

import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror';
import type { Node as ProseMirrorNode } from 'prosemirror-model';
import * as Y from 'yjs';

import {
  EDITOR_BODY_ROOT,
  EDITOR_MARK_NAMES,
  EDITOR_META_ROOT,
  EDITOR_NOTE_TYPE,
  EDITOR_SCHEMA_VERSION,
  EDITOR_TITLE_ROOT,
  editorSchema,
  isEditorMarkName,
  parseHeadingLevel,
  type EditorHeadingLevel,
  type EditorMarkName,
} from './schema';

/** Кусок текста с одинаковым набором marks. */
interface TextRun {
  readonly text: string;
  readonly marks: readonly EditorMarkName[];
}

/** Как читать атрибут mark'а: контракт — `true`, `y-prosemirror` — `{}`. */
function isMarkOn(value: unknown): boolean {
  if (value === true || value === 1 || value === 'true') return true;

  return typeof value === 'object' && value !== null;
}

/** Локальный документ зеркала: корни схемы, `meta` и пустой параграф (UX-DR5). */
export function createEditorDocument(): Y.Doc {
  const doc = new Y.Doc();
  seedEditorDocument(doc);

  return doc;
}

/**
 * Достраивает зеркало до схемы v1: `meta`, `title`, один пустой `paragraph`.
 *
 * Ничего не перезаписывает: существующие `meta` и тело остаются как есть.
 */
export function seedEditorDocument(doc: Y.Doc): void {
  doc.transact(() => {
    const meta = doc.getMap<unknown>(EDITOR_META_ROOT);

    if (!meta.has('schemaVersion')) meta.set('schemaVersion', EDITOR_SCHEMA_VERSION);
    if (!meta.has('noteType')) meta.set('noteType', EDITOR_NOTE_TYPE);

    // Корень заголовка материализуется тем же проходом, что и тело: пустой
    // `Y.Text` не кодируется в state, и без этого шага поле заголовка читало бы
    // документ, которого нет.
    doc.getText(EDITOR_TITLE_ROOT);

    const body = doc.getXmlFragment(EDITOR_BODY_ROOT);
    if (body.length === 0) body.insert(0, [new Y.XmlElement('paragraph')]);
  });
}

/**
 * Читает тело в ProseMirror-дерево (AC1, AC2).
 *
 * Узлы вне схемы v1 не создаются: их текст становится параграфом, mark'и вне
 * четырёх выбрасываются, `heading` с чужим уровнем — параграф. Исключений нет
 * по построению: нормализация не бросает, а конверсия получает только чистый
 * документ.
 */
export function readEditorDoc(fragment: Y.XmlFragment): ProseMirrorNode {
  const scratch = new Y.Doc();
  const target = scratch.getXmlFragment(EDITOR_BODY_ROOT);

  scratch.transact(() => {
    copyBlocks(fragment, target);
    if (target.length === 0) target.insert(0, [new Y.XmlElement('paragraph')]);
  });

  const doc = yXmlFragmentToProseMirrorRootNode(target, editorSchema);
  scratch.destroy();

  return doc;
}

/**
 * Записывает ProseMirror-дерево в `Y.XmlFragment` (AC1).
 *
 * Запись идёт `y-prosemirror`, затем marks канонизируются к контрактной форме
 * `true`/отсутствие.
 */
export function writeEditorDoc(fragment: Y.XmlFragment, doc: ProseMirrorNode): void {
  prosemirrorToYXmlFragment(doc, fragment);
  canonicalizeEditorMarks(fragment);
}

/** Заголовок из `Y.Text('title')` (AD-26: источник — документ, не колонка). */
export function readTitle(title: Y.Text): string {
  return title.toString();
}

/** Пишет заголовок в `Y.Text('title')`, не оставляя пустых вставок. */
export function replaceTitle(title: Y.Text, value: string): void {
  const apply = () => {
    const current = title.toString();
    if (current === value) return;

    title.delete(0, title.length);
    if (value !== '') title.insert(0, value);
  };

  if (title.doc !== null) title.doc.transact(apply);
  else apply();
}

/** Копирует блоки в нормализованном виде: только `paragraph`/`heading` 1|2. */
function copyBlocks(source: Y.XmlFragment, target: Y.XmlFragment): void {
  for (const child of source.toArray()) {
    if (child instanceof Y.XmlElement) {
      target.insert(target.length, [normalizeBlock(child)]);

      continue;
    }

    if (child instanceof Y.XmlText) {
      target.insert(target.length, [elementWithRuns('paragraph', null, textRuns(child))]);
    }
  }
}

/** Один ребёнок фрагмента → разрешённый блок (AC2). */
function normalizeBlock(element: Y.XmlElement): Y.XmlElement {
  if (element.nodeName === 'paragraph') {
    return elementWithRuns('paragraph', null, inlineRuns(element));
  }

  if (element.nodeName === 'heading') {
    const level = parseHeadingLevel(element.getAttribute('level'));
    if (level !== null) return elementWithRuns('heading', level, inlineRuns(element));
  }

  // Неизвестный элемент и заголовок с чужим уровнем: текст сохраняется
  // параграфом, сам узел вне схемы v1 не создаётся.
  return elementWithRuns('paragraph', null, fallbackRuns(element));
}

/** Блок с одним `Y.XmlText` из кусков текста. */
function elementWithRuns(
  name: 'paragraph' | 'heading',
  level: EditorHeadingLevel | null,
  runs: readonly TextRun[],
): Y.XmlElement {
  const element = new Y.XmlElement(name);
  if (name === 'heading' && level !== null) setLevelAttribute(element, level);

  const text = xmlTextFromRuns(runs);
  if (text !== null) element.insert(0, [text]);

  return element;
}

/**
 * Пишет `level` числом, как требует контракт.
 *
 * `Y.XmlElement.setAttribute` в типах ждёт строку, а `documentSchema` описывает
 * `level` целым числом (1|2). Хранить `'2'` значило бы разойтись с контрактом,
 * поэтому приведение типа локальное и объяснено здесь, а не размазано по коду.
 */
function setLevelAttribute(element: Y.XmlElement, level: EditorHeadingLevel): void {
  const writer = element as unknown as Y.XmlElement<{ level: number }>;
  writer.setAttribute('level', level);
}

/** `Y.XmlText` из кусков; `null`, если текста нет (пустой блок). */
function xmlTextFromRuns(runs: readonly TextRun[]): Y.XmlText | null {
  const delta = runs
    .filter((run) => run.text !== '')
    .map((run) => ({
      insert: run.text,
      ...(run.marks.length > 0
        ? { attributes: Object.fromEntries(run.marks.map((mark) => [mark, true])) }
        : {}),
    }));

  if (delta.length === 0) return null;

  const text = new Y.XmlText();
  text.applyDelta(delta);

  return text;
}

/** Дети блока: `Y.XmlText` — по дельтам, вложенный элемент — текстом (AC2). */
function inlineRuns(element: Y.XmlElement): TextRun[] {
  const runs: TextRun[] = [];

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      runs.push(...textRuns(child));

      continue;
    }

    if (child instanceof Y.XmlElement) {
      const text = plainText(child);
      if (text !== '') runs.push({ text, marks: [] });
    }
  }

  return runs;
}

/** Весь текст блока без разметки — последний резерв сохранения текста (AC2). */
function fallbackRuns(element: Y.XmlElement): TextRun[] {
  const runs = inlineRuns(element);
  if (runs.length > 0) return runs;

  const text = plainText(element);

  return text === '' ? [] : [{ text, marks: [] }];
}

/** Дельта `Y.XmlText` → куски, только разрешённые marks (AC2). */
function textRuns(text: Y.XmlText): TextRun[] {
  const runs: TextRun[] = [];
  const delta = text.toDelta() as readonly {
    insert?: unknown;
    attributes?: Record<string, unknown>;
  }[];

  for (const op of delta) {
    if (typeof op.insert !== 'string' || op.insert === '') continue;

    const attributes = op.attributes ?? {};
    const marks = EDITOR_MARK_NAMES.filter((name) => isMarkOn(attributes[name]));

    runs.push({ text: op.insert, marks });
  }

  return runs;
}

/** Простой текст элемента (без marks): используется только для чужих узлов. */
function plainText(element: Y.XmlElement): string {
  let text = '';

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) text += child.toString();
    else if (child instanceof Y.XmlElement) text += plainText(child);
  }

  return text;
}

/**
 * Приводит marks к контрактной форме: `true` или отсутствие (AC1).
 *
 * Нужна не только после `writeEditorDoc`: живой `ySyncPlugin` пишет mark-атрибуты
 * сам и кладёт `{}`, поэтому `main.ts` зовёт эту функцию после каждой правки.
 * Функция идемпотентна: на каноническом документе она не делает ни одной
 * операции и не зацикливает наблюдателей.
 */
export function canonicalizeEditorMarks(fragment: Y.XmlFragment): void {
  for (const child of fragment.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;

    for (const inline of child.toArray()) {
      if (inline instanceof Y.XmlText) canonicalizeTextMarks(inline);
    }
  }
}

function canonicalizeTextMarks(text: Y.XmlText): void {
  const delta = text.toDelta() as readonly {
    insert?: unknown;
    attributes?: Record<string, unknown>;
  }[];
  let index = 0;

  for (const op of delta) {
    if (typeof op.insert !== 'string') {
      index += 1;

      continue;
    }

    const attributes = op.attributes ?? {};
    const fix: Record<string, true | null> = {};

    for (const [name, value] of Object.entries(attributes)) {
      if (!isEditorMarkName(name)) fix[name] = null;
      else if (value !== true) fix[name] = true;
    }

    if (Object.keys(fix).length > 0) text.format(index, op.insert.length, fix);
    index += op.insert.length;
  }
}

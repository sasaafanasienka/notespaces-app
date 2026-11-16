/**
 * Разбор `Y.XmlFragment('body')` в блоки для нативного read-only рендера
 * (E3-S6, AC3, AC4; AD-27, AD-41, AD-43).
 *
 * Зачем отдельное чистое ядро, а не обход фрагмента в JSX. Рендерера в
 * закреплённом стеке нет (инвариант 3), поэтому правило разбора обязано жить в
 * функции без React и проверяться тестом на тестовых документах. Заодно это
 * единственное место, где документ превращается в данные экрана: компонент
 * `NoteBody` только раскладывает готовые блоки, а не читает Yjs (AD-27).
 *
 * Что считается блоком. Ровно один блок на одного ребёнка фрагмента, поэтому
 * `blocks.length === fragment.length` — это инвариант AC4, а не совпадение.
 * Неизвестный элемент не «пропадает» из счёта: он становится параграфом со
 * своим текстом, а факт фиксируется типизированным предупреждением (AD-38:
 * неизвестное не подменяется известным молча, но и не роняет экран). Ни одна
 * ветка этого модуля не бросает: экран открытой заметки не имеет права упасть
 * из-за одного чужого узла в документе.
 *
 * Схема v1 (AD-43) знает два вида блоков: `paragraph` и `heading` с атрибутом
 * `level` 1 или 2. Заголовок с другим уровнем — не «почти заголовок», а
 * неизвестный элемент: он рендерится параграфом с предупреждением, потому что
 * подставлять ему уровень «на глаз» значило бы показать не тот документ.
 * Marks (`bold`/`italic`/`underline`/`strike`) приходят атрибутами `Y.XmlText`
 * и читаются из `toDelta()`: это единственный публичный способ увидеть
 * форматирование, не разбирая внутренние структуры Yjs.
 *
 * Чего здесь нет: ни заголовка (он живёт в `Y.Text('title')`, AD-26), ни
 * чек-листа (`items` — предмет эпика checklist), ни записи в документ. Модуль
 * только читает.
 */

import * as Y from 'yjs';

import { TEXT_ROOT, TITLE_ROOT } from '@/shared/lib/content';

/** Marks, которые умеет показать экран (AC4). */
export const NOTE_TEXT_MARKS = ['bold', 'italic', 'underline', 'strike'] as const;

export type NoteTextMark = (typeof NOTE_TEXT_MARKS)[number];

/** Кусок текста с одинаковым набором marks. */
export interface NoteTextSpan {
  /** Текст куска; пустых кусков в блоках не бывает. */
  readonly text: string;
  /** Применённые marks в порядке `NOTE_TEXT_MARKS`; пустой массив — без marks. */
  readonly marks: readonly NoteTextMark[];
}

/** Параграф тела (AC4). */
export interface NoteParagraphBlock {
  readonly kind: 'paragraph';
  readonly spans: readonly NoteTextSpan[];
}

/** Заголовок H1/H2 тела (AC4); других уровней схема v1 не знает. */
export interface NoteHeadingBlock {
  readonly kind: 'heading';
  readonly level: 1 | 2;
  readonly spans: readonly NoteTextSpan[];
}

export type NoteBodyBlock = NoteParagraphBlock | NoteHeadingBlock;

/** Закрытый набор предупреждений разбора: типизированное «непонятое» (AC4). */
export const NOTE_BODY_WARNING_CODES = [
  /** Элемент с незнакомым `nodeName` — текст показан параграфом. */
  'unknown-element',
  /** `heading` с `level` вне 1/2 — показан параграфом. */
  'unknown-heading-level',
  /** Атрибут, которого нет в схеме v1; текст сохранён, атрибут проигнорирован. */
  'unknown-attribute',
  /** Текст прямо во фрагменте, без элемента: показан параграфом. */
  'unexpected-text',
  /** Узел, у которого нет текста (hook и подобное): параграф остаётся пустым. */
  'unsupported-child',
  /** Embed в `toDelta()` (не текст): пропущен, остальной текст сохранён. */
  'unsupported-insert',
] as const;

export type NoteBodyWarningCode = (typeof NOTE_BODY_WARNING_CODES)[number];

/** Предупреждение разбора: код и место. `detail` — только имя узла/атрибута. */
export interface NoteBodyWarning {
  readonly code: NoteBodyWarningCode;
  readonly detail: string;
}

/** Результат разбора фрагмента (AC4). */
export interface NoteBodyDocument {
  /** Блоки в порядке фрагмента; длина равна `fragment.length`. */
  readonly blocks: readonly NoteBodyBlock[];
  /** Типизированные предупреждения; пустой массив — документ понят целиком. */
  readonly warnings: readonly NoteBodyWarning[];
}

/** Пустое тело: фрагмента нет или он пуст. Ссылка стабильна. */
export const EMPTY_NOTE_BODY: NoteBodyDocument = { blocks: [], warnings: [] };

/**
 * Сырой текст `Y.Text('title')` из документа (AC3).
 *
 * Источник — `Y.Text('title')`, а **не** `notes.title` (AD-26): колонка —
 * производная с дебаунсом 300 мс, и открытая заметка обязана показывать
 * документ, а не отставшую копию. Значение возвращается как есть (без `trim`):
 * это чтение текста, а не решение «какой заголовок у заметки».
 *
 * «Какой заголовок» решает контентный слой (`resolveNoteTitle`, E9-S4): у
 * `CHECKLIST` ручного текста нет, и заголовком становится первый непустой пункт,
 * поэтому экран берёт значение оттуда, а не отсюда. Эта функция остаётся тем, кому
 * нужен именно сырой текст корня (и существующим ожиданиям E4).
 */
export function readNoteTitle(doc: Y.Doc): string {
  return doc.getText(TITLE_ROOT).toString();
}

/**
 * Разбирает фрагмент тела в блоки (AC4).
 *
 * Ошибок не бывает по построению: всё непонятое фиксируется предупреждением, а
 * текст, который удалось прочитать, остаётся на экране.
 */
export function readNoteBody(fragment: Y.XmlFragment): NoteBodyDocument {
  const blocks: NoteBodyBlock[] = [];
  const warnings: NoteBodyWarning[] = [];

  for (const child of fragment.toArray()) {
    blocks.push(toBlock(child, warnings));
  }

  return { blocks, warnings };
}

/** Один ребёнок фрагмента → ровно один блок (инвариант AC4). */
function toBlock(
  child: Y.XmlElement | Y.XmlText | Y.XmlHook,
  warnings: NoteBodyWarning[],
): NoteBodyBlock {
  if (child instanceof Y.XmlElement) {
    if (child.nodeName === 'paragraph') {
      return { kind: 'paragraph', spans: readInline(child, warnings) };
    }

    if (child.nodeName === 'heading') {
      const level = readHeadingLevel(child);

      if (level !== null) {
        return { kind: 'heading', level, spans: readInline(child, warnings) };
      }

      warnings.push({
        code: 'unknown-heading-level',
        detail: describeAttribute(child.getAttribute('level')),
      });

      return { kind: 'paragraph', spans: readInline(child, warnings) };
    }

    // Незнакомый элемент: его текст показывается параграфом, а не теряется.
    warnings.push({ code: 'unknown-element', detail: child.nodeName });

    return { kind: 'paragraph', spans: readInline(child, warnings) };
  }

  if (child instanceof Y.XmlText) {
    // Текст прямо во фрагменте схемой v1 не предусмотрен, но показать его
    // можно и нужно: пустой параграф был бы потерей контента. В предупреждение
    // контент не копируется (AD-39): только код и факт узла.
    warnings.push({ code: 'unexpected-text', detail: 'text' });

    return { kind: 'paragraph', spans: spansOfText(child, warnings) };
  }

  warnings.push({ code: 'unsupported-child', detail: describeChild(child) });

  return { kind: 'paragraph', spans: [] };
}

/** `level` заголовка: 1 или 2; `null` — вне схемы v1 (атрибут мог быть числом). */
function readHeadingLevel(element: Y.XmlElement): 1 | 2 | null {
  const raw = element.getAttribute('level') as unknown;
  const value = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : Number.NaN;

  if (value === 1) return 1;
  if (value === 2) return 2;

  return null;
}

/** Дети блока: `Y.XmlText` — по дельтам, вложенный элемент — текстом (AC4). */
function readInline(element: Y.XmlElement, warnings: NoteBodyWarning[]): NoteTextSpan[] {
  const spans: NoteTextSpan[] = [];

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      spans.push(...spansOfText(child, warnings));

      continue;
    }

    if (child instanceof Y.XmlElement) {
      // Вложенные элементы схемой v1 не описаны. Текст сохраняется, чтобы
      // параграф не оказался пустым на ровном месте.
      warnings.push({ code: 'unknown-element', detail: child.nodeName });

      const text = plainText(child);

      if (text !== '') {
        spans.push({ text, marks: [] });
      }

      continue;
    }

    warnings.push({ code: 'unsupported-child', detail: describeChild(child) });
  }

  return spans;
}

/** Дельта `Y.XmlText` → куски с marks; embed'ы пропускаются с предупреждением. */
function spansOfText(text: Y.XmlText, warnings: NoteBodyWarning[]): NoteTextSpan[] {
  const spans: NoteTextSpan[] = [];

  for (const op of text.toDelta() as readonly {
    insert?: unknown;
    attributes?: Record<string, unknown>;
  }[]) {
    if (typeof op.insert !== 'string') {
      warnings.push({ code: 'unsupported-insert', detail: typeof op.insert });

      continue;
    }

    if (op.insert === '') {
      continue;
    }

    const attributes = op.attributes ?? {};
    const marks = readMarks(attributes, warnings);

    spans.push({ text: op.insert, marks });
  }

  return spans;
}

/** Читает marks из атрибутов дельты; чужие атрибуты дают предупреждение. */
function readMarks(
  attributes: Record<string, unknown>,
  warnings: NoteBodyWarning[],
): NoteTextMark[] {
  const marks: NoteTextMark[] = [];

  for (const [name, value] of Object.entries(attributes)) {
    if ((NOTE_TEXT_MARKS as readonly string[]).includes(name)) {
      if (isTruthyMark(value)) {
        marks.push(name as NoteTextMark);
      }

      continue;
    }

    warnings.push({ code: 'unknown-attribute', detail: name });
  }

  return marks;
}

/** `true`, `1` и `'true'` — включённый mark; остальное — выключенный (AC4). */
function isTruthyMark(value: unknown): boolean {
  return value === true || value === 1 || value === 'true';
}

/**
 * Простой текст элемента, без разметки.
 *
 * `Y.XmlElement.toString()` (`<mark>текст</mark>`) для экрана не годится: это
 * XML, а не текст. Поэтому обход рекурсивный, а форматирование теряется
 * осознанно — вложенные элементы схемой v1 не описаны, и показывать их теги
 * пользователю было бы хуже, чем показать текст без marks.
 */
function plainText(element: Y.XmlElement): string {
  let text = '';

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      text += child.toString();

      continue;
    }

    if (child instanceof Y.XmlElement) {
      text += plainText(child);
    }
  }

  return text;
}

/** Как назвать значение атрибута в предупреждении: без контента, только значение. */
function describeAttribute(value: unknown): string {
  if (value === undefined) return 'missing';

  return typeof value === 'string' ? value : String(value);
}

/** Имя узла для предупреждения: у hook'а нет `nodeName`, но есть конструктор. */
function describeChild(child: unknown): string {
  if (typeof child === 'object' && child !== null && 'constructor' in child) {
    return child.constructor.name;
  }

  return typeof child;
}

/**
 * Имя корня тела для `doc.getXmlFragment` (AD-43).
 *
 * Реэкспорт из контентного слоя, чтобы у схемы остался один владелец: второй
 * литерал `'body'` в экране разошёлся бы с guard'ом схемы молча.
 */
export { TEXT_ROOT as NOTE_BODY_ROOT, TITLE_ROOT as NOTE_TITLE_ROOT };

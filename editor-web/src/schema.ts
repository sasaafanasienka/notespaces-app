/**
 * Схема ProseMirror ровно v1 (AD-4, AD-43; E4-S1 AC1–AC3).
 *
 * Что здесь является контрактом, а что — деталью. Контракт: два вида блоков
 * (`paragraph` и `heading` с `level` 1|2) и ровно четыре mark'а (`bold`,
 * `italic`, `underline`, `strike`), как в
 * `contracts/releases/1.1.0/asyncapi.yaml` → `x-notespaces-protocol.documentSchema`.
 * Деталь: имена DOM-тегов и то, как разметка ложится в `Y.XmlText`, — этим
 * владеет `binding.ts`.
 *
 * Почему `level` проверяется кодом, а не схемой. ProseMirror не валидирует
 * значения атрибутов: `schema.nodes.heading.create({ level: 3 })` создаст
 * заголовок третьего уровня молча. Поэтому уровень разрешён только через
 * `parseHeadingLevel`/`headingNode`, а `parseDOM` знает лишь `h1`/`h2`: узел вне
 * v1 не появляется ни из разметки, ни из кода.
 *
 * Почему разбор HTML живёт здесь, а не в `prosemirror-model`'s `DOMParser`.
 * `DOMParser` требует DOM, а тесты редактора идут в `environment: 'node'`
 * (NFR2), и вставка обязана быть проверяемой без браузера. Заодно санитайзер не
 * строит DOM из чужой разметки: `<script>` не исполняется по построению, а не
 * «потому что браузер не выполнит вставленный через innerHTML скрипт».
 */

import {
  Fragment,
  Schema,
  Slice,
  type MarkSpec,
  type Node as ProseMirrorNode,
  type NodeSpec,
} from 'prosemirror-model';

/** Версия схемы документа, которую понимает бандл (AD-4, AD-43). */
export const EDITOR_SCHEMA_VERSION = 1;

/** Тип заметки, для которого существует корень `body` (контракт 1.1.0). */
export const EDITOR_NOTE_TYPE = 'TEXT';

/** Имена корней документа по контракту 1.1.0. */
export const EDITOR_META_ROOT = 'meta';
export const EDITOR_TITLE_ROOT = 'title';
export const EDITOR_BODY_ROOT = 'body';

/** Разрешённые уровни заголовка: ровно 1 и 2 (AC2). */
export const EDITOR_HEADING_LEVELS = [1, 2] as const;

export type EditorHeadingLevel = (typeof EDITOR_HEADING_LEVELS)[number];

/** Разрешённые элементы тела, в порядке контракта (AC2). */
export const EDITOR_ELEMENT_NAMES = ['paragraph', 'heading'] as const;

export type EditorElementName = (typeof EDITOR_ELEMENT_NAMES)[number];

/** Разрешённые marks, ровно четыре (AC2). */
export const EDITOR_MARK_NAMES = ['bold', 'italic', 'underline', 'strike'] as const;

export type EditorMarkName = (typeof EDITOR_MARK_NAMES)[number];

const INLINE_CONTENT = 'inline*';

const NODE_SPECS: Record<EditorElementName, NodeSpec> = {
  paragraph: {
    content: INLINE_CONTENT,
    group: 'block',
    parseDOM: [{ tag: 'p' }],
    toDOM: () => ['p', 0],
  },
  heading: {
    content: INLINE_CONTENT,
    group: 'block',
    defining: true,
    attrs: { level: { default: 1 } },
    parseDOM: EDITOR_HEADING_LEVELS.map((level) => ({ tag: `h${level}`, attrs: { level } })),
    toDOM: (node) => [`h${String(node.attrs.level)}`, 0],
  },
};

const MARK_SPECS: Record<EditorMarkName, MarkSpec> = {
  bold: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }], toDOM: () => ['strong', 0] },
  italic: { parseDOM: [{ tag: 'em' }, { tag: 'i' }], toDOM: () => ['em', 0] },
  underline: { parseDOM: [{ tag: 'u' }], toDOM: () => ['u', 0] },
  strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }], toDOM: () => ['s', 0] },
};

/** Схема редактора: `doc` + два блока + `text`, четыре mark'а. */
export const editorSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: NODE_SPECS.paragraph,
    heading: NODE_SPECS.heading,
    text: { group: 'inline' },
  },
  marks: MARK_SPECS,
});

/** Является ли имя элемента разрешённым схемой v1. */
export function isEditorElementName(value: string): value is EditorElementName {
  return (EDITOR_ELEMENT_NAMES as readonly string[]).includes(value);
}

/** Является ли имя mark'а разрешённым схемой v1. */
export function isEditorMarkName(value: string): value is EditorMarkName {
  return (EDITOR_MARK_NAMES as readonly string[]).includes(value);
}

/**
 * Уровень заголовка: `1` или `2`; всё остальное — `null` (вне схемы v1).
 *
 * Принимает и число, и строку: `Y.XmlElement.getAttribute` возвращает то, что
 * положил писатель, а `setAttribute('level', 1)` и `setAttribute('level', '1')`
 * дают разный тип при одном смысле.
 */
export function parseHeadingLevel(value: unknown): EditorHeadingLevel | null {
  const numeric =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;

  if (numeric === 1) return 1;
  if (numeric === 2) return 2;

  return null;
}

/** Пустой параграф: с него начинается пустая заметка в правке (UX-DR5). */
export function emptyParagraph(): ProseMirrorNode {
  return editorSchema.node('paragraph');
}

/** Блок `paragraph` из готового inline-содержимого. */
export function paragraphNode(content: readonly ProseMirrorNode[] = []): ProseMirrorNode {
  return editorSchema.nodes.paragraph.create(null, content);
}

/**
 * Блок `heading` из готового inline-содержимого.
 *
 * Уровень вне `1|2` не подменяется «ближайшим»: вызывающий обязан был получить
 * его из `parseHeadingLevel`. Здесь — последняя линия: параграф вместо
 * заголовка, чтобы узел вне v1 не появился даже при ошибке вызывающего.
 */
export function headingNode(
  level: EditorHeadingLevel,
  content: readonly ProseMirrorNode[] = [],
): ProseMirrorNode {
  if (level !== 1 && level !== 2) return paragraphNode(content);

  return editorSchema.nodes.heading.create({ level }, content);
}

/** Пометки разрешённых mark'ов в каноническом порядке (AC2). */
export function markInstances(names: readonly EditorMarkName[]) {
  return EDITOR_MARK_NAMES.filter((name) => names.includes(name)).map((name) =>
    editorSchema.marks[name].create(),
  );
}

/** Кусок текста с одинаковым набором marks. */
interface TextRun {
  readonly text: string;
  readonly marks: readonly EditorMarkName[];
}

/** Черновик блока на время разбора разметки. */
interface BlockDraft {
  readonly kind: EditorElementName;
  readonly level: EditorHeadingLevel | null;
  readonly runs: TextRun[];
}

const BLOCK_TAGS: ReadonlySet<string> = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

/** Содержимое этих элементов не попадает в документ вообще (AC3). */
const SKIPPED_TAGS: ReadonlySet<string> = new Set([
  'base',
  'embed',
  'head',
  'iframe',
  'link',
  'math',
  'meta',
  'noscript',
  'object',
  'script',
  'style',
  'svg',
  'template',
  'title',
]);

/** Void-теги: закрывающего тега нет, вложенности нет. */
const VOID_TAGS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

const MARK_BY_TAG: Readonly<Record<string, EditorMarkName>> = {
  b: 'bold',
  strong: 'bold',
  i: 'italic',
  em: 'italic',
  u: 'underline',
  s: 'strike',
  strike: 'strike',
  del: 'strike',
};

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  copy: '©',
  gt: '>',
  hellip: '…',
  laquo: '«',
  lt: '<',
  mdash: '—',
  nbsp: '\u00a0',
  ndash: '–',
  quot: '"',
  raquo: '»',
  reg: '®',
  trade: '™',
  times: '×',
};

/** Один проход по разметке: текстовые куски и переходы блоков. */
class HtmlToBlocks {
  private readonly blocks: BlockDraft[] = [];
  private readonly markStack: EditorMarkName[] = [];
  private current: BlockDraft | null = null;

  parse(html: string): ProseMirrorNode[] {
    let index = 0;

    while (index < html.length) {
      const open = html.indexOf('<', index);

      if (open === -1) {
        this.appendText(html.slice(index));

        break;
      }

      if (open > index) this.appendText(html.slice(index, open));

      const next = this.readTag(html, open);
      if (next === null) {
        // Незакрытый `<` — это текст, а не тег: потерять его было бы потерей текста.
        this.appendText(html.slice(open));

        break;
      }

      index = next;
    }

    this.closeBlock();

    if (this.blocks.length === 0) {
      this.blocks.push({ kind: 'paragraph', level: null, runs: [] });
    }

    return this.blocks.map((block) => this.toNode(block));
  }

  /** Разбирает тег начиная с `<`; возвращает позицию сразу после него. */
  private readTag(html: string, start: number): number | null {
    if (html.startsWith('<!--', start)) {
      const end = html.indexOf('-->', start + 4);

      return end === -1 ? null : end + 3;
    }

    const close = html.indexOf('>', start);
    if (close === -1) return null;

    const raw = html.slice(start + 1, close).trim();
    const isClosing = raw.startsWith('/');
    const selfClosing = raw.endsWith('/');
    const body = selfClosing ? raw.slice(0, -1).trim() : raw;
    const name = /^\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(body)?.[1]?.toLowerCase();

    if (name === undefined) {
      // `<!doctype>`, `<?xml?>` и прочее: тег не даёт ни текста, ни блока.
      return close + 1;
    }

    const voidTag = !isClosing && VOID_TAGS.has(name);

    if (SKIPPED_TAGS.has(name)) {
      // У void-тега (`meta`, `link`, `base`) закрывающего тега не бывает:
      // поиск `</meta>` увёл бы разбор до конца документа и потерял бы текст.
      if (!isClosing && !selfClosing && !voidTag) return this.skipElement(html, close + 1, name);

      return close + 1;
    }

    if (isClosing) {
      this.closeTag(name);
    } else {
      this.openTag(name, selfClosing || voidTag);
    }

    return close + 1;
  }

  /** Пропускает содержимое `script`/`style`/`iframe` до закрывающего тега. */
  private skipElement(html: string, from: number, name: string): number {
    const closing = new RegExp(`</\\s*${name}\\b`, 'i');
    const match = closing.exec(html.slice(from));
    if (match === null) return html.length;

    const end = html.indexOf('>', from + match.index);

    return end === -1 ? html.length : end + 1;
  }

  private openTag(name: string, selfClosing: boolean): void {
    const mark = MARK_BY_TAG[name];

    if (mark !== undefined) {
      if (!selfClosing) this.markStack.push(mark);

      return;
    }

    if (name === 'br') {
      // Схема v1 не знает `hard_break`, поэтому перенос строки — граница блока.
      this.closeBlock();

      return;
    }

    if (!BLOCK_TAGS.has(name)) {
      // Неизвестный inline-тег: тег выбрасывается, текст остаётся (AC3).
      return;
    }

    this.closeBlock();
    this.current = {
      kind: name === 'h1' || name === 'h2' ? 'heading' : 'paragraph',
      level: name === 'h1' ? 1 : name === 'h2' ? 2 : null,
      runs: [],
    };
  }

  private closeTag(name: string): void {
    const mark = MARK_BY_TAG[name];

    if (mark !== undefined) {
      const position = this.markStack.lastIndexOf(mark);
      if (position !== -1) this.markStack.splice(position, 1);

      return;
    }

    if (BLOCK_TAGS.has(name)) this.closeBlock();
  }

  private appendText(raw: string): void {
    if (raw === '') return;

    const text = collapseWhitespace(decodeEntities(raw));
    if (text === '') return;

    if (this.current === null) {
      // Текст между блоками — не повод терять его: он становится параграфом.
      if (text.trim() === '') return;

      this.current = { kind: 'paragraph', level: null, runs: [] };
    }

    this.current.runs.push({ text, marks: [...this.markStack] });
  }

  private closeBlock(): void {
    const draft = this.current;
    this.current = null;

    if (draft === null) return;

    const runs = trimRuns(mergeRuns(draft.runs));
    if (runs.length === 0) return;

    this.blocks.push({ ...draft, runs });
  }

  private toNode(block: BlockDraft): ProseMirrorNode {
    const inline = block.runs
      .filter((run) => run.text !== '')
      .map((run) => editorSchema.text(run.text, markInstances(run.marks)));

    return block.kind === 'heading' && block.level !== null
      ? headingNode(block.level, inline)
      : paragraphNode(inline);
  }
}

/** Разбирает HTML в документ схемы v1 (AC3). Никогда не бросает. */
export function parseHtmlToDoc(html: string): ProseMirrorNode {
  const blocks = new HtmlToBlocks().parse(html);

  return editorSchema.nodes.doc.create(null, Fragment.fromArray(blocks));
}

/**
 * HTML из буфера → срез для `tr.replaceSelection`.
 *
 * `Slice.maxOpen` склеивает первый и последний блок с окружением: вставка посреди
 * параграфа не разрывает его на три части.
 */
export function htmlToSlice(html: string): Slice {
  return Slice.maxOpen(parseHtmlToDoc(html).content);
}

/** Простой текст из буфера → срез: пустая строка — граница блока (AC3). */
export function plainTextToSlice(text: string): Slice {
  const paragraphs = text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((chunk) =>
      chunk
        .split('\n')
        .map((line) => escapeHtmlText(line))
        .join('<br>'),
    );

  return htmlToSlice(paragraphs.map((paragraph) => `<p>${paragraph}</p>`).join(''));
}

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const ENTITY_PATTERN = /&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g;

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;

  return text.replace(ENTITY_PATTERN, (match, body: string) => {
    if (body.startsWith('#')) {
      const numeric =
        body.startsWith('#x') || body.startsWith('#X')
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);

      if (!Number.isFinite(numeric) || numeric < 1 || numeric > 0x10ffff) return match;

      return String.fromCodePoint(numeric);
    }

    return NAMED_ENTITIES[body] ?? match;
  });
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ');
}

/** Склеивает соседние куски с одинаковыми marks: одна строка — один run. */
function mergeRuns(runs: readonly TextRun[]): TextRun[] {
  const merged: TextRun[] = [];

  for (const run of runs) {
    const previous = merged[merged.length - 1];

    if (previous !== undefined && sameMarks(previous.marks, run.marks)) {
      merged[merged.length - 1] = { text: previous.text + run.text, marks: previous.marks };

      continue;
    }

    merged.push(run);
  }

  return merged;
}

function sameMarks(left: readonly EditorMarkName[], right: readonly EditorMarkName[]): boolean {
  return left.length === right.length && left.every((mark, index) => mark === right[index]);
}

/** Снимает пробелы по краям блока, не трогая marks и внутренние пробелы. */
function trimRuns(runs: readonly TextRun[]): TextRun[] {
  const joined = runs.map((run) => run.text).join('');
  const start = joined.length - joined.trimStart().length;
  const end = joined.trimEnd().length;

  if (start >= end) return [];

  const trimmed: TextRun[] = [];
  let offset = 0;

  for (const run of runs) {
    const runStart = offset;
    const runEnd = runStart + run.text.length;
    offset = runEnd;

    const from = Math.max(runStart, start);
    const to = Math.min(runEnd, end);

    if (from >= to) continue;

    const text = run.text.slice(from - runStart, to - runStart);
    if (text === '') continue;

    trimmed.push({ text, marks: run.marks });
  }

  return trimmed;
}

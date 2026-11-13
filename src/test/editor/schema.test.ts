/**
 * Схема ровно v1 (E4-S1, AC2).
 *
 * Тест доказывает две вещи, которых нельзя увидеть глазами: набор узлов и marks
 * бандла совпадает с контрактом 1.1.0, а `heading` не может стать третьим
 * уровнем ни через разметку, ни через конструктор. Версия схемы и имена корней
 * сверяются с нативным контентным слоем: второй литерал разошёлся бы с guard'ом
 * схемы молча (AD-43).
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  DOCUMENT_SCHEMA_VERSION,
  META_ROOT,
  TEXT_ROOT,
  TITLE_ROOT,
} from '@/shared/lib/content/document/schema';

import {
  EDITOR_BODY_ROOT,
  EDITOR_ELEMENT_NAMES,
  EDITOR_HEADING_LEVELS,
  EDITOR_MARK_NAMES,
  EDITOR_META_ROOT,
  EDITOR_NOTE_TYPE,
  EDITOR_SCHEMA_VERSION,
  EDITOR_TITLE_ROOT,
  editorSchema,
  parseHtmlToDoc,
  parseHeadingLevel,
  headingNode,
  paragraphNode,
} from '../../../editor-web/src/schema';

const CONTRACT_PATH = fileURLToPath(
  new URL('../../../contracts/releases/1.1.0/asyncapi.yaml', import.meta.url),
);

/** Секция `documentSchema:` пинового контракта — без YAML-парсера (его нет в стеке). */
function documentSchemaBlock(): string {
  const lines = readFileSync(CONTRACT_PATH, 'utf8').split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === 'documentSchema:');

  expect(start).toBeGreaterThanOrEqual(0);

  const indent = lines[start].search(/\S/);
  const block: string[] = [];

  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    const lineIndent = line.search(/\S/);

    if (line.trim() !== '' && lineIndent <= indent) break;
    block.push(line);
  }

  return block.join('\n');
}

/** Ключи на заданном отступе под заголовком `header`. */
function keysUnder(lines: readonly string[], header: string, indent: number): string[] {
  const start = lines.findIndex((line) => line.trim() === header);
  if (start === -1) return [];

  const keys: string[] = [];

  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') continue;

    const lineIndent = line.search(/\S/);
    if (lineIndent < indent) break;
    if (lineIndent === indent) keys.push(line.trim().replace(/:.*$/, ''));
  }

  return keys;
}

describe('схема редактора — ровно v1', () => {
  it('знает только doc, paragraph, heading и text', () => {
    expect(Object.keys(editorSchema.nodes).sort()).toEqual(['doc', 'heading', 'paragraph', 'text']);
    expect([...EDITOR_ELEMENT_NAMES]).toEqual(['paragraph', 'heading']);
  });

  it('знает ровно четыре mark\'а', () => {
    expect(Object.keys(editorSchema.marks).sort()).toEqual([
      'bold',
      'italic',
      'strike',
      'underline',
    ]);
    expect([...EDITOR_MARK_NAMES]).toEqual(['bold', 'italic', 'underline', 'strike']);
  });

  it('разрешает заголовку только уровни 1 и 2', () => {
    expect([...EDITOR_HEADING_LEVELS]).toEqual([1, 2]);

    const rules = editorSchema.nodes.heading.spec.parseDOM ?? [];
    const parseTags = rules
      .map((rule) => (typeof (rule as { tag?: unknown }).tag === 'string' ? rule.tag : null))
      .filter((tag) => tag !== null);
    expect(parseTags).toEqual(['h1', 'h2']);

    expect(headingNode(1).type.name).toBe('heading');
    expect(headingNode(1).attrs.level).toBe(1);
    expect(headingNode(2).attrs.level).toBe(2);
  });

  it('не создаёт заголовок третьего уровня даже при ошибке вызывающего', () => {
    const forced = headingNode(3 as unknown as 1, [editorSchema.text('текст')]);

    expect(forced.type.name).toBe('paragraph');
    expect(headingNode(0 as unknown as 2).type.name).toBe('paragraph');
  });

  it('разбирает уровень заголовка из числа и строки, остальное — null', () => {
    expect(parseHeadingLevel(1)).toBe(1);
    expect(parseHeadingLevel('2')).toBe(2);
    expect(parseHeadingLevel('1')).toBe(1);
    expect(parseHeadingLevel(3)).toBeNull();
    expect(parseHeadingLevel(0)).toBeNull();
    expect(parseHeadingLevel('h2')).toBeNull();
    expect(parseHeadingLevel(undefined)).toBeNull();
    expect(parseHeadingLevel(null)).toBeNull();
  });

  it('не создаёт заголовок из h3 и h6 — текст остаётся текстом', () => {
    const doc = parseHtmlToDoc('<h3>третий</h3><h6>шестой</h6>');
    const levels: unknown[] = [];

    doc.descendants((node) => {
      if (node.type.name === 'heading') levels.push(node.attrs.level);

      return true;
    });

    expect(levels).toEqual([]);
    expect(doc.textContent).toBe('третийшестой');
  });

  it('совпадает с нативной схемой по версии и именам корней', () => {
    expect(EDITOR_SCHEMA_VERSION).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(EDITOR_META_ROOT).toBe(META_ROOT);
    expect(EDITOR_TITLE_ROOT).toBe(TITLE_ROOT);
    expect(EDITOR_BODY_ROOT).toBe(TEXT_ROOT);
    expect(EDITOR_NOTE_TYPE).toBe('TEXT');
  });

  it('совпадает с контрактом 1.1.0 по documentSchema', () => {
    const block = documentSchemaBlock();
    const lines = block.split('\n');

    expect(block).toContain('schemaVersion: 1');
    expect(block).toContain('constructor: doc.getText("title")');
    expect(block).toContain('constructor: doc.getXmlFragment("body")');
    expect(block).toContain('heading: integer attribute level equal to 1 or 2');

    expect(keysUnder(lines, 'allowedElements:', 8)).toEqual([...EDITOR_ELEMENT_NAMES]);
    expect(keysUnder(lines, 'attributes:', 10)).toEqual([...EDITOR_MARK_NAMES]);
    expect(keysUnder(lines, 'allowedElements:', 8)).toHaveLength(2);
  });

  it('строит пустой параграф и параграф с содержимым', () => {
    expect(paragraphNode().type.name).toBe('paragraph');
    expect(paragraphNode().content.size).toBe(0);
    expect(paragraphNode([editorSchema.text('a')]).textContent).toBe('a');
  });
});

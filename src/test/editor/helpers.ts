/**
 * Помощники тестов редактора (E4-S1).
 *
 * Здесь только то, что нужно нескольким тестам: сборка `Y.XmlFragment` по
 * описанию блоков, снимок фрагмента (блоки, атрибуты и куски текста с
 * атрибутами marks) и обход ProseMirror-дерева. Никакого DOM и никакой сети —
 * тесты редактора идут в `environment: 'node'` (NFR2).
 */

import type { Node as ProseMirrorNode } from 'prosemirror-model';
import * as Y from 'yjs';

/** Кусок текста в описании блока. */
export interface RunSpec {
  readonly text: string;
  readonly marks?: readonly string[];
}

/** Блок в описании документа: ровно то, что разрешает схема v1. */
export type BlockSpec =
  | { readonly kind: 'paragraph'; readonly runs: readonly RunSpec[] }
  | { readonly kind: 'heading'; readonly level: 1 | 2; readonly runs: readonly RunSpec[] };

/** Куски одного `Y.XmlText` в снимке: текст и его атрибуты как есть. */
export interface RunSnapshot {
  readonly text: string;
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** Блок фрагмента в снимке: имя, атрибуты и куски. */
export interface BlockSnapshot {
  readonly name: string;
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly runs: readonly RunSnapshot[];
}

/** Строит документ с `body` из описания блоков; marks пишутся как `true`. */
export function createBodyDoc(blocks: readonly BlockSpec[]): {
  readonly doc: Y.Doc;
  readonly fragment: Y.XmlFragment;
} {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment('body');

  doc.transact(() => {
    for (const block of blocks) {
      const element = new Y.XmlElement(block.kind);
      if (block.kind === 'heading') setLevelAttribute(element, block.level);

      const text = new Y.XmlText();
      text.applyDelta(
        block.runs.map((run) => ({
          insert: run.text,
          ...(run.marks === undefined || run.marks.length === 0
            ? {}
            : { attributes: Object.fromEntries(run.marks.map((mark) => [mark, true])) }),
        })),
      );

      element.insert(0, [text]);
      fragment.insert(fragment.length, [element]);
    }
  });

  return { doc, fragment };
}

/** `level` пишется числом: контракт описывает его как integer (1|2). */
function setLevelAttribute(element: Y.XmlElement, level: 1 | 2): void {
  const writer = element as unknown as Y.XmlElement<{ level: number }>;
  writer.setAttribute('level', level);
}

/** Снимок фрагмента: блоки в порядке, текст и атрибуты без толкования. */
export function snapshotFragment(fragment: Y.XmlFragment): BlockSnapshot[] {
  return fragment.toArray().map((child) => {
    if (child instanceof Y.XmlElement) {
      return {
        name: child.nodeName,
        attributes: { ...child.getAttributes() },
        runs: inlineRuns(child),
      };
    }

    if (child instanceof Y.XmlText) {
      return { name: '#text', attributes: {}, runs: runsOf(child) };
    }

    return { name: '#other', attributes: {}, runs: [] };
  });
}

function inlineRuns(element: Y.XmlElement): RunSnapshot[] {
  const runs: RunSnapshot[] = [];

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) {
      runs.push(...runsOf(child));

      continue;
    }

    if (child instanceof Y.XmlElement) {
      runs.push({ text: plainText(child), attributes: {} });
    }
  }

  return runs;
}

function runsOf(text: Y.XmlText): RunSnapshot[] {
  return (text.toDelta() as readonly { insert?: unknown; attributes?: Record<string, unknown> }[])
    .filter((op) => typeof op.insert === 'string' && op.insert !== '')
    .map((op) => ({ text: String(op.insert), attributes: { ...op.attributes } }));
}

function plainText(element: Y.XmlElement): string {
  let text = '';

  for (const child of element.toArray()) {
    if (child instanceof Y.XmlText) text += child.toString();
    else if (child instanceof Y.XmlElement) text += plainText(child);
  }

  return text;
}

/** Имена типов узлов и marks, которые реально есть в дереве. */
export function collectTypes(doc: ProseMirrorNode): {
  readonly nodes: string[];
  readonly marks: string[];
} {
  const nodes = new Set<string>([doc.type.name]);
  const marks = new Set<string>();

  doc.descendants((node) => {
    nodes.add(node.type.name);
    for (const mark of node.marks) marks.add(mark.type.name);

    return true;
  });

  return { nodes: [...nodes].sort(), marks: [...marks].sort() };
}

/** Все уровни заголовков в дереве — для проверки «3-го уровня нет». */
export function headingLevels(doc: ProseMirrorNode): number[] {
  const levels: number[] = [];

  doc.descendants((node) => {
    if (node.type.name === 'heading') levels.push(Number(node.attrs.level));

    return true;
  });

  return levels;
}

/**
 * Вставка из буфера (E4-S1, AC3).
 *
 * Проверяется тот же путь, что в бандле: `htmlToSlice` → `tr.replaceSelection`.
 * Требование AC3 — в документ попадает текст и разрешённые marks, а не HTML-узлы,
 * и `<script>` не исполняется и не попадает. Здесь нет DOM: разбор разметки —
 * чистая функция, поэтому вставку можно доказать в `environment: 'node'`.
 */

import { EditorState, TextSelection } from 'prosemirror-state';
import { describe, expect, it } from 'vitest';

import {
  EDITOR_ELEMENT_NAMES,
  EDITOR_MARK_NAMES,
  editorSchema,
  htmlToSlice,
  parseHtmlToDoc,
  plainTextToSlice,
} from '../../../editor-web/src/schema';

import { collectTypes, headingLevels } from './helpers';

/** Схема v1 — закрытый список: всё, что вне него, быть не должно. */
const ALLOWED_NODES: ReadonlySet<string> = new Set(['doc', 'heading', 'paragraph', 'text']);
const ALLOWED_MARKS: ReadonlySet<string> = new Set(['bold', 'italic', 'underline', 'strike']);

function expectOnlyV1(doc: Parameters<typeof collectTypes>[0]): {
  readonly nodes: string[];
  readonly marks: string[];
} {
  const types = collectTypes(doc);

  expect(types.nodes.filter((name) => !ALLOWED_NODES.has(name))).toEqual([]);
  expect(types.marks.filter((name) => !ALLOWED_MARKS.has(name))).toEqual([]);

  return types;
}

function stateFromDoc(doc = parseHtmlToDoc('')): EditorState {
  return EditorState.create({ schema: editorSchema, doc });
}

function paste(state: EditorState, html: string): EditorState {
  return state.apply(state.tr.replaceSelection(htmlToSlice(html)));
}

describe('HTML из буфера', () => {
  it('оставляет текст и разрешённые marks, а не HTML-узлы', () => {
    const state = paste(
      stateFromDoc(),
      '<b>жирный</b> <i>курсив</i> <u>подчёркнутый</u> <s>зачёркнутый</s>',
    );
    const types = expectOnlyV1(state.doc);

    expect(types.marks).toEqual(['bold', 'italic', 'strike', 'underline']);
    expect(state.doc.textContent).toBe('жирный курсив подчёркнутый зачёркнутый');
  });

  it('h3, таблица и img дают текст, но не создают узлов вне схемы', () => {
    const state = paste(
      stateFromDoc(),
      '<h3>третий</h3><table><tr><td>ячейка</td></tr></table><img src="x" onerror="alert(2)">',
    );

    expectOnlyV1(state.doc);
    expect(headingLevels(state.doc)).toEqual([]);
    expect(state.doc.textContent).toContain('третий');
    expect(state.doc.textContent).toContain('ячейка');
  });

  it('содержимое script не попадает в документ', () => {
    const state = paste(
      stateFromDoc(),
      '<p>до</p><script>alert("взлом")</script><p>после</p>',
    );

    expect(state.doc.textContent).toBe('допосле');
    expect(state.doc.textContent).not.toContain('alert');
    expect(state.doc.textContent).not.toContain('взлом');
  });

  it('разметку ссылок и списков не переносит как узлы', () => {
    const state = paste(
      stateFromDoc(),
      '<a href="https://example.com">ссылка</a><ul><li>пункт</li></ul>',
    );

    expectOnlyV1(state.doc);
    expect(state.doc.textContent).toBe('ссылкапункт');
  });

  it('декодирует сущности и вложенные marks', () => {
    const state = paste(stateFromDoc(), '<p><b>a &amp; b</b> &lt;c&gt; &#1055;</p>');

    expect(state.doc.textContent).toBe('a & b <c> П');
    expect(expectOnlyV1(state.doc).marks).toEqual(['bold']);
  });

  it('вставка посреди параграфа не теряет ни старый, ни новый текст', () => {
    const base = stateFromDoc(parseHtmlToDoc('<p>ab</p>'));
    const selected = base.apply(
      base.tr.setSelection(TextSelection.create(base.doc, 3, 3)),
    );
    const state = paste(selected, '<b>X</b><p>Y</p>');

    expect(state.doc.textContent).toBe('abXY');
    expect(state.doc.childCount).toBe(2);
    expect(expectOnlyV1(state.doc).marks).toEqual(['bold']);
  });

  it('заголовок H1 и H2 создаётся как заголовок, а H4 — как параграф', () => {
    const state = paste(stateFromDoc(), '<h1>один</h1><h2>два</h2><h4>четыре</h4>');

    expect(headingLevels(state.doc)).toEqual([1, 2]);
    expect(state.doc.childCount).toBe(3);
    expect(state.doc.textContent).toBe('одиндвачетыре');
  });

  it('метаданные из буфера не съедают остальной текст', () => {
    const state = paste(
      stateFromDoc(),
      '<meta charset="utf-8"><title>Заметка</title><p>тело</p>',
    );

    expect(state.doc.textContent).toBe('тело');
  });

  it('пустая вставка ничего не ломает', () => {
    const state = stateFromDoc();
    const pasted = paste(state, '');

    expect(pasted.doc.childCount).toBe(1);
    expect(pasted.doc.textContent).toBe('');
  });
});

describe('простой текст из буфера', () => {
  it('пустая строка разделяет блоки', () => {
    const state = stateFromDoc();
    const pasted = state.apply(state.tr.replaceSelection(plainTextToSlice('первый\n\nвторой')));

    expect(pasted.doc.childCount).toBe(2);
    expect(pasted.doc.textContent).toBe('первыйвторой');
  });

  it('одиночный перенос строки тоже не склеивает строки в одну', () => {
    const state = stateFromDoc();
    const pasted = state.apply(state.tr.replaceSelection(plainTextToSlice('первый\nвторой')));

    expect(pasted.doc.childCount).toBe(2);
  });

  it('разметка в тексте остаётся текстом', () => {
    const state = stateFromDoc();
    const pasted = state.apply(
      state.tr.replaceSelection(plainTextToSlice('<b>не жирный</b> & <script>')),
    );

    expect(pasted.doc.textContent).toBe('<b>не жирный</b> & <script>');
    expectOnlyV1(pasted.doc);
  });
});

describe('списки схемы', () => {
  it('элементы и marks совпадают с контрактом', () => {
    expect([...EDITOR_ELEMENT_NAMES]).toEqual(['paragraph', 'heading']);
    expect([...EDITOR_MARK_NAMES]).toEqual(['bold', 'italic', 'underline', 'strike']);
  });
});

/**
 * Панель форматирования (E4-S1, AC6, UX-DR1).
 *
 * Панель проверяется без DOM: `toolbarItems` считает активное состояние из
 * `EditorState`, `toggleMark`/`toggleHeading` возвращают транзакции. Дом-часть
 * (`mountToolbar`) в тестах не поднимается — WebView не эмулируется (NFR2), а
 * факт наличия панели в бандле проверяет скан ассета.
 */

import { EditorState, TextSelection } from 'prosemirror-state';
import { describe, expect, it } from 'vitest';

import { editorSchema } from '../../../editor-web/src/schema';
import {
  EDITOR_FORMAT_TEST_IDS,
  EDITOR_TOOLBAR_KEYS,
  activeHeadingLevel,
  isMarkActive,
  mountToolbar,
  toolbarCommand,
  toolbarItems,
} from '../../../editor-web/src/toolbar';

import { collectTypes } from './helpers';

function emptyState(): EditorState {
  return EditorState.create({ schema: editorSchema });
}

function stateWith(build: (doc: ReturnType<typeof editorSchema.node>) => ReturnType<typeof editorSchema.node>): EditorState {
  const base = EditorState.create({ schema: editorSchema });

  return base.apply(base.tr.replaceWith(0, base.doc.content.size, build(base.doc)));
}

function paragraph(text: string, marks: string[] = []): ReturnType<typeof editorSchema.node> {
  return editorSchema.nodes.paragraph.create(
    null,
    editorSchema.text(text, marks.map((name) => editorSchema.marks[name].create())),
  );
}

describe('testID и активное состояние', () => {
  it('содержит ровно шесть testID из UX-DR1', () => {
    expect(Object.values(EDITOR_FORMAT_TEST_IDS)).toEqual([
      'editor-format-h1',
      'editor-format-h2',
      'editor-format-bold',
      'editor-format-italic',
      'editor-format-underline',
      'editor-format-strike',
    ]);
    expect([...EDITOR_TOOLBAR_KEYS]).toEqual(['h1', 'h2', 'bold', 'italic', 'underline', 'strike']);
  });

  it('в пустом документе все элементы неактивны', () => {
    const items = toolbarItems(emptyState());

    expect(items).toHaveLength(6);
    expect(items.every((item) => !item.active)).toBe(true);
    expect(items.map((item) => item.testId)).toEqual(Object.values(EDITOR_FORMAT_TEST_IDS));
  });

  it('активный mark виден в панели', () => {
    const state = stateWith(() => editorSchema.nodes.doc.create(null, [paragraph('жирный', ['bold'])]));
    const inside = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)));
    const items = toolbarItems(inside);
    const active = items.filter((item) => item.active).map((item) => item.key);

    expect(active).toEqual(['bold']);
    expect(isMarkActive(inside, 'bold')).toBe(true);
    expect(isMarkActive(inside, 'italic')).toBe(false);
  });

  it('активный заголовок виден в панели', () => {
    const heading = editorSchema.nodes.heading.create({ level: 2 }, editorSchema.text('Раздел'));
    const state = stateWith(() => editorSchema.nodes.doc.create(null, [heading]));
    const inside = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)));
    const items = toolbarItems(inside);

    expect(items.filter((item) => item.active).map((item) => item.key)).toEqual(['h2']);
    expect(activeHeadingLevel(inside)).toBe(2);
  });
});

describe('команды панели', () => {
  it('включает и снимает mark в выделении', () => {
    const base = stateWith(() => editorSchema.nodes.doc.create(null, [paragraph('текст')]));
    const state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, 1, 6)));

    const bolded = state.apply(toolbarCommand(state, 'bold'));
    expect(bolded.doc.rangeHasMark(1, 6, editorSchema.marks.bold)).toBe(true);
    expect(collectTypes(bolded.doc).marks).toEqual(['bold']);

    const cleared = bolded.apply(toolbarCommand(bolded, 'bold'));
    expect(cleared.doc.rangeHasMark(1, 6, editorSchema.marks.bold)).toBe(false);
  });

  it('на схлопнутом курсоре включает mark для будущего ввода', () => {
    const base = emptyState();
    const state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, 1)));
    const bolded = state.apply(toolbarCommand(state, 'bold'));

    expect(bolded.storedMarks?.map((mark) => mark.type.name)).toContain('bold');
    expect(isMarkActive(bolded, 'bold')).toBe(true);
  });

  it('делает блок заголовком H1 и возвращает обратно параграфом', () => {
    const base = stateWith(() => editorSchema.nodes.doc.create(null, [paragraph('текст')]));
    const state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, 3)));

    const heading = state.apply(toolbarCommand(state, 'h1'));
    expect(heading.doc.child(0).type.name).toBe('heading');
    expect(heading.doc.child(0).attrs.level).toBe(1);

    const back = heading.apply(toolbarCommand(heading, 'h1'));
    expect(back.doc.child(0).type.name).toBe('paragraph');
  });

  it('переключает уровень заголовка H1 → H2', () => {
    const base = stateWith(() => editorSchema.nodes.doc.create(null, [paragraph('текст')]));
    const state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, 3)));

    const h1 = state.apply(toolbarCommand(state, 'h1'));
    const h2 = h1.apply(toolbarCommand(h1, 'h2'));

    expect(h2.doc.child(0).attrs.level).toBe(2);
  });
});

describe('панель без HeroUI и DOM', () => {
  it('не поднимает DOM при импорте и монтирование — отдельная функция', () => {
    expect(typeof mountToolbar).toBe('function');
    expect(typeof globalThis.document).toBe('undefined');
  });
});

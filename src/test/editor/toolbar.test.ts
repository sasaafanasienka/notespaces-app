/**
 * Панель форматирования (E4-S1, AC6, UX-DR1; CAP-4, CAP-5).
 *
 * Панель проверяется без DOM: `toolbarItems` считает активное состояние из
 * `EditorState`, `toggleMark`/`toggleHeading`/`clearMarks` возвращают транзакции.
 * Дом-часть (`mountToolbar`) в тестах не поднимается — WebView не эмулируется
 * (NFR2), а факт наличия панели в бандле проверяет скан ассета.
 *
 * Восемь кнопок — не семь: к составу UX-DR1 и сбросу добавлена кнопка даты
 * (CAP-5), которая не пишет в документ. Поэтому ожидания состава и `testID`
 * расширены, а проверки поведения не ослаблены: семь кнопок по-прежнему либо
 * переключают один mark/уровень, либо снимают стили, а восьмая — не формат
 * вовсе: у неё нет ни активного состояния, ни транзакции.
 */

import { EditorState, TextSelection } from 'prosemirror-state';
import { describe, expect, it } from 'vitest';

import { editorSchema } from '../../../editor-web/src/schema';
import {
  EDITOR_FORMAT_TEST_IDS,
  EDITOR_TOGGLE_KEYS,
  EDITOR_TOOLBAR_KEYS,
  activeHeadingLevel,
  clearMarks,
  isMarkActive,
  isToggleKey,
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
  it('содержит ровно восемь testID: шесть форматов, сброс и дату', () => {
    expect(Object.values(EDITOR_FORMAT_TEST_IDS)).toEqual([
      'editor-format-h1',
      'editor-format-h2',
      'editor-format-bold',
      'editor-format-italic',
      'editor-format-underline',
      'editor-format-strike',
      'editor-format-reset',
      'editor-format-date',
    ]);
    expect([...EDITOR_TOOLBAR_KEYS]).toEqual([
      'h1',
      'h2',
      'bold',
      'italic',
      'underline',
      'strike',
      'reset',
      'date',
    ]);
  });

  it('в пустом документе все элементы неактивны', () => {
    const items = toolbarItems(emptyState());

    expect(items).toHaveLength(8);
    expect(items.every((item) => !item.active)).toBe(true);
    expect(items.map((item) => item.testId)).toEqual(Object.values(EDITOR_FORMAT_TEST_IDS));
  });

  it('переключатели отмечены, сброс и дата — действия, а не переключатели', () => {
    const items = toolbarItems(emptyState());

    expect(items.filter((item) => item.toggle).map((item) => item.key)).toEqual([
      ...EDITOR_TOGGLE_KEYS,
    ]);
    // Два списка ключей не должны разъезжаться: новый формат, забытый в
    // `EDITOR_TOGGLE_KEYS`, молча стал бы «действием» без активного состояния.
    expect([...EDITOR_TOOLBAR_KEYS].filter((key) => key !== 'reset' && key !== 'date')).toEqual([
      ...EDITOR_TOGGLE_KEYS,
    ]);
    expect(isToggleKey('reset')).toBe(false);
    expect(isToggleKey('date')).toBe(false);
    expect(items.find((item) => item.key === 'reset')?.active).toBe(false);
    expect(items.find((item) => item.key === 'reset')?.label).toBe('A');
    // Дата — кнопка-иконка: буквы у неё нет, а подпись для скринридера есть.
    expect(items.find((item) => item.key === 'date')?.label).toBe('');
    expect(items.find((item) => item.key === 'date')?.title).not.toBe('');
    expect(items.find((item) => item.key === 'date')?.active).toBe(false);
    expect(items.find((item) => item.key === 'date')?.toggle).toBe(false);
  });

  it('дата не диктует транзакцию: типа ключа нет в командах панели', () => {
    // Проверка на уровне типа не выполняется в runtime, поэтому контракт
    // закреплён списками: ключ даты существует, но не входит ни в переключатели,
    // ни в набор ключей, для которых `toolbarCommand` возвращает транзакцию.
    expect([...EDITOR_TOOLBAR_KEYS]).toContain('date');
    expect([...EDITOR_TOGGLE_KEYS]).not.toContain('date');
    // `toolbarCommand` принимает `EditorFormatKey = Exclude<EditorToolbarKey,'date'>`;
    // добавление даты в `EDITOR_TOGGLE_KEYS` вернуло бы её в документ.
    expect((EDITOR_TOGGLE_KEYS as readonly string[]).includes('date')).toBe(false);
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

  it('заголовок первого уровня отмечен H1 — кнопка H1 осталась', () => {
    const heading = editorSchema.nodes.heading.create({ level: 1 }, editorSchema.text('Раздел'));
    const state = stateWith(() => editorSchema.nodes.doc.create(null, [heading]));
    const inside = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 2)));
    const items = toolbarItems(inside);

    expect(items.filter((item) => item.active).map((item) => item.key)).toEqual(['h1']);
    expect(activeHeadingLevel(inside)).toBe(1);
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

describe('сброс форматирования (CAP-5)', () => {
  it('снимает B/I/U/S с выделения, оставляя заголовок второго уровня', () => {
    const heading = editorSchema.nodes.heading.create(
      { level: 2 },
      editorSchema.text('Раздел', ['bold', 'italic', 'underline', 'strike'].map((name) =>
        editorSchema.marks[name].create(),
      )),
    );
    const base = stateWith(() => editorSchema.nodes.doc.create(null, [heading]));
    const state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, 1, 7)));

    expect(collectTypes(state.doc).marks).toEqual(['bold', 'italic', 'strike', 'underline']);

    const cleared = state.apply(toolbarCommand(state, 'reset'));

    expect(collectTypes(cleared.doc).marks).toEqual([]);
    expect(cleared.doc.child(0).type.name).toBe('heading');
    expect(cleared.doc.child(0).attrs.level).toBe(2);
    // Заголовок остаётся, поэтому H2 по-прежнему отмечен: сброс снимает стили,
    // а не возвращает параграф.
    expect(toolbarItems(cleared).filter((item) => item.active).map((item) => item.key)).toEqual([
      'h2',
    ]);
  });

  it('при схлопнутом курсоре очищает сохранённые стили, а не только выделение', () => {
    const state = stateWith(() => editorSchema.nodes.doc.create(null, [paragraph('жирный', ['bold'])]));
    const inside = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));

    expect(isMarkActive(inside, 'bold')).toBe(true);

    const cleared = inside.apply(clearMarks(inside));

    expect(cleared.storedMarks).toEqual([]);
    expect(isMarkActive(cleared, 'bold')).toBe(false);
  });

  it('не возвращает параграф вместо заголовка первого уровня', () => {
    const heading = editorSchema.nodes.heading.create({ level: 1 }, editorSchema.text('Раздел'));
    const base = stateWith(() => editorSchema.nodes.doc.create(null, [heading]));
    const state = base.apply(base.tr.setSelection(TextSelection.create(base.doc, 2)));

    const cleared = state.apply(toolbarCommand(state, 'reset'));

    expect(cleared.doc.child(0).type.name).toBe('heading');
    expect(cleared.doc.child(0).attrs.level).toBe(1);
  });
});

describe('панель без HeroUI и DOM', () => {
  it('не поднимает DOM при импорте и монтирование — отдельная функция', () => {
    expect(typeof mountToolbar).toBe('function');
    expect(typeof globalThis.document).toBe('undefined');
  });
});

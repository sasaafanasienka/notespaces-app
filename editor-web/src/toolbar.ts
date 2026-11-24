/**
 * Панель форматирования редактора (UX-DR1, AC6; AD-52, AD-53).
 *
 * Панель живёт внутри бандла редактора и не знает ни HeroUI, ни React Native:
 * это обычные DOM-кнопки с `data-testid` из UX-DR1. Стили — классы из
 * `index.html`, а цвета в них — переменные `--editor-*`: значения подставляет
 * нативная сторона из семантических токенов темы приложения (AD-53), системные
 * цвета остаются fallback'ом. Сырых hex и стилей с числами здесь нет.
 *
 * Почему команды, а не `prosemirror-commands`. В закреплённом стеке AR13 этого
 * пакета нет, а зависимостей сверх AR13 стори не добавляет. Переключение mark'а и
 * заголовка выражено транзакцией `prosemirror-state`, поэтому оно проверяется
 * без DOM: `toggleMark`/`toggleHeading` — чистые функции над `EditorState`.
 */

import type { EditorState, Transaction } from 'prosemirror-state';

import {
  editorSchema,
  parseHeadingLevel,
  type EditorHeadingLevel,
  type EditorMarkName,
} from './schema';

/** Шесть элементов UX-DR1 в порядке панели. */
export const EDITOR_TOOLBAR_KEYS = ['h1', 'h2', 'bold', 'italic', 'underline', 'strike'] as const;

export type EditorToolbarKey = (typeof EDITOR_TOOLBAR_KEYS)[number];

/** `testID` панели: ровно те строки, что требует UX-DR1 (AC6). */
export const EDITOR_FORMAT_TEST_IDS: Readonly<Record<EditorToolbarKey, string>> = {
  h1: 'editor-format-h1',
  h2: 'editor-format-h2',
  bold: 'editor-format-bold',
  italic: 'editor-format-italic',
  underline: 'editor-format-underline',
  strike: 'editor-format-strike',
};

const LABELS: Readonly<Record<EditorToolbarKey, string>> = {
  h1: 'H1',
  h2: 'H2',
  bold: 'B',
  italic: 'I',
  underline: 'U',
  strike: 'S',
};

const TITLES: Readonly<Record<EditorToolbarKey, string>> = {
  h1: 'Заголовок 1',
  h2: 'Заголовок 2',
  bold: 'Жирный',
  italic: 'Курсив',
  underline: 'Подчёркнутый',
  strike: 'Зачёркнутый',
};

/** Состояние одного элемента панели: чем рисовать и что нажато (AC6). */
export interface EditorToolbarItem {
  readonly key: EditorToolbarKey;
  readonly testId: string;
  readonly label: string;
  readonly title: string;
  readonly active: boolean;
}

/** Вид панели для текущего выделения: активный mark или уровень заголовка. */
export function toolbarItems(state: EditorState): readonly EditorToolbarItem[] {
  const level = activeHeadingLevel(state);

  return EDITOR_TOOLBAR_KEYS.map((key) => ({
    key,
    testId: EDITOR_FORMAT_TEST_IDS[key],
    label: LABELS[key],
    title: TITLES[key],
    active: key === 'h1' ? level === 1 : key === 'h2' ? level === 2 : isMarkActive(state, key),
  }));
}

/** Активен ли mark в текущем выделении (включая схлопнутое). */
export function isMarkActive(state: EditorState, name: EditorMarkName): boolean {
  const type = editorSchema.marks[name];
  const { from, to } = state.selection;

  if (from !== to) return state.doc.rangeHasMark(from, to, type);

  const marks = state.storedMarks ?? state.selection.$from.marks();

  return marks.some((mark) => mark.type === type);
}

/** Уровень заголовка текущего блока; `null` — блок не заголовок. */
export function activeHeadingLevel(state: EditorState): EditorHeadingLevel | null {
  const { $from } = state.selection;
  if ($from.depth < 1) return null;

  const block = $from.node(1);
  if (block.type !== editorSchema.nodes.heading) return null;

  return parseHeadingLevel(block.attrs.level);
}

/** Транзакция «переключить mark»: включить или снять в выделении (AC6). */
export function toggleMark(state: EditorState, name: EditorMarkName): Transaction {
  const type = editorSchema.marks[name];
  const { from, to } = state.selection;

  if (from === to) {
    // Схлопнутый курсор: mark ставится в «сохранённые», иначе следующий
    // набранный символ его бы не получил.
    const mark = type.create();
    const current = state.storedMarks ?? state.selection.$from.marks();
    const next = isMarkActive(state, name) ? mark.removeFromSet(current) : mark.addToSet(current);

    return state.tr.setStoredMarks(next);
  }

  const tr = state.tr;

  if (isMarkActive(state, name)) tr.removeMark(from, to, type);
  else tr.addMark(from, to, type.create());

  return tr;
}

/** Транзакция «сделать блок заголовком уровня либо параграфом» (AC6). */
export function toggleHeading(state: EditorState, level: EditorHeadingLevel): Transaction {
  const tr = state.tr;
  const { $from } = state.selection;
  if ($from.depth < 1) return tr;

  const block = $from.node(1);
  const position = $from.before(1);
  const isSameHeading = block.type === editorSchema.nodes.heading
    && parseHeadingLevel(block.attrs.level) === level;

  tr.setNodeMarkup(
    position,
    isSameHeading ? editorSchema.nodes.paragraph : editorSchema.nodes.heading,
    isSameHeading ? null : { level },
  );

  return tr;
}

/** Транзакция для элемента панели: единственная точка, где решается команда. */
export function toolbarCommand(state: EditorState, key: EditorToolbarKey): Transaction {
  if (key === 'h1') return toggleHeading(state, 1);
  if (key === 'h2') return toggleHeading(state, 2);

  return toggleMark(state, key);
}

/** Минимум от `EditorView`, который нужен панели: состояние и `dispatch`. */
export interface EditorViewLike {
  readonly state: EditorState;
  dispatch(tr: Transaction): void;
}

/** Смонтированная панель: узел и функция обновления активного состояния. */
export interface EditorToolbarHandle {
  readonly element: HTMLElement;
  update(state: EditorState): void;
}

/**
 * Рисует панель в `parent` и вешает обработчики (AC6).
 *
 * `mousedown` отменяется, чтобы нажатие на кнопку не снимало выделение в
 * редакторе: иначе команда применялась бы к схлопнутому курсору.
 */
export function mountToolbar(view: EditorViewLike, parent: HTMLElement): EditorToolbarHandle {
  const ownerDocument = parent.ownerDocument;
  const element = ownerDocument.createElement('div');
  element.className = 'editor-toolbar';
  element.setAttribute('role', 'toolbar');
  element.setAttribute('aria-label', 'Форматирование');

  const buttons = new Map<EditorToolbarKey, HTMLButtonElement>();

  for (const item of toolbarItems(view.state)) {
    const button = ownerDocument.createElement('button');
    button.type = 'button';
    button.id = item.testId;
    button.setAttribute('data-testid', item.testId);
    button.className = 'editor-toolbar__button';
    button.textContent = item.label;
    button.title = item.title;
    button.setAttribute('aria-label', item.title);
    button.setAttribute('aria-pressed', item.active ? 'true' : 'false');

    button.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
    button.addEventListener('click', () => {
      view.dispatch(toolbarCommand(view.state, item.key));
    });

    buttons.set(item.key, button);
    element.append(button);
  }

  parent.append(element);

  const update = (state: EditorState): void => {
    for (const item of toolbarItems(state)) {
      const button = buttons.get(item.key);
      if (button === undefined) continue;

      button.setAttribute('aria-pressed', item.active ? 'true' : 'false');
      button.classList.toggle('editor-toolbar__button--active', item.active);
    }
  };

  update(view.state);

  return { element, update };
}

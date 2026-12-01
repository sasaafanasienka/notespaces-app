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
 * без DOM: `toggleMark`/`toggleHeading`/`clearMarks` — чистые функции над
 * `EditorState`.
 *
 * Почему сброс — отдельная команда, а не «снять все mark'и» через
 * `removeMark(from, to)` без типа. Явный список `EDITOR_MARK_NAMES` держит сброс
 * ровно на четырёх mark'ах схемы v1: будущий mark не начнёт сниматься кнопкой
 * молча, и заголовок (свойство блока) не задевается по построению.
 */

import type { EditorState, Transaction } from 'prosemirror-state';

import {
  EDITOR_MARK_NAMES,
  editorSchema,
  isEditorMarkName,
  parseHeadingLevel,
  type EditorHeadingLevel,
  type EditorMarkName,
} from './schema';

/**
 * Семь элементов панели в порядке её рядов (UX-DR1 плюс сброс).
 *
 * `reset` — не формат, а действие: он не входит ни в схему документа, ни в
 * контракт, а снимает уже наложенные mark'и. Поэтому состав форматирования
 * прежний (два уровня заголовка и четыре mark'а), а седьмая кнопка не расширяет
 * модель документа.
 */
export const EDITOR_TOOLBAR_KEYS = [
  'h1',
  'h2',
  'bold',
  'italic',
  'underline',
  'strike',
  'reset',
] as const;

export type EditorToolbarKey = (typeof EDITOR_TOOLBAR_KEYS)[number];

/** Ключи-переключатели: у них есть активное состояние, у сброса его нет. */
export const EDITOR_TOGGLE_KEYS = ['h1', 'h2', 'bold', 'italic', 'underline', 'strike'] as const;

/** `testID` панели: строки UX-DR1 плюс `editor-format-reset` (AC6). */
export const EDITOR_FORMAT_TEST_IDS: Readonly<Record<EditorToolbarKey, string>> = {
  h1: 'editor-format-h1',
  h2: 'editor-format-h2',
  bold: 'editor-format-bold',
  italic: 'editor-format-italic',
  underline: 'editor-format-underline',
  strike: 'editor-format-strike',
  reset: 'editor-format-reset',
};

const LABELS: Readonly<Record<EditorToolbarKey, string>> = {
  h1: 'H1',
  h2: 'H2',
  bold: 'B',
  italic: 'I',
  underline: 'U',
  strike: 'S',
  // Метка «обычный текст»: та же буква, что у выбора шрифта в редакторах, и
  // она не шире прочих кнопок, поэтому ряд из семи остаётся в одну строку.
  reset: 'A',
};

const TITLES: Readonly<Record<EditorToolbarKey, string>> = {
  h1: 'Заголовок 1',
  h2: 'Заголовок 2',
  bold: 'Жирный',
  italic: 'Курсив',
  underline: 'Подчёркнутый',
  strike: 'Зачёркнутый',
  reset: 'Сбросить форматирование',
};

/** Состояние одного элемента панели: чем рисовать и что нажато (AC6). */
export interface EditorToolbarItem {
  readonly key: EditorToolbarKey;
  readonly testId: string;
  readonly label: string;
  readonly title: string;
  /** Переключатель ли это: у действия (сброса) `aria-pressed` не ставится. */
  readonly toggle: boolean;
  readonly active: boolean;
}

/** Вид панели для текущего выделения: активный mark или уровень заголовка. */
export function toolbarItems(state: EditorState): readonly EditorToolbarItem[] {
  return EDITOR_TOOLBAR_KEYS.map((key) => ({
    key,
    testId: EDITOR_FORMAT_TEST_IDS[key],
    label: LABELS[key],
    title: TITLES[key],
    toggle: isToggleKey(key),
    active: isActive(state, key),
  }));
}

/** Переключатель ли ключ: только у переключателей есть активное состояние. */
export function isToggleKey(key: EditorToolbarKey): boolean {
  return (EDITOR_TOGGLE_KEYS as readonly string[]).includes(key);
}

/** Активен ли элемент панели в текущем выделении (у сброса — никогда). */
function isActive(state: EditorState, key: EditorToolbarKey): boolean {
  if (!isToggleKey(key)) return false;

  if (key === 'h1') return activeHeadingLevel(state) === 1;
  if (key === 'h2') return activeHeadingLevel(state) === 2;

  // Переключатель, которого нет в схеме v1, не должен ронять панель: без этой
  // проверки `editorSchema.marks[h3]` вернул бы `undefined`, и `rangeHasMark`
  // упал бы на первом же рендере после добавления нового ключа.
  if (!isEditorMarkName(key)) return false;

  return isMarkActive(state, key);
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

/**
 * Транзакция «сбросить форматирование»: снять четыре mark'а, не трогая блок.
 *
 * Уровень заголовка — свойство блока, а не inline-стиль, поэтому H2 после сброса
 * остаётся H2: снимается только то, что нажимается кнопками B/I/U/S. При
 * схлопнутом курсоре очищаются «сохранённые» стили — иначе следующий набранный
 * символ унаследовал бы жирность, которую пользователь только что снял.
 */
export function clearMarks(state: EditorState): Transaction {
  const { from, to } = state.selection;
  const tr = state.tr;

  if (from === to) {
    const marks = (state.storedMarks ?? state.selection.$from.marks()).filter(
      (mark) => !(EDITOR_MARK_NAMES as readonly string[]).includes(mark.type.name),
    );

    return tr.setStoredMarks(marks);
  }

  for (const name of EDITOR_MARK_NAMES) tr.removeMark(from, to, editorSchema.marks[name]);

  return tr;
}

/** Транзакция для элемента панели: единственная точка, где решается команда. */
export function toolbarCommand(state: EditorState, key: EditorToolbarKey): Transaction {
  if (key === 'reset') return clearMarks(state);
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
    // `aria-pressed` — только у переключателей: сброс ничего не «держит», он
    // снимает стили, и нажатое состояние у него было бы ложью для скринридера.
    if (item.toggle) button.setAttribute('aria-pressed', item.active ? 'true' : 'false');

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

      if (item.toggle) {
        button.setAttribute('aria-pressed', item.active ? 'true' : 'false');
      }

      button.classList.toggle('editor-toolbar__button--active', item.active);
    }
  };

  update(view.state);

  return { element, update };
}

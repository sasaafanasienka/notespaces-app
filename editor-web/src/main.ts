/**
 * Точка входа бандла редактора (E4-S1; AD-27, AD-43).
 *
 * Что здесь есть и чего здесь нет. Есть: локальный `Y.Doc`-зеркало, схема v1,
 * отображение `Y.XmlFragment('body')` в ProseMirror через `y-prosemirror`,
 * `Y.Text('title')`, панель форматирования и безопасная вставка из буфера.
 * Нет моста `postMessage` и чанков — это E4-S2; нет записи в `yjs_updates` и
 * отправки в сокет — E4-S3. WebView не персистит и соединений не открывает
 * (AD-27): весь бандл — один локальный документ в памяти страницы.
 *
 * Почему вставка перехватывается вручную. `contentEditable` по умолчанию
 * вставляет HTML как HTML; схема v1 такого не разрешает (AC3). Поэтому `paste`
 * отменяется, а разметка из буфера проходит через `parseHtmlToDoc`: в документ
 * попадают только текст и четыре mark'а, а `<script>` не исполняется по
 * построению — из чужой разметки DOM не строится вообще.
 */

import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { ySyncPlugin } from 'y-prosemirror';
import type { Text as YText } from 'yjs';

import { createEditorDocument, canonicalizeEditorMarks, readTitle, replaceTitle } from './binding';
import {
  EDITOR_BODY_ROOT,
  EDITOR_TITLE_ROOT,
  editorSchema,
  htmlToSlice,
  plainTextToSlice,
} from './schema';
import { mountToolbar, type EditorToolbarHandle } from './toolbar';

function main(): void {
  const editorParent = document.getElementById('editor');
  const toolbarParent = document.getElementById('toolbar-host');
  const titleInput = document.getElementById('title-input');

  if (editorParent === null || toolbarParent === null) return;

  const ydoc = createEditorDocument();

  const body = ydoc.getXmlFragment(EDITOR_BODY_ROOT);
  const title = ydoc.getText(EDITOR_TITLE_ROOT);

  const state = EditorState.create({
    schema: editorSchema,
    plugins: [ySyncPlugin(body)],
  });

  let toolbar: EditorToolbarHandle | null = null;

  const view: EditorView = new EditorView(editorParent, {
    state,
    dispatchTransaction(transaction) {
      const nextState = view.state.apply(transaction);
      view.updateState(nextState);
      // `ySyncPlugin` пишет mark-атрибуты как `{}`, а контракт требует `true`:
      // канонизация идёт сразу после записи, пока правка не ушла из зеркала.
      canonicalizeEditorMarks(body);
      toolbar?.update(nextState);
    },
  });

  toolbar = mountToolbar(view, toolbarParent);

  bindTitle(titleInput, title);

  // Перехват в capture-фазе: ProseMirror обрабатывает `paste` на своём DOM и
  // вставил бы HTML как HTML раньше, чем всплыло бы до контейнера (AC3).
  editorParent.addEventListener(
    'paste',
    (event) => {
      const clipboard = event.clipboardData;
      if (clipboard === null) return;

      const html = clipboard.getData('text/html');
      const text = clipboard.getData('text/plain');
      if (html === '' && text === '') return;

      event.preventDefault();
      event.stopPropagation();

      const slice = html !== '' ? htmlToSlice(html) : plainTextToSlice(text);
      view.dispatch(view.state.tr.replaceSelection(slice));
    },
    true,
  );

  view.focus();
}

/** Поле заголовка ↔ `Y.Text('title')` (AD-26: правит документ, не колонку). */
function bindTitle(element: Element | null, title: YText): void {
  if (!(element instanceof HTMLInputElement)) return;

  element.value = readTitle(title);

  element.addEventListener('input', () => {
    replaceTitle(title, element.value);
  });

  title.observe(() => {
    const value = readTitle(title);
    if (element.value !== value) element.value = value;
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', main);
} else {
  main();
}

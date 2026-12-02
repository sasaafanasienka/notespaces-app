/**
 * Точка входа бандла редактора (E4-S1, E4-S2; AD-27, AD-43).
 *
 * Что здесь есть. Схема v1, отображение `Y.XmlFragment('body')` в ProseMirror
 * через `y-prosemirror`, `Y.Text('title')`, панель форматирования, безопасная
 * вставка из буфера и — с E4-S2 — мост `postMessage`: зеркало просит состояние
 * нативного документа, применяет его и отправляет свои транзакции обратно.
 *
 * Почему редактор монтируется только после первой последовательности
 * `document`. Пока состояние не пришло, локальная правка создала бы структуры
 * под `clientID` зеркала с нулевым счётом, а затем нативное состояние принесло
 * бы структуры того же писателя с теми же часами — Yjs смешал бы их (риск R6).
 * Поэтому до документа не пишет никто: сначала `ready`, потом документ, потом
 * ProseMirror.
 *
 * Почему вставка перехватывается вручную. `contentEditable` по умолчанию
 * вставляет HTML как HTML; схема v1 такого не разрешает (S1 AC3). Поэтому
 * `paste` отменяется, а разметка из буфера проходит через `parseHtmlToDoc`: в
 * документ попадают только текст и четыре mark'а, а `<script>` не исполняется по
 * построению — из чужой разметки DOM не строится вообще.
 */

import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { ySyncPlugin } from 'y-prosemirror';
import * as Y from 'yjs';
import type { Text as YText } from 'yjs';

import { canonicalizeEditorMarks, readTitle, replaceTitle } from './binding';
import { createMirrorBridge } from './bridge';
import {
  EDITOR_MIRROR_CLIENT_ID_GLOBAL,
  encodeEditorUiMessage,
} from '../../src/shared/config/editor';
import {
  EDITOR_BODY_ROOT,
  EDITOR_TITLE_ROOT,
  editorSchema,
  htmlToSlice,
  plainTextToSlice,
} from './schema';
import { mountToolbar, type EditorToolbarHandle } from './toolbar';

/** Куда WebView отдаёт сообщения нативной стороне (внедряет нативная обёртка). */
interface NativeMessageHost {
  postMessage?: (raw: string) => void;
}

/** Мост в нативную сторону: единственный канал, кроме DOM, у страницы нет. */
function postToNative(raw: string): void {
  const host = (window as unknown as { ReactNativeWebView?: NativeMessageHost }).ReactNativeWebView;

  host?.postMessage?.(raw);
}

/** Значение, внедрённое нативной стороной до загрузки контента (E4-S2, AC3). */
function readInjectedClientId(): unknown {
  return (window as unknown as Record<string, unknown>)[EDITOR_MIRROR_CLIENT_ID_GLOBAL];
}

function main(): void {
  const editorParent = document.getElementById('editor');
  const toolbarParent = document.getElementById('toolbar-host');
  const titleInput = document.getElementById('title-input');

  if (editorParent === null || toolbarParent === null) return;

  // Локальный `Y.Doc` зеркала: владелец страницы, не нативного слоя.
  const doc = new Y.Doc();
  let mounted = false;

  const bridge = createMirrorBridge({
    doc,
    post: postToNative,
    injectedClientId: readInjectedClientId(),
    onDocumentApplied: () => {
      if (mounted) return;

      mounted = true;
      mountEditor(doc, editorParent, toolbarParent, titleInput);
    },
  });

  // Android доставляет сообщение в `document`, iOS — в `window`; событие одного
  // и того же сообщения приходит одним объектом, поэтому повтор отсекается по
  // идентичности, а не по содержимому.
  let lastEvent: unknown = null;

  const onMessage = (event: Event): void => {
    if (event === lastEvent) return;

    lastEvent = event;

    const data = (event as MessageEvent).data;
    if (typeof data === 'string') bridge.handle(data);
  };

  window.addEventListener('message', onMessage);
  (document as EventTarget).addEventListener('message', onMessage);

  window.addEventListener('pagehide', () => {
    bridge.dispose();
  });
}

/** Монтирует ProseMirror поверх уже применённого нативного документа. */
function mountEditor(
  doc: Y.Doc,
  editorParent: HTMLElement,
  toolbarParent: HTMLElement,
  titleInput: Element | null,
): void {
  const body = doc.getXmlFragment(EDITOR_BODY_ROOT);
  const title = doc.getText(EDITOR_TITLE_ROOT);

  const state = EditorState.create({
    schema: editorSchema,
    plugins: [ySyncPlugin(body)],
  });

  let toolbar: EditorToolbarHandle | null = null;

  const view: EditorView = new EditorView(editorParent, {
    state,
    // `this`, а не `view`: `ySyncPlugin` в конструкторе `EditorView` уже
    // отправляет первую транзакцию (приводит Yjs-документ к ProseMirror), и
    // обращение к `view` из замыкания в этот момент — TDZ (`Cannot access
    // 'view' before initialization`, найдено на устройстве в E4-S6).
    // ProseMirror вызывает обработчик как `dispatchTransaction.call(view, tr)`.
    dispatchTransaction(this: EditorView, transaction) {
      const nextState = this.state.apply(transaction);

      // Одна транзакция ProseMirror — одна транзакция Yjs. `ySyncPlugin` пишет
      // mark-атрибуты как `{}`, а контракт требует `true`; канонизация обязана
      // попасть в ту же транзакцию Yjs, иначе мост отправит два апдейта на одну
      // правку — первый с `{}` (неконтрактный, сервер закрывает сокет кодом
      // `DOCUMENT_SCHEMA_INVALID`), второй с `true`. На устройстве это давало
      // пять строк `yjs_updates` на одно нажатие (E4-S6, AC2).
      doc.transact(() => {
        this.updateState(nextState);
        canonicalizeEditorMarks(body);
      });

      toolbar?.update(nextState);
    },
  });

  toolbar = mountToolbar(view, toolbarParent, {
    // Кнопка даты не пишет в документ: она сообщает нативной стороне о жесте, а
    // маршрут расписания открывает страница (CAP-5). Канал тот же, что у моста.
    openSchedule: () => {
      postToNative(encodeEditorUiMessage('open-schedule'));
    },
  });

  bindTitle(titleInput, title);

  // Перехват в capture-фазе: ProseMirror обрабатывает `paste` на своём DOM и
  // вставил бы HTML как HTML раньше, чем всплыло бы до контейнера.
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

/**
 * Виджет `editor-host` — единственная дверь к WebView (E4-S2; AD-27, AD-33, AD-50).
 *
 * Почему `react-native-webview` импортируется только здесь. AD-50 и AC7 требуют
 * одной двери: замена редактора или движка WebView не должна трогать ни один
 * другой файл `src/`. Проверяется это статическим сканом в тестах, а не
 * договорённостью.
 *
 * Почему всё приходит пропсами. Виджету запрещено импортировать `shared/lib`
 * (`local/pages-no-shared-lib`), поэтому мост, его константы и ассет редактора
 * приходят сверху: страница получает их из публичного API `entities/note` и
 * передаёт сюда. Виджет не знает ни конверта, ни base64, ни размера чанка — он
 * только передаёт готовые строки в `postMessage` и отдаёт входящие сообщения
 * порту.
 *
 * Что видит пользователь при отказе. `unavailable` — нативный read-only
 * `fallback` внутри того же контента (UX-DR4): крэша нет, индикатор соединения и
 * существующие экраны `unavailable`/`error` не меняются.
 */

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ComponentType, ReactNode, Ref } from 'react';
import { WebView as NativeWebView, type WebViewProps } from 'react-native-webview';

import { Box } from '@/shared/ui';

import { createEditorHost, type EditorHostBridge } from '../model/editorHost';

/**
 * Почему тип компонента переопределён.
 *
 * `react-native-webview` 14.0.1 объявляет `class WebView<P = undefined>` с пропсами
 * `WebViewProps & P`, то есть `WebViewProps & undefined` = `never`: любой пропс в
 * JSX даёт ошибку типов. Приведение локальное и единственное — оно возвращает
 * ровно те пропсы, которые пакет сам и объявляет (`WebViewProps`), и не ослабляет
 * проверку ни для одного реального пропса. Менять `.d.ts` зависимости нельзя.
 */
type EditorWebViewProps = WebViewProps & { readonly ref?: Ref<NativeWebView> };

const WebView = NativeWebView as unknown as ComponentType<EditorWebViewProps>;

/** Пропсы виджета: ровно то, что приходит сверху (AD-50). */
export interface EditorHostProps {
  /** Порт моста из публичного API `entities/note`. */
  readonly bridge: EditorHostBridge;
  /** Локальный ассет редактора (OQ2): HTML-строка, без сетевых загрузок. */
  readonly html: string;
  /** Нативный read-only текст, если WebView не поднялся (UX-DR4). */
  readonly fallback: ReactNode;
  /** `testID` контейнера; WebView получает `<testID>-webview`. */
  readonly testID?: string;
}

/**
 * Единственное число вёрстки виджета: WebView растягивается по контейнеру.
 *
 * Это не токен цвета или типографики (AD-53 их не описывает), а геометрия
 * контейнера: без `flex: 1` WebView схлопнулся бы в ноль высоты. Поэтому число
 * локальное и одно, а не `StyleSheet` на весь виджет.
 */
const WEBVIEW_FILL = { flex: 1 } as const;

/**
 * Монтирует зеркало и держит его жизненный цикл.
 *
 * `key={reloadCount}` — пересоздание WebView: новое зеркало снова просит
 * состояние, а источником остаётся нативный `Y.Doc` (AC4). Кэша WebView нет.
 */
export function EditorHost({
  bridge,
  html,
  fallback,
  testID = 'note-view-editor',
}: EditorHostProps) {
  const webView = useRef<NativeWebView>(null);

  const controller = useMemo(
    () =>
      createEditorHost({
        bridge,
        send: (message: string) => {
          webView.current?.postMessage(message);
        },
      }),
    [bridge],
  );

  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );

  useEffect(() => {
    controller.attach();

    return () => {
      controller.detach();
    };
  }, [controller]);

  if (state.status === 'unavailable') {
    return (
      <Box fill testID={`${testID}-fallback`}>
        {fallback}
      </Box>
    );
  }

  return (
    <Box fill testID={testID}>
      <WebView
        key={state.reloadCount}
        ref={webView}
        source={{ html }}
        originWhitelist={['*']}
        injectedJavaScriptBeforeContentLoaded={controller.injectedJavaScript()}
        onMessage={(event) => {
          controller.handleMessage(event.nativeEvent.data);
        }}
        onError={() => {
          controller.handleFailure();
        }}
        onRenderProcessGone={() => {
          controller.handleFailure();
        }}
        style={WEBVIEW_FILL}
        testID={`${testID}-webview`}
      />
    </Box>
  );
}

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
 *
 * Почему тема читается здесь, а не приходит пропсом. Поверхность редактора —
 * это поверхность `WebView`, и её цвет знает только тот, кто монтирует WebView:
 * странице незачем знать, как именно красится редактор. Тема берётся из того же
 * резолвера, что и у стека навигации (`useThemeScheme`), поэтому переход на
 * заметку и сама заметка не могут разойтись по оттенку (AD-53).
 */

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ComponentType, ReactNode, Ref } from 'react';
import { WebView as NativeWebView, type WebViewProps } from 'react-native-webview';

import { parseEditorUiMessage } from '@/shared/config';
import { Box, tokens, useThemeScheme } from '@/shared/ui';

import { createEditorHost, type EditorHostBridge } from '../model/editorHost';
import { themeDocument } from '../model/themeDocument';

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
  /**
   * Жест «открыть расписание» из панели редактора (CAP-5).
   *
   * Панель живёт внутри WebView, а маршрут — нативный: кнопка даты отправляет
   * UI-сообщение моста, виджет перехватывает его до контентного разбора и
   * отдаёт странице готовым колбэком. Ни документ, ни конверт апдейтов от этого
   * не меняются.
   */
  readonly onOpenSchedule?: () => void;
  /** `testID` контейнера; WebView получает `<testID>-webview`. */
  readonly testID?: string;
}

/**
 * Геометрия контейнера: WebView растягивается по контейнеру.
 *
 * Это не токен цвета или типографики (AD-53 их не описывает), а геометрия:
 * без `flex: 1` WebView схлопнулся бы в ноль высоты. Поэтому число локальное и
 * одно, а не `StyleSheet` на весь виджет. Цвет поверхности сюда добавляется
 * отдельно, из токенов.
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
  onOpenSchedule,
  testID = 'note-view-editor',
}: EditorHostProps) {
  const webView = useRef<NativeWebView>(null);
  const theme = useThemeScheme();
  const palette = tokens[theme];

  /**
   * Почему фон задаётся контейнеру, а не только странице.
   *
   * `react-native-webview` 14.0.1 объявляет своему `WebView` белый фон
   * (`WebView.styles.js`) и ставит наш `style` последним в список
   * (`lib/WebView.android.js`: `webViewStyles = [container, webView, style]`),
   * поэтому без явного `backgroundColor` нативный `WebView` до первого кадра
   * страницы рисует белое пятно ровно на месте текста — то самое, что видел
   * пользователь на тёмной теме. Значение — семантика `bg`, та же, что у
   * страницы: два оттенка дали бы видимую полосу по краю.
   */
  const webViewStyle = useMemo(() => ({ ...WEBVIEW_FILL, backgroundColor: palette.bg }), [palette]);

  /**
   * Почему HTML подставляется здесь, а не приходит готовым сверху.
   *
   * `EDITOR_WEB_HTML` — закоммиченный ассет без знания о теме: палитра
   * подставляется в его маркер (`themeDocument`), и подстановка должна быть в
   * `source` до загрузки страницы. Смена темы перезагружает зеркало — это тот же
   * путь, что `key={reloadCount}`: страница снова просит состояние у нативного
   * `Y.Doc`, и правка не теряется.
   */
  const source = useMemo(
    () => ({ html: themeDocument(html, theme, palette) }),
    [html, theme, palette],
  );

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
        source={source}
        originWhitelist={['*']}
        injectedJavaScriptBeforeContentLoaded={controller.injectedJavaScript()}
        onMessage={(event) => {
          const raw = event.nativeEvent.data;
          /*
            UI-сообщение разбирается до контентного моста: у него другой конверт
            (два поля вместо трёх), и сессия моста отвергла бы его как
            `MALFORMED`, а счётчик отказов вырос бы на каждом нажатии даты.
            Незнакомое действие не выдаётся за известное (AD-38): оно просто не
            доходит до страницы, а не роняет обработчик.
          */
          const action = parseEditorUiMessage(raw);

          if (action !== null) {
            if (action === 'open-schedule') onOpenSchedule?.();

            return;
          }

          controller.handleMessage(raw);
        }}
        onError={() => {
          controller.handleFailure();
        }}
        onRenderProcessGone={() => {
          controller.handleFailure();
        }}
        style={webViewStyle}
        testID={`${testID}-webview`}
      />
    </Box>
  );
}

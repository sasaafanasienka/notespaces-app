/**
 * Жизненный цикл зеркала WebView — чистый контроллер (E4-S2; AD-27, NFR7).
 *
 * Почему без React. В сборке включён React Compiler, и он выводит зависимости
 * эффектов из потока данных: «смонтировать, дождаться `ready`, отдать документ,
 * пересоздать» нельзя держать на рукописном массиве зависимостей. Здесь
 * состояние и переходы, в компоненте — только `useSyncExternalStore` и пропсы.
 *
 * Почему виджет не знает протокола. Конверт, чанки и base64 живут в
 * `shared/lib/content/bridge`, но виджету запрещено импортировать `shared/lib`
 * (AD-50). Поэтому он получает порт `EditorHostBridge`: готовые строки
 * сообщений наружу и типизированный исход внутрь. Виджет не собирает и не
 * разбирает конверт — он только передаёт строки в `postMessage`.
 *
 * Три состояния и что они значат для экрана (AC5):
 * - `loading` — WebView монтируется или ждёт состояния; нативный read-only при
 *   этом не показывается, иначе пользователь увидел бы две версии текста;
 * - `ready` — зеркало получило документ и правки уходят в нативный `Y.Doc`;
 * - `unavailable` — WebView не поднялся: страница отдаёт нативный read-only
 *   (`fallback`), крэша нет и экраны отказа не меняются (UX-DR4).
 */

import { EDITOR_MIRROR_CLIENT_ID_GLOBAL } from '@/shared/config';

/** Исход одного сообщения, который виджет готов понимать (форма порта). */
export type EditorHostOutcome =
  | { readonly kind: 'ready' | 'accepted' | 'applied' }
  | { readonly kind: 'refused'; readonly code: string };

/**
 * Порт моста, который страница передаёт пропсами (AD-50).
 *
 * Совпадает по форме с `EditorBridgePort` из `entities/note`; ни одного импорта
 * из `shared/lib` виджет не получает. `mirrorClientId` — идентификатор, который
 * будет внедрён в зеркало до загрузки контента (AC3).
 */
export interface EditorHostBridge {
  readonly mirrorClientId: number;
  /** Полное состояние нативного документа: готовые сообщения. */
  encodeDocument(): readonly string[];
  /** Одно сообщение зеркала: типизированный исход, без исключений наружу. */
  receive(raw: unknown): EditorHostOutcome;
  /** Живые обновления нативного документа → готовые сообщения для зеркала. */
  observe(listener: (messages: readonly string[]) => void): () => void;
}

/** Состояние виджета: ровно то, что решает, что рисовать (AC5). */
export type EditorHostStatus = 'loading' | 'ready' | 'unavailable';

/** Снимок состояния. Ссылка стабильна, пока ничего не изменилось. */
export interface EditorHostState {
  readonly status: EditorHostStatus;
  /** Сколько раз WebView пересоздавали: меняет `key` и заново просит документ (AC4). */
  readonly reloadCount: number;
  /** Сколько сообщений зеркала применено к нативному документу. */
  readonly applied: number;
  /** Сколько сообщений отвергнуто и код последнего отказа (AD-38, без содержимого). */
  readonly refused: number;
  readonly lastRefusalCode: string | null;
}

/** Зависимости контроллера. */
export interface EditorHostOptions {
  readonly bridge: EditorHostBridge;
  /** Единственный канал наружу: `WebView.postMessage`. */
  readonly send: (message: string) => void;
}

/** Публичный контроллер виджета. */
export interface EditorHostController {
  getState(): EditorHostState;
  subscribe(listener: () => void): () => void;
  /** Подписка на живые обновления нативного документа (монтирование). */
  attach(): void;
  /** Отписка (размонтирование, отказ WebView). */
  detach(): void;
  /** Сообщение из WebView (`onMessage`). */
  handleMessage(raw: unknown): void;
  /** WebView не поднялся: нативный read-only, без крэша (AC5). */
  handleFailure(): void;
  /** Пересоздать зеркало: состояние снова придёт из нативного документа (AC4). */
  reload(): void;
  /** Скрипт до загрузки контента: `clientID` зеркала (AC3). */
  injectedJavaScript(): string;
}

const INITIAL_STATE: EditorHostState = {
  status: 'loading',
  reloadCount: 0,
  applied: 0,
  refused: 0,
  lastRefusalCode: null,
};

/** Один контроллер на один порт: второй означал бы второй документ и вторые подписки. */
export function createEditorHost(options: EditorHostOptions): EditorHostController {
  const listeners = new Set<() => void>();
  let state: EditorHostState = INITIAL_STATE;
  let unsubscribe: (() => void) | null = null;

  function publish(patch: Partial<EditorHostState>): void {
    const next: EditorHostState = { ...state, ...patch };

    if (
      next.status === state.status &&
      next.reloadCount === state.reloadCount &&
      next.applied === state.applied &&
      next.refused === state.refused &&
      next.lastRefusalCode === state.lastRefusalCode
    ) {
      return;
    }

    state = next;
    for (const listener of Array.from(listeners)) listener();
  }

  function attach(): void {
    if (unsubscribe !== null) return;

    unsubscribe = options.bridge.observe((messages) => {
      // До первого документа живые обновления не нужны: полное состояние всё
      // равно придёт в ответ на `ready`, а частичный документ в зеркале показал
      // бы пользователю обрезанный текст.
      if (state.status !== 'ready') return;

      for (const message of messages) options.send(message);
    });
  }

  function detach(): void {
    unsubscribe?.();
    unsubscribe = null;
  }

  return {
    getState: () => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    attach,
    detach,

    handleMessage(raw: unknown): void {
      let outcome: EditorHostOutcome;

      try {
        outcome = options.bridge.receive(raw);
      } catch {
        // Порт не имеет права ронять обработчик события WebView: неизвестный
        // исход считается отказом разбора (AD-38), а не крэшем экрана.
        outcome = { kind: 'refused', code: 'MALFORMED' };
      }

      if (outcome.kind === 'refused') {
        publish({ refused: state.refused + 1, lastRefusalCode: outcome.code });

        return;
      }

      if (outcome.kind === 'ready') {
        // Документ отдаётся ровно по просьбе зеркала: до `ready` страница ещё не
        // готова принимать сообщения, а после перезагрузки просьба придёт снова
        // (AC4: источник состояния — нативный `Y.Doc`, а не кэш WebView).
        const messages = options.bridge.encodeDocument();

        publish({ status: 'ready' });

        for (const message of messages) options.send(message);

        return;
      }

      publish({ applied: state.applied + 1, lastRefusalCode: null });
    },

    handleFailure(): void {
      detach();
      publish({ status: 'unavailable' });
    },

    reload(): void {
      // Подписка восстанавливается здесь же: после отказа WebView она была снята,
      // а новое зеркало снова ждёт документ (AC4).
      attach();
      publish({ status: 'loading', reloadCount: state.reloadCount + 1 });
    },

    injectedJavaScript(): string {
      return `window.${EDITOR_MIRROR_CLIENT_ID_GLOBAL}=${String(options.bridge.mirrorClientId)};true;`;
    },
  };
}

/**
 * Список workspace'ов на экране (E8-S1, AC1, AC2, AC6; AD-36, AD-51).
 *
 * Порядок, который держит этот модуль и проверяет тест:
 * 1. при монтировании выполняется **новый** проход: кэша нет ни в SQLite, ни в
 *    модуле, ни в `globalThis`, поэтому повторный вход в экран снова спрашивает
 *    сервер (AD-51, AC2);
 * 2. одновременные `open`/`reload` не дают двух проходов — single-flight, как у
 *    движка проекции: два экрана не должны соревноваться за один список;
 * 3. ответ старого поколения не применяется: ни строк, ни ошибки (AC6);
 * 4. после успешной мутации список **перечитывается запросом**, а не патчится
 *    локально: `reload` — тот же проход, что и `open`.
 *
 * Рендерера в стеке нет, поэтому ядро — контроллер без React; хук — тонкая
 * обвязка `useSyncExternalStore`, как у `useNoteOccurrences`.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import type { HttpTransport, Workspace, WorkspaceListResult } from '@/shared/api';

import {
  createWorkspaceOperations,
  type WorkspaceSessionAuth,
} from './workspaceApi';
import {
  buildWorkspaceListState,
  describeWorkspaceListFailure,
  type WorkspaceListFailure,
  type WorkspaceListState,
} from './workspaceListState';

/** Зависимости контроллера: единственная точка, которую подменяет тест. */
export interface WorkspaceListControllerDeps {
  /** Один полный проход по страницам (в приложении — `listAllWorkspaces`). */
  readonly load: () => Promise<WorkspaceListResult>;
}

/** Контроллер списка; React не нужен. */
export interface WorkspaceListController {
  getView(): WorkspaceListView;
  subscribe(listener: () => void): () => void;
  /** Первый проход (монтирование экрана). */
  open(): Promise<void>;
  /** Повторный проход: тот же путь, что и `open` (AC2). */
  reload(): Promise<void>;
  dispose(): void;
}

/**
 * Снимок списка: состояние экрана и контрактные строки рядом с ним.
 *
 * Контрактные строки нужны не экрану, а справочнику папок: он пишет
 * `name`/`kind`/`lifecycle` из ответа сервера, а `WorkspaceRow` — уже решение
 * экрана (вид, роль, возможности) и для записи справочника не годится: `kind`
 * там `personal`/`shared`, а не `PERSONAL`/`SHARED`. Поле лежит в снимке, а не
 * отдаётся отдельным методом, потому что `useSyncExternalStore` требует одного
 * стабильного значения: два источника разъехались бы на кадр.
 */
export interface WorkspaceListView extends WorkspaceListState {
  /** Строки контракта в порядке сервера: из них пишется справочник папок. */
  readonly items: readonly Workspace[];
}

/**
 * Создаёт контроллер списка (AC1, AC2).
 *
 * Начальное состояние — `loading`, а не `empty`: до первого ответа «областей
 * нет» было бы догадкой, а не фактом.
 */
export function createWorkspaceListController(
  deps: WorkspaceListControllerDeps,
): WorkspaceListController {
  const listeners = new Set<() => void>();
  let items: readonly Workspace[] = [];
  let loading = true;
  let failure: WorkspaceListFailure | null = null;
  /** Был ли хотя бы один успешный проход: от этого зависит «мигать ли» загрузкой. */
  let hasResult = false;
  let disposed = false;
  let inFlight: Promise<void> | null = null;

  const snapshot = (): WorkspaceListView => ({
    ...buildWorkspaceListState({ loading, failure, items }),
    items,
  });

  let view = snapshot();

  const emit = (): void => {
    view = snapshot();

    for (const listener of listeners) {
      listener();
    }
  };

  async function pass(): Promise<void> {
    if (disposed) return;

    // Первый проход показывает `loading`; повтор после данных — нет: список уже
    // на экране, и мигание заглушками на каждом перечитывании было бы шумом.
    if (!hasResult) {
      loading = true;
    }
    failure = null;
    emit();

    try {
      const result = await deps.load();

      if (disposed) return;

      // Поколение сменилось: ответ не применяется вовсе — ни строк, ни ошибки
      // от чужой сессии (AC6). Экран в этот момент принадлежит мёртвой сессии и
      // размонтируется gate'ом, поэтому состояние просто не меняется.
      if (!result.applied) {
        return;
      }

      items = result.list.items;
      hasResult = true;
      loading = false;
      failure = null;
    } catch (error) {
      if (disposed) return;

      loading = false;
      failure = describeWorkspaceListFailure(error);
    }

    emit();
  }

  function run(): Promise<void> {
    if (inFlight !== null) {
      return inFlight;
    }

    inFlight = pass().finally(() => {
      inFlight = null;
    });

    return inFlight;
  }

  return {
    getView(): WorkspaceListView {
      return view;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    open: run,
    reload: run,

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Параметры хука: сессия и точки подмены (AD-45, AD-50). */
export interface UseWorkspaceListOptions {
  /** Доступ к сессии: токен, refresh и поколение. */
  readonly auth: WorkspaceSessionAuth;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch`. */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке. */
  readonly apiOrigin?: string;
}

/** Результат хука: состояние, контрактные строки и явное перечитывание. */
export interface WorkspaceListResultView extends WorkspaceListView {
  /** Перечитать список запросом (AC2). */
  reload: () => void;
}

/**
 * Подписывает экран на список рабочых областей (AC2).
 *
 * Контроллер создаётся на монтирование, поэтому «повторный вход в экран» — это
 * новый контроллер с начальным `loading` и новым запросом, а не чтение памяти.
 */
export function useWorkspaceList(
  options: UseWorkspaceListOptions,
): WorkspaceListResultView {
  const { auth } = options;
  const transport = options.transport;
  const apiOrigin = options.apiOrigin;

  const controller = useMemo(() => {
    const operations = createWorkspaceOperations({
      auth,
      ...(transport === undefined ? {} : { transport }),
      ...(apiOrigin === undefined ? {} : { apiOrigin }),
    });

    return createWorkspaceListController({ load: () => operations.listWorkspaces() });
  }, [auth, transport, apiOrigin]);

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  useEffect(() => {
    void controller.open();
  }, [controller]);

  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const reload = useCallback(() => {
    void controller.reload();
  }, [controller]);

  return { ...view, reload };
}

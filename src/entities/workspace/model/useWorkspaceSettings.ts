/**
 * Настройки одной рабочей области: чтение, переименование, удаление и
 * восстановление (E8-S2, AC1–AC6, AC9; AD-11, AD-24, AD-32, AD-36, AD-48).
 *
 * Порядок, который держит этот модуль и проверяет тест:
 * 1. **Единственный источник статуса — `GET /workspaces/{id}`.** Он выполняется
 *    при открытии, по явному жесту и при возврате в foreground; периодического
 *    опроса нет вовсе: в контракте нет интервала (NFR5, AC6), поэтому ни
 *    интервального, ни отложенного цикла в срезе не появляется.
 * 2. **Одна мутация за раз.** Переименование, удаление и восстановление меняют
 *    одну и ту же `version`, поэтому занятость (`pending`) блокирует второе
 *    действие, а не создаёт гонку. После `202` состояние уже `deleting`, и
 *    повторное нажатие не отправляет второй `DELETE` (AC3).
 * 3. **Версия — вход, а не вывод.** `name`/`version` берутся из подтверждённого
 *    `Workspace`; `409 CONFLICT` показывается и перечитывается `GET`, но нового
 *    `PATCH` с «подставленной» версией не появляется (AC2).
 * 4. **Ключ идемпотентности принадлежит намерению.** `restore` создаёт его один
 *    раз; повтор после сетевого отказа уходит с тем же ключом и тем же телом, а
 *    `409 IDEMPOTENCY_KEY_REUSED` показывается и не ретраится (AC5, AD-48).
 * 5. **Ни одной локальной строки.** Модуль не знает ни о SQLite, ни о проекции:
 *    данные чистит только барьер AD-32 (AC7).
 *
 * Сага клиентом не отменяется: у контроллера нет операции «отменить удаление»
 * и не появится — контракт её не объявляет (AD-11, AC3).
 *
 * Рендерера в стеке нет, поэтому ядро — контроллер без React; хук — тонкая
 * обвязка `useSyncExternalStore`, как у `useWorkspaceList`.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import type {
  HttpTransport,
  WorkspaceDeleteInput,
  WorkspaceRestoreInput,
  WorkspaceResult,
  WorkspaceUpdateInput,
} from '@/shared/api';
import type { AppStateLike } from '@/shared/lib/sync';
import { COPY } from '@/shared/config';
import { createUlid } from '@/shared/lib/core';

import {
  canStartWorkspaceMutation,
  workspaceNameIssue,
  WORKSPACE_NAME_MAX_LENGTH,
  WORKSPACE_NAME_MIN_LENGTH,
} from './useCreateWorkspace';
import {
  createWorkspaceLifecycleOperations,
  type WorkspaceSessionAuth,
} from './workspaceApi';
import {
  blockedFailure,
  buildWorkspaceSettingsState,
  describeWorkspaceSettingsFailure,
  WORKSPACE_SETTINGS_REASONS,
  type WorkspaceSettingsFailure,
  type WorkspaceSettingsPending,
  type WorkspaceSettingsState,
} from './workspaceSettingsState';

/** Текст запрета, когда онлайн-мутация в этом состоянии сессии не начинается. */
const NEEDS_NETWORK_TEXT = COPY.workspaces.settings.needsNetwork;

/**
 * Намерение восстановления (AC5, AD-48).
 *
 * Версия фиксируется вместе с ключом: «то же тело» — это ровно та версия, против
 * которой намерение было создано, даже если экран успел перечитать область.
 */
interface RestoreIntent {
  readonly version: number;
  readonly idempotencyKey: string;
}

/** Зависимости контроллера: единственные точки, которые подменяет тест. */
export interface WorkspaceSettingsControllerDeps {
  /** `GET /workspaces/{id}` — единственный источник статуса (AC6). */
  readonly load: (workspaceId: string) => Promise<WorkspaceResult>;
  /** `PATCH` с merge-patch и версией (AC1). */
  readonly rename: (input: WorkspaceUpdateInput) => Promise<WorkspaceResult>;
  /** `DELETE` с версией (AC3). */
  readonly remove: (input: WorkspaceDeleteInput) => Promise<WorkspaceResult>;
  /** `POST /restore` с ключом намерения (AC5). */
  readonly restore: (input: WorkspaceRestoreInput) => Promise<WorkspaceResult>;
  /** Генератор ULID; в тестах — детерминированная последовательность. */
  readonly ulid?: () => string;
}

/** Контроллер экрана настроек; React не нужен. */
export interface WorkspaceSettingsController {
  getView(): WorkspaceSettingsState;
  subscribe(listener: () => void): () => void;
  /** Первое чтение (монтирование экрана). */
  open(): Promise<void>;
  /** Перечитывание: жест пользователя или возврат в foreground (AC6). */
  refresh(): Promise<void>;
  rename(name: string, online: boolean): Promise<void>;
  remove(online: boolean): Promise<void>;
  restore(online: boolean): Promise<void>;
  dispose(): void;
}

/**
 * Создаёт контроллер настроек области (AC1–AC6).
 *
 * `workspaceId` — параметр маршрута, а не состояние: контроллер создаётся под
 * одну область и не переключается между ними (переключение — новый экран).
 */
export function createWorkspaceSettingsController(
  workspaceId: string,
  deps: WorkspaceSettingsControllerDeps,
): WorkspaceSettingsController {
  const listeners = new Set<() => void>();
  const generateId = deps.ulid ?? createUlid;

  let workspace: WorkspaceSettingsState['workspace'] = null;
  let loading = true;
  let failure: WorkspaceSettingsFailure | null = null;
  let pending: WorkspaceSettingsPending = 'none';
  let conflict = false;
  let expired = false;
  let hasResult = false;
  let disposed = false;
  let inFlight: Promise<void> | null = null;
  let restoreIntent: RestoreIntent | null = null;

  let view = buildWorkspaceSettingsState({
    workspace,
    loading,
    failure,
    pending,
    conflict,
    expired,
  });

  const emit = (): void => {
    view = buildWorkspaceSettingsState({
      workspace,
      loading,
      failure,
      pending,
      conflict,
      expired,
    });

    for (const listener of listeners) {
      listener();
    }
  };

  /** Применяет отказ и снимает занятость; `gone` закрывает окно (AC5). */
  function fail(error: unknown): void {
    const described = describeWorkspaceSettingsFailure(error);

    if (described.kind === 'gone') {
      // `410` — серверный сигнал конца окна retention (AD-46): восстановление
      // больше не предлагается, намерение закрыто.
      expired = true;
      failure = null;
      restoreIntent = null;

      return;
    }

    failure = described;

    // Сетевой отказ оставляет намерение живым: повтор уйдёт с тем же ключом и
    // тем же телом (AC5). Любой другой отказ терминален — новое действие
    // начинается с нового намерения.
    if (described.kind !== 'network') {
      restoreIntent = null;
    }
  }

  /**
   * `409 CONFLICT` — конфликт версии: показать, перечитать `GET`, не повторять.
   *
   * Касается всех трёх мутаций: версия у области одна, и её устаревание —
   * одинаковый случай для переименования, удаления и восстановления. Повтор
   * остаётся жестом пользователя и уходит с версией из нового чтения (AC2).
   */
  async function afterConflict(): Promise<void> {
    conflict = true;
    failure = null;
    pending = 'none';
    emit();
    await run();
  }

  async function pass(): Promise<void> {
    if (disposed) return;

    if (!hasResult) {
      loading = true;
    }
    emit();

    try {
      const result = await deps.load(workspaceId);

      if (disposed) return;

      // Поколение сменилось: ответ не применяется вовсе — ни области, ни
      // ошибки от чужой сессии (AD-36).
      if (!result.applied) return;

      workspace = result.workspace;
      hasResult = true;
      loading = false;
      failure = null;
      // Успешное чтение — серверное доказательство, что окно ещё не закрыто.
      expired = false;
    } catch (error) {
      if (disposed) return;

      loading = false;
      fail(error);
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

  /** Общий вход трёх действий: сессия, занятость и решение модели. */
  function readyToAct(
    action: 'rename' | 'delete' | 'restore',
    online: boolean,
  ): boolean {
    if (disposed || pending !== 'none') return false;

    if (!online) {
      failure = blockedFailure('NEEDS_NETWORK', NEEDS_NETWORK_TEXT);
      emit();

      return false;
    }

    const reason = view.actions[
      action === 'rename'
        ? 'renameBlockedReason'
        : action === 'delete'
          ? 'deleteBlockedReason'
          : 'restoreBlockedReason'
    ];
    const allowed = view.actions[
      action === 'rename' ? 'canRename' : action === 'delete' ? 'canDelete' : 'canRestore'
    ];

    if (!allowed) {
      // Локальный запрет: запрос не отправляется (AC4, AC8; AD-10).
      failure = blockedFailure('BLOCKED', reason ?? WORKSPACE_SETTINGS_REASONS.unsupported);
      emit();

      return false;
    }

    failure = null;
    conflict = false;

    return true;
  }

  return {
    getView(): WorkspaceSettingsState {
      return view;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    open: run,
    refresh: run,

    async rename(name: string, online: boolean): Promise<void> {
      if (!readyToAct('rename', online)) return;

      const version = view.version;
      if (version === null) return;

      // Имя проверяется тем же правилом, что и при создании (E8-S1): пустое и
      // длиннее 120 до сервера не уходят, но и не обрезаются (AC1).
      const issue = workspaceNameIssue(name);
      if (issue !== null) {
        failure = blockedFailure(
          issue === 'empty' ? 'NAME_EMPTY' : 'NAME_TOO_LONG',
          issue === 'empty'
            ? COPY.workspaces.nameIssue.empty
            : COPY.workspaces.nameIssue.tooLongWithMin(
                WORKSPACE_NAME_MAX_LENGTH,
                WORKSPACE_NAME_MIN_LENGTH,
              ),
        );
        emit();

        return;
      }

      pending = 'rename';
      emit();

      try {
        const result = await deps.rename({ workspaceId, name, version });

        if (disposed) return;

        if (result.applied) {
          // `200` — новая версия и имя берутся из ответа, а не из введённого.
          workspace = result.workspace;
          failure = null;
        }
      } catch (error) {
        if (disposed) return;

        const described = describeWorkspaceSettingsFailure(error);

        if (described.kind === 'conflict') {
          // `409 CONFLICT` — конфликт версии, а не повод повторять: показываем
          // его и перечитываем состояние; новый `PATCH` — только жест
          // пользователя и только с версией из этого чтения (AC2).
          await afterConflict();

          return;
        }

        fail(error);
      }

      pending = 'none';
      emit();
    },

    async remove(online: boolean): Promise<void> {
      if (!readyToAct('delete', online)) return;

      const version = view.version;
      if (version === null) return;

      pending = 'delete';
      emit();

      try {
        const result = await deps.remove({ workspaceId, version });

        if (disposed) return;

        if (result.applied) {
          // `202` несёт `Workspace` с `lifecycle: 'DELETING'`: статус берётся из
          // ответа, а не додумывается (AC3). Второй `DELETE` не отправится:
          // фаза уже `deleting`, и `canDelete` ложно.
          workspace = result.workspace;
          failure = null;
        }
      } catch (error) {
        if (disposed) return;

        if (describeWorkspaceSettingsFailure(error).kind === 'conflict') {
          await afterConflict();

          return;
        }

        fail(error);
      }

      pending = 'none';
      emit();
    },

    async restore(online: boolean): Promise<void> {
      if (!readyToAct('restore', online)) return;

      const version = view.version;
      if (version === null) return;

      // Ключ и версия фиксируются один раз на намерение: повтор после сетевого
      // отказа уходит с тем же ключом и тем же телом (AC5).
      restoreIntent ??= { version, idempotencyKey: generateId() };
      const intent = restoreIntent;

      pending = 'restore';
      emit();

      try {
        const result = await deps.restore({
          workspaceId,
          version: intent.version,
          idempotencyKey: intent.idempotencyKey,
        });

        if (disposed) return;

        if (result.applied) {
          workspace = result.workspace;
          failure = null;
          restoreIntent = null;
        }
      } catch (error) {
        if (disposed) return;

        if (describeWorkspaceSettingsFailure(error).kind === 'conflict') {
          await afterConflict();

          return;
        }

        fail(error);
      }

      pending = 'none';
      emit();
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Параметры хука: маршрут, сессия и точки подмены (AD-45, AD-50). */
export interface UseWorkspaceSettingsOptions {
  /** Идентификатор области из маршрута. */
  readonly workspaceId: string;
  /** Доступ к сессии: токен, refresh и поколение. */
  readonly auth: WorkspaceSessionAuth;
  /** Состояние сессии как строка: мутации начинаются только в `AUTHENTICATED`. */
  readonly sessionState: string;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch`. */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке. */
  readonly apiOrigin?: string;
  /**
   * Адаптер `AppState`; в приложении — `deviceAppState` из этого среза.
   *
   * Необязателен намеренно: без него хук не подписывается на foreground, и
   * модуль остаётся импортируемым без `react-native` — иначе чистое ядро нельзя
   * было бы проверить тестом в node (рендерера в стеке нет).
   */
  readonly appState?: AppStateLike;
}

/** Результат хука: состояние плюс четыре жеста. */
export interface WorkspaceSettingsResultView extends WorkspaceSettingsState {
  /** Сессия позволяет онлайн-мутацию (иначе запрос не начнётся). */
  readonly online: boolean;
  readonly refresh: () => void;
  readonly rename: (name: string) => void;
  readonly remove: () => void;
  readonly restore: () => void;
}

/**
 * Подписывает экран на контроллер настроек (AC1–AC6).
 *
 * Контроллер создаётся на монтирование: «повторный вход в экран» — это новое
 * чтение `GET /workspaces/{id}`, а не чтение памяти (AD-51). Возврат из
 * background — тот же `refresh`, что и жест: подписка живёт здесь, потому что
 * это поведение экрана, а не модели.
 */
export function useWorkspaceSettings(
  options: UseWorkspaceSettingsOptions,
): WorkspaceSettingsResultView {
  const { auth, sessionState, workspaceId, appState } = options;
  const transport = options.transport;
  const apiOrigin = options.apiOrigin;
  const online = canStartWorkspaceMutation(sessionState);

  const controller = useMemo(() => {
    const operations = createWorkspaceLifecycleOperations({
      auth,
      ...(transport === undefined ? {} : { transport }),
      ...(apiOrigin === undefined ? {} : { apiOrigin }),
    });

    return createWorkspaceSettingsController(workspaceId, {
      load: (id) => operations.getWorkspace(id),
      rename: (input) => operations.renameWorkspace(input),
      remove: (input) => operations.deleteWorkspace(input),
      restore: (input) => operations.restoreWorkspace(input),
    });
  }, [auth, transport, apiOrigin, workspaceId]);

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  useEffect(() => {
    void controller.open();
  }, [controller]);

  // Возврат в foreground — тот же `GET`, что и жест; таймера нет (AC6).
  //
  // Адаптер приходит снаружи (`deviceAppState` из этого же среза) и не
  // импортируется здесь: срез обязан оставаться импортируемым без
  // `react-native`, иначе его чистое ядро нельзя проверить тестом в node.
  useEffect(() => {
    if (appState === undefined) return;

    let previous = appState.currentState;
    const subscription = appState.addEventListener('change', (next) => {
      if (next === 'active' && previous !== 'active') {
        void controller.refresh();
      }

      previous = next;
    });

    return () => {
      subscription?.remove?.();
    };
  }, [appState, controller]);

  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const refresh = useCallback(() => {
    void controller.refresh();
  }, [controller]);

  // `online` захвачен замыканием: жест читает его в момент нажатия.
  const rename = useCallback(
    (name: string) => {
      void controller.rename(name, online);
    },
    [controller, online],
  );

  const remove = useCallback(() => {
    void controller.remove(online);
  }, [controller, online]);

  const restore = useCallback(() => {
    void controller.restore(online);
  }, [controller, online]);

  return { ...view, online, refresh, rename, remove, restore };
}

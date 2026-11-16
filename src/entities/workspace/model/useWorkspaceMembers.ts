/**
 * Секция участников: чтение списка и удаление участника (E8-S3, AC1–AC5; AD-11,
 * AD-18, AD-36, AD-48, AD-51).
 *
 * Порядок, который держит этот модуль и проверяет тест:
 * 1. **Один `GET` без пагинации.** `GET /workspaces/{id}/members` выполняется при
 *    монтировании секции; кэша нет, поэтому «повторное открытие» — новое чтение,
 *    а не чтение памяти (AD-51).
 * 2. **`204` перечитывает список, а не патчит его.** Удаление не правит массив
 *    участников по месту: сервер — владелец списка, и после успеха уходит тот же
 *    `GET` (AC3).
 * 3. **Одна строка за раз.** Пока запрос по строке идёт, второе нажатие по ней
 *    (и по любой другой) не отправляет второй `DELETE`: это была бы другая
 *    операция без ключа идемпотентности (AC3, AD-48).
 * 4. **Себя владелец не удаляет.** Решение принимает `canRemoveMember`; контроллер
 *    не отправляет запрос для строки без разрешения — ни по роли, ни по `ownerId`
 *    (AC5, AD-10).
 * 5. **Ни одной локальной строки.** Модуль не знает ни о SQLite, ни о проекции,
 *    ни об очереди команд: участники — онлайн-чтение без проекции (AD-18, AD-41).
 *
 * Рендерера в стеке нет, поэтому ядро — контроллер без React; хук — тонкая
 * обвязка `useSyncExternalStore`, как у `useWorkspaceSettings`.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import type {
  HttpTransport,
  RemoveWorkspaceMemberInput,
  RemoveWorkspaceMemberResult,
  WorkspaceMember,
  WorkspaceMembersResult,
} from '@/shared/api';

import { canStartWorkspaceMutation } from './useCreateWorkspace';
import {
  blockedMembersFailure,
  buildWorkspaceMembersState,
  describeWorkspaceMembersFailure,
  memberBlockText,
  WORKSPACE_MEMBERS_REASONS,
  type WorkspaceMembersFailure,
  type WorkspaceMembersFailureScope,
  type WorkspaceMembersState,
  type WorkspaceMembersWorkspace,
} from './membersState';
import {
  createWorkspaceMemberOperations,
  type WorkspaceSessionAuth,
} from './workspaceApi';

/** Зависимости контроллера: единственные точки, которые подменяет тест. */
export interface WorkspaceMembersControllerDeps {
  /** `GET /workspaces/{id}/members` (AC1). */
  readonly load: (workspaceId: string) => Promise<WorkspaceMembersResult>;
  /** `DELETE …/members/{userId}` без тела и без ключа (AC3). */
  readonly remove: (
    input: RemoveWorkspaceMemberInput,
  ) => Promise<RemoveWorkspaceMemberResult>;
}

/**
 * Что нужно решению о строке (AC5).
 *
 * `currentUserId` — принципал сессии; `null` означает «ещё не известен», и тогда
 * владельца защищает только `Workspace.ownerId`.
 */
export interface WorkspaceMembersContext {
  readonly workspace: WorkspaceMembersWorkspace | null;
  readonly currentUserId: string | null;
}

/** Контроллер секции; React не нужен. */
export interface WorkspaceMembersController {
  getView(): WorkspaceMembersState;
  subscribe(listener: () => void): () => void;
  /** Первое чтение (монтирование секции). */
  open(): Promise<void>;
  /** Перечитывание по жесту пользователя. */
  refresh(): Promise<void>;
  /** Убрать участника; `online` — сессия позволяет онлайн-мутацию. */
  remove(userId: string, online: boolean): Promise<void>;
  dispose(): void;
}

/**
 * Создаёт контроллер секции (AC1–AC5).
 *
 * `workspaceId` — параметр маршрута, а не состояние: контроллер живёт под одну
 * область. Роль и владелец приходят значением (`context`): если роль сменится,
 * секция создаётся заново — это новое чтение, а не тихо устаревшие кнопки.
 */
export function createWorkspaceMembersController(
  workspaceId: string,
  context: WorkspaceMembersContext,
  deps: WorkspaceMembersControllerDeps,
): WorkspaceMembersController {
  const listeners = new Set<() => void>();

  let members: readonly WorkspaceMember[] | null = null;
  let loading = true;
  let failure: WorkspaceMembersFailure | null = null;
  let failureScope: WorkspaceMembersFailureScope | null = null;
  let pendingUserId: string | null = null;
  let deletionInProgress = false;
  let hasResult = false;
  let disposed = false;
  let inFlight: Promise<void> | null = null;

  const snapshot = (): WorkspaceMembersState =>
    buildWorkspaceMembersState({
      members,
      loading,
      failure,
      failureScope,
      pendingUserId,
      workspace: context.workspace,
      currentUserId: context.currentUserId,
      deletionInProgress,
    });

  let view = snapshot();

  const emit = (): void => {
    view = snapshot();

    for (const listener of listeners) {
      listener();
    }
  };

  /** Применяет отказ операции; `409 WORKSPACE_DELETION_IN_PROGRESS` гасит действия. */
  function fail(error: unknown, scope: WorkspaceMembersFailureScope): void {
    const described = describeWorkspaceMembersFailure(error);

    failure = described;
    failureScope = scope;

    // Сервер сказал, что сага идёт: предлагать удаление дальше значило бы
    // обещать тот же `409` (AC4).
    if (described.kind === 'deletion-in-progress') {
      deletionInProgress = true;
    }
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

      // Поколение сменилось: ответ не применяется вовсе — ни списка, ни отказа
      // от чужой сессии (AD-36).
      if (!result.applied) return;

      members = result.page.items;
      hasResult = true;
      loading = false;
      failure = null;
      failureScope = null;
    } catch (error) {
      if (disposed) return;

      loading = false;
      fail(error, 'read');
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
    getView(): WorkspaceMembersState {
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

    async remove(userId: string, online: boolean): Promise<void> {
      if (disposed || pendingUserId !== null) return;

      // Строки, которой нет в подтверждённом списке, не существует: запрос по
      // ней был бы действием «вслепую» (AC3).
      const row = view.rows.find((candidate) => candidate.userId === userId);
      if (row === undefined) return;

      if (!online) {
        // Онлайн-мутация без сессии не начинается: это не отказ сервера, и
        // выдавать его за серверный нельзя (AD-48).
        failure = blockedMembersFailure(
          'NEEDS_NETWORK',
          WORKSPACE_MEMBERS_REASONS.needsNetwork,
        );
        failureScope = 'action';
        emit();

        return;
      }

      if (!row.canRemove) {
        // Локальный запрет: запрос не отправляется (AC5; AD-10, AD-11).
        // Если запрет вызван идущей сагой, причина называется сагой, а не
        // «незнакомой ролью»: `409 WORKSPACE_DELETION_IN_PROGRESS` — это не
        // отсутствие прав (AC4).
        failure = blockedMembersFailure(
          'BLOCKED',
          view.deletionInProgress
            ? WORKSPACE_MEMBERS_REASONS.deletionInProgress
            : row.blockedReason === null
              ? WORKSPACE_MEMBERS_REASONS.unsupported
              : memberBlockText(row.blockedReason),
        );
        failureScope = 'action';
        emit();

        return;
      }

      failure = null;
      failureScope = null;
      pendingUserId = userId;
      emit();

      try {
        const result = await deps.remove({ workspaceId, userId });

        if (disposed) return;

        pendingUserId = null;

        if (!result.applied) {
          // Ответ старого поколения: список не перечитывается, состояние не
          // меняется (AD-36).
          emit();

          return;
        }

        // `204` не несёт тела: список перечитывается запросом, а не патчится
        // локально (AC3, AD-51).
        await run();

        return;
      } catch (error) {
        if (disposed) return;

        pendingUserId = null;
        const described = describeWorkspaceMembersFailure(error);

        if (described.kind === 'not-found') {
          // `404` — участника или области больше нет: перечитываем список, чтобы
          // экран показывал то, что существует (AC4).
          fail(error, 'action');
          emit();
          await run();

          return;
        }

        fail(error, 'action');
      }

      emit();
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Параметры хука: маршрут, сессия, область и точки подмены (AD-45, AD-50). */
export interface UseWorkspaceMembersOptions {
  /** Идентификатор области из маршрута. */
  readonly workspaceId: string;
  /** Доступ к сессии: токен, refresh и поколение. */
  readonly auth: WorkspaceSessionAuth;
  /** Состояние сессии как строка: мутации начинаются только в `AUTHENTICATED`. */
  readonly sessionState: string;
  /** Область, чью роль и владельца читает решение (AC5). */
  readonly workspace: WorkspaceMembersWorkspace | null;
  /** Принципал сессии; `null` — ещё не известен. */
  readonly currentUserId: string | null;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch`. */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке. */
  readonly apiOrigin?: string;
}

/** Результат хука: состояние плюс два жеста. */
export interface WorkspaceMembersResultView extends WorkspaceMembersState {
  /** Сессия позволяет онлайн-мутацию (иначе запрос не начнётся). */
  readonly online: boolean;
  readonly refresh: () => void;
  readonly remove: (userId: string) => void;
}

/**
 * Подписывает секцию на контроллер (AC1–AC5).
 *
 * Контроллер создаётся на монтирование секции: «повторное открытие экрана» — это
 * новое чтение `GET …/members`, а не чтение памяти (AD-51). Секция монтируется
 * только там, где её разрешает экран настроек, поэтому у `PERSONAL` запроса не
 * бывает вовсе (AC6).
 */
export function useWorkspaceMembers(
  options: UseWorkspaceMembersOptions,
): WorkspaceMembersResultView {
  const { auth, sessionState, workspaceId, workspace, currentUserId } = options;
  const transport = options.transport;
  const apiOrigin = options.apiOrigin;
  const online = canStartWorkspaceMutation(sessionState);

  // Роль, вид и владелец — часть ключа контроллера: их смена создаёт новую секцию
  // и новое чтение, а не оставляет тихо устаревшие кнопки (AC5).
  const kind = workspace === null ? null : workspace.kind;
  const role = workspace === null ? null : workspace.role;
  const ownerId = workspace === null ? null : workspace.ownerId;

  const controller = useMemo(() => {
    const operations = createWorkspaceMemberOperations({
      auth,
      ...(transport === undefined ? {} : { transport }),
      ...(apiOrigin === undefined ? {} : { apiOrigin }),
    });

    return createWorkspaceMembersController(
      workspaceId,
      { workspace, currentUserId },
      {
        load: (id) => operations.listMembers(id),
        remove: (input) => operations.removeMember(input),
      },
    );
    // `workspace`/`currentUserId` читаются как значения через `kind`/`role`/
    // `ownerId` и `currentUserId`: объект области пересоздаётся на каждое чтение
    // `GET`, и зависеть от его идентичности значило бы перечитывать участников
    // при каждом обновлении версии области.
  }, [auth, transport, apiOrigin, workspaceId, kind, role, ownerId, currentUserId]);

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

  const refresh = useCallback(() => {
    void controller.refresh();
  }, [controller]);

  // `online` захвачен замыканием: жест читает его в момент нажатия.
  const remove = useCallback(
    (userId: string) => {
      void controller.remove(userId, online);
    },
    [controller, online],
  );

  return { ...view, online, refresh, remove };
}

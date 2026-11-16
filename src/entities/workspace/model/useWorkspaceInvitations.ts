/**
 * Секция приглашений: чтение списка, создание и отзыв (E8-S4, AC1–AC7; AD-11,
 * AD-13, AD-18, AD-36, AD-48, AD-51).
 *
 * Порядок, который держит этот модуль и проверяет тест:
 * 1. **Один `GET` без пагинации.** `GET /workspaces/{id}/invitations` выполняется
 *    при монтировании секции; кэша нет, поэтому «повторное открытие» — новое
 *    чтение, а не чтение памяти (AD-51, AC5).
 * 2. **Ключ идемпотентности живёт намерение, а не попытку.** `idempotencyKey`
 *    рождается один раз вместе с email и переиспользуется при повторе; новый
 *    ключ появляется только после успеха или при смене адреса. Иначе повтор
 *    после сетевого отказа стал бы другой операцией, а `IDEMPOTENCY_KEY_REUSED`
 *    потерял бы смысл (AD-48, AC3).
 * 3. **`201` и `204` перечитывают список, а не патчат его.** Сервер — владелец
 *    списка, и после успеха уходит тот же `GET`: приглашение, добавленное или
 *    отозванное «по месту», разошлось бы с сервером при первом же отказе (AC2,
 *    AC6).
 * 4. **Одна строка за раз.** Пока запрос по строке идёт, второе нажатие по ней
 *    (и по любой другой) не отправляет второй `DELETE`: это была бы другая
 *    операция без ключа идемпотентности (AC6, AD-48).
 * 5. **Ни одной локальной строки.** Модуль не знает ни о SQLite, ни о проекции,
 *    ни об очереди команд: приглашения — онлайн-чтение без проекции (AD-18,
 *    AD-51).
 * 6. **Никакой почты и никакой ссылки.** Здесь нет ни отправки письма, ни сборки
 *    ссылки-приглашения: секрет приглашения приходит приглашённому вне приложения,
 *    а контракт 1.1.0 не возвращает его владельцу (AD-13, AC7).
 *
 * Рендерера в стеке нет, поэтому ядро — контроллер без React; хук — тонкая
 * обвязка `useSyncExternalStore`, как у `useWorkspaceMembers`.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import type {
  CreateInvitationInput,
  CreateInvitationResult,
  HttpTransport,
  Invitation,
  RevokeWorkspaceInvitationInput,
  RevokeWorkspaceInvitationResult,
  WorkspaceInvitationsResult,
} from '@/shared/api';
import { createUlid } from '@/shared/lib/core';

import { canStartWorkspaceMutation } from './useCreateWorkspace';
import { invitationEmailIssue } from './invitationEmail';
import {
  blockedInvitationsFailure,
  buildWorkspaceInvitationsState,
  createInvitationIntent,
  describeWorkspaceInvitationsFailure,
  invitationEmailIssueCode,
  invitationEmailIssueText,
  WORKSPACE_INVITATIONS_REASONS,
  type WorkspaceInvitationIntent,
  type WorkspaceInvitationsFailure,
  type WorkspaceInvitationsFailureScope,
  type WorkspaceInvitationsState,
} from './invitationsState';
import {
  createWorkspaceInvitationOperations,
  type WorkspaceSessionAuth,
} from './workspaceApi';

/** Зависимости контроллера: единственные точки, которые подменяет тест. */
export interface WorkspaceInvitationsControllerDeps {
  /** `GET …/invitations` (AC5). */
  readonly load: (workspaceId: string) => Promise<WorkspaceInvitationsResult>;
  /** `POST …/invitations` с ключом намерения (AC2, AC3). */
  readonly create: (input: CreateInvitationInput) => Promise<CreateInvitationResult>;
  /** `DELETE …/invitations/{id}` без тела и без ключа (AC6). */
  readonly revoke: (
    input: RevokeWorkspaceInvitationInput,
  ) => Promise<RevokeWorkspaceInvitationResult>;
  /** Генератор ULID; в тестах — детерминированная последовательность. */
  readonly ulid?: () => string;
}

/** Контроллер секции; React не нужен. */
export interface WorkspaceInvitationsController {
  getView(): WorkspaceInvitationsState;
  subscribe(listener: () => void): () => void;
  /** Первое чтение (монтирование секции). */
  open(): Promise<void>;
  /** Перечитывание по жесту пользователя. */
  refresh(): Promise<void>;
  /** Ввод email; смена адреса начинает новое намерение (AC3). */
  setEmail(email: string): void;
  /** Отправляет приглашение; повтор использует тот же ключ и то же тело (AC3). */
  submit(online: boolean): Promise<void>;
  /** Отзывает приглашение по строке; `online` — сессия позволяет мутацию (AC6). */
  revoke(invitationId: string, online: boolean): Promise<void>;
  dispose(): void;
}

/**
 * Создаёт контроллер секции (AC1–AC6).
 *
 * `workspaceId` — параметр маршрута, а не состояние: контроллер живёт под одну
 * область. Email-черновик и намерение — часть контроллера, а не разметки: форма
 * перерисовывается, а ключ намерения обязан пережить перерисовку, иначе повтор
 * ушёл бы с другим ключом.
 */
export function createWorkspaceInvitationsController(
  workspaceId: string,
  deps: WorkspaceInvitationsControllerDeps,
): WorkspaceInvitationsController {
  const listeners = new Set<() => void>();
  const generateId = deps.ulid ?? createUlid;

  let invitations: readonly Invitation[] | null = null;
  let loading = true;
  let failure: WorkspaceInvitationsFailure | null = null;
  let failureScope: WorkspaceInvitationsFailureScope | null = null;
  let pendingInvitationId: string | null = null;
  let creating = false;
  let deletionInProgress = false;
  let email = '';
  let intent: WorkspaceInvitationIntent | null = null;
  let hasResult = false;
  let disposed = false;
  let inFlight: Promise<void> | null = null;

  const snapshot = (): WorkspaceInvitationsState =>
    buildWorkspaceInvitationsState({
      invitations,
      loading,
      failure,
      failureScope,
      pendingInvitationId,
      creating,
      deletionInProgress,
      email,
    });

  let view = snapshot();

  const emit = (): void => {
    view = snapshot();

    for (const listener of listeners) {
      listener();
    }
  };

  /** Применяет отказ операции; `409 WORKSPACE_DELETION_IN_PROGRESS` гасит действия. */
  function fail(error: unknown, scope: WorkspaceInvitationsFailureScope): void {
    const described = describeWorkspaceInvitationsFailure(error);

    failure = described;
    failureScope = scope;

    // Сервер сказал, что сага идёт: предлагать приглашение дальше значило бы
    // обещать тот же `409` (AC4).
    if (described.kind === 'deletion-in-progress') {
      deletionInProgress = true;
    }
  }

  /** Локальный запрет: запрос не отправлялся (AC1, AC4; AD-48). */
  function block(
    code: string,
    text: string,
    scope: WorkspaceInvitationsFailureScope,
  ): void {
    failure = blockedInvitationsFailure(code, text);
    failureScope = scope;
    emit();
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

      invitations = result.page.items;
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
    getView(): WorkspaceInvitationsState {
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

    setEmail(next: string): void {
      // Во время запроса ввод заблокирован: иначе новая строка уже не совпадает
      // с телом, которое в полёте, а успех очистил бы и её.
      if (disposed || creating) return;

      email = next;

      // Новый адрес — новое намерение: старое тело уже не соответствует тому,
      // что видит пользователь, и ключ к нему больше не относится (AC3).
      if (intent !== null && intent.email !== next) {
        intent = null;
      }

      // Правка поля снимает прошлый локальный отказ формы: иначе экран показывал
      // бы ошибку предыдущего намерения над уже другим адресом.
      if (failure?.kind === 'blocked' && failureScope === 'create') {
        failure = null;
        failureScope = null;
      }

      emit();
    },

    async submit(onlineNow: boolean): Promise<void> {
      if (disposed || creating) return;

      // `DEGRADED`/`REJECTED` не начинают онлайн-мутацию вовсе (AD-48): никакого
      // запроса, никакой постановки в очередь.
      if (!onlineNow) {
        block(
          'NEEDS_NETWORK',
          WORKSPACE_INVITATIONS_REASONS.needsNetwork,
          'create',
        );

        return;
      }

      // Сервер уже сказал, что область удаляется: запрос снова получил бы тот же
      // `409`, поэтому он не отправляется — и это проверяется в контроллере, а не
      // только цветом кнопки (AC4).
      if (deletionInProgress) {
        block(
          'BLOCKED',
          WORKSPACE_INVITATIONS_REASONS.deletionInProgress,
          'create',
        );

        return;
      }

      const issue = invitationEmailIssue(email);
      if (issue !== null) {
        // Запрос не отправляется: форма проверяется ровно по контракту, и
        // `422` обязан быть показан, а не предотвращён догадкой (AC1).
        block(invitationEmailIssueCode(issue), invitationEmailIssueText(issue), 'create');

        return;
      }

      // Намерение создаётся один раз: ключ не перегенерируется на повтор, иначе
      // сервер увидел бы другую операцию (AC3).
      intent ??= createInvitationIntent(email, generateId);
      const pending = intent;

      creating = true;
      failure = null;
      failureScope = null;
      emit();

      try {
        const result = await deps.create({
          workspaceId,
          email: pending.email,
          idempotencyKey: pending.idempotencyKey,
        });

        if (disposed) return;

        // Поколение сменилось: ни успеха, ни ошибки от чужой сессии (AD-36).
        if (!result.applied) {
          creating = false;
          emit();

          return;
        }

        // Успех: форма очищается, намерение закрыто — следующее получит новый
        // ключ (AC2, AC3).
        creating = false;
        email = '';
        intent = null;

        // Список перечитывается запросом, а не дополняется локально (AD-51).
        await run();

        return;
      } catch (caught) {
        if (disposed) return;

        creating = false;
        fail(caught, 'create');
      }

      emit();
    },

    async revoke(invitationId: string, onlineNow: boolean): Promise<void> {
      if (disposed || pendingInvitationId !== null || creating) return;

      // Строки, которой нет в подтверждённом списке, не существует: запрос по
      // ней был бы действием «вслепую» (AC6).
      const row = view.rows.find((candidate) => candidate.invitationId === invitationId);
      if (row === undefined) return;

      if (!onlineNow) {
        block(
          'NEEDS_NETWORK',
          WORKSPACE_INVITATIONS_REASONS.needsNetwork,
          'revoke',
        );

        return;
      }

      if (!row.revocable) {
        // Локальный запрет: у неактивного приглашения отзывать нечего, а
        // незнакомый статус не получает прав (AC6, AD-38). Причина называется
        // своей строкой, а не «нет доступа»: роль здесь ни при чём.
        block(
          'BLOCKED',
          view.deletionInProgress
            ? WORKSPACE_INVITATIONS_REASONS.deletionInProgress
            : WORKSPACE_INVITATIONS_REASONS.notPending,
          'revoke',
        );

        return;
      }

      failure = null;
      failureScope = null;
      pendingInvitationId = invitationId;
      emit();

      try {
        const result = await deps.revoke({ workspaceId, invitationId });

        if (disposed) return;

        pendingInvitationId = null;

        if (!result.applied) {
          // Ответ старого поколения: список не перечитывается, состояние не
          // меняется (AD-36).
          emit();

          return;
        }

        // `204` не несёт тела — в том числе «already inactive»: список
        // перечитывается запросом, а не патчится локально (AC6, AD-51).
        await run();

        return;
      } catch (error) {
        if (disposed) return;

        pendingInvitationId = null;
        const described = describeWorkspaceInvitationsFailure(error);

        if (described.kind === 'not-found') {
          // `404` — приглашения или области больше нет: сначала перечитываем
          // список, чтобы экран показывал то, что существует, и только потом
          // ставим отказ. Обратный порядок стёр бы код: успешное чтение снимает
          // прошлый отказ, и `404` исчез бы с экрана, не будучи показанным (AC6).
          await run();

          if (disposed) return;

          fail(error, 'revoke');
          emit();

          return;
        }

        fail(error, 'revoke');
      }

      emit();
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Параметры хука: маршрут, сессия и точки подмены (AD-45, AD-50). */
export interface UseWorkspaceInvitationsOptions {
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
}

/** Результат хука: состояние плюс четыре жеста. */
export interface UseWorkspaceInvitationsResult extends WorkspaceInvitationsState {
  /** Сессия позволяет онлайн-мутацию (иначе запрос не начнётся). */
  readonly online: boolean;
  readonly refresh: () => void;
  readonly setEmail: (email: string) => void;
  readonly submit: () => void;
  readonly revoke: (invitationId: string) => void;
}

/**
 * Подписывает секцию на контроллер (AC1–AC6).
 *
 * Контроллер создаётся на монтирование секции: «повторное открытие экрана» — это
 * новое чтение `GET …/invitations`, а не чтение памяти (AD-51). Секция
 * монтируется только там, где её разрешает экран настроек, поэтому у `PERSONAL` и
 * вне `READY` запроса не бывает вовсе.
 */
export function useWorkspaceInvitations(
  options: UseWorkspaceInvitationsOptions,
): UseWorkspaceInvitationsResult {
  const { auth, sessionState, workspaceId } = options;
  const transport = options.transport;
  const apiOrigin = options.apiOrigin;
  const online = canStartWorkspaceMutation(sessionState);

  const controller = useMemo(() => {
    const operations = createWorkspaceInvitationOperations({
      auth,
      ...(transport === undefined ? {} : { transport }),
      ...(apiOrigin === undefined ? {} : { apiOrigin }),
    });

    return createWorkspaceInvitationsController(workspaceId, {
      load: (id) => operations.listInvitations(id),
      create: (input) => operations.createInvitation(input),
      revoke: (input) => operations.revokeInvitation(input),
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

  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const refresh = useCallback(() => {
    void controller.refresh();
  }, [controller]);

  const setEmail = useCallback(
    (next: string) => {
      controller.setEmail(next);
    },
    [controller],
  );

  // `online` захвачен замыканием: жест читает его в момент нажатия.
  const submit = useCallback(() => {
    void controller.submit(online);
  }, [controller, online]);

  const revoke = useCallback(
    (invitationId: string) => {
      void controller.revoke(invitationId, online);
    },
    [controller, online],
  );

  return { ...view, online, refresh, setEmail, submit, revoke };
}

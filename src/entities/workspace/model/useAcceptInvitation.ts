/**
 * Приём приглашения: форма, запрос и стирание секрета (E8-S5, AC2–AC6; AD-13,
 * AD-36, AD-38, AD-48, AD-51).
 *
 * Порядок, который держит этот модуль и проверяет тест:
 * 1. **Ничего не отправляется само.** Ни при открытии экрана, ни при вставке
 *    токена: `submit` — единственный жест, который шлёт запрос (AC2). Ссылка
 *    только заполняет поле — пользователь видит, что именно принимает.
 * 2. **Токен живёт намерение, а не экран.** Он приходит из ссылки или из поля,
 *    уходит телом и стирается в момент, когда запрос завершился — успехом,
 *    отказом сервера или сменой поколения сессии (AC5). Ни локальной таблицы, ни
 *    защищённого хранилища секретов, ни модульной переменной, ни глобального
 *    объекта: после стирания значения в состоянии экрана нет вовсе.
 * 3. **Отказ не повторяется.** `403`/`409`/`410` терминальны; сетевой отказ
 *    помечен `repeatable`, но повтором занимается пользователь, а не таймер
 *    (AD-48). Автоматического таймера здесь нет.
 * 4. **Два нажатия — один запрос.** Пока запрос идёт, второй не начинается; после
 *    `accepted` третий не начинается тоже.
 * 5. **Ни одной локальной строки.** Модуль не знает ни о SQLite, ни о проекции,
 *    ни об очереди команд: приём — онлайн-операция без кэша (AD-48, AD-51).
 *
 * Рендерера в стеке нет, поэтому ядро — контроллер без React; хук — тонкая
 * обвязка `useSyncExternalStore`, как у секции приглашений (E8-S4).
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import type {
  AcceptInvitationInput,
  AcceptInvitationResult,
  HttpTransport,
  Workspace,
} from '@/shared/api';

import { canStartWorkspaceMutation } from './useCreateWorkspace';
import {
  invitationTokenIssue,
  invitationTokenIssueCode,
} from './invitationLink';
import {
  blockedAcceptFailure,
  buildInvitationAcceptState,
  describeAcceptInvitationFailure,
  invalidTokenFailure,
  INVITATION_ACCEPT_NEEDS_NETWORK,
  type InvitationAcceptFailure,
  type InvitationAcceptState,
} from './invitationAcceptState';
import {
  createInvitationAcceptOperations,
  type WorkspaceSessionAuth,
} from './workspaceApi';

/** Зависимости контроллера: единственная точка, которую подменяет тест. */
export interface AcceptInvitationControllerDeps {
  /** `POST /invitations/accept` с телом ровно `{token}` (AC3). */
  readonly accept: (input: AcceptInvitationInput) => Promise<AcceptInvitationResult>;
}

/** Контроллер экрана; React не нужен. */
export interface AcceptInvitationController {
  getView(): InvitationAcceptState;
  subscribe(listener: () => void): () => void;
  /** Ввод токена: вставка, правка или значение из ссылки (AC2). */
  setToken(token: string): void;
  /** Единственный жест, который отправляет запрос (AC2, AC3). */
  submit(online: boolean): Promise<void>;
  /** Закрытие экрана: токен стирается, подписки снимаются (AC5). */
  dispose(): void;
}

/**
 * Создаёт контроллер экрана (AC2–AC6).
 *
 * `initialToken` — токен из ссылки: он попадает в то же поле, что и вставленный
 * руками, и всё равно требует подтверждения (AC2). Токен не копируется никуда,
 * кроме состояния контроллера: это единственное место, где он существует.
 */
export function createAcceptInvitationController(
  deps: AcceptInvitationControllerDeps,
  initialToken = '',
): AcceptInvitationController {
  const listeners = new Set<() => void>();

  let token = initialToken;
  let submitting = false;
  let failure: InvitationAcceptFailure | null = null;
  // Принятая область: ответ `200` в том виде, в каком его отдал клиент. Живёт
  // только здесь — ни в SQLite, ни в модуле (AC5, AD-51).
  let accepted: Workspace | null = null;
  let disposed = false;

  const snapshot = (): InvitationAcceptState =>
    buildInvitationAcceptState({ token, submitting, failure, accepted });

  let view = snapshot();

  const emit = (): void => {
    view = snapshot();

    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getView(): InvitationAcceptState {
      return view;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    setToken(next: string): void {
      // Во время запроса ввод заблокирован: иначе новое значение уже не совпадает
      // с телом, которое в полёте, а успех стёр бы и его.
      if (disposed || submitting || accepted !== null) return;

      token = next;

      // Правка поля снимает прошлый локальный отказ формы: иначе экран показывал
      // бы ошибку предыдущего значения над уже другим токеном (AC2).
      if (failure?.kind === 'invalid-token' || failure?.kind === 'blocked') {
        failure = null;
      }

      emit();
    },

    async submit(onlineNow: boolean): Promise<void> {
      if (disposed || submitting || accepted !== null) return;

      // `DEGRADED`/`REJECTED` не начинают онлайн-мутацию вовсе (AD-48): никакого
      // запроса, никакой постановки в очередь. Токен при этом остаётся в поле —
      // запрос не уходил, и стирать нечего (AC5).
      if (!onlineNow) {
        failure = blockedAcceptFailure(
          'NEEDS_NETWORK',
          INVITATION_ACCEPT_NEEDS_NETWORK,
        );
        emit();

        return;
      }

      const issue = invitationTokenIssue(token);
      if (issue !== null) {
        // Запрос не отправляется: форма проверяется ровно по контракту (AC2).
        failure = invalidTokenFailure(issue, invitationTokenIssueCode(issue));
        emit();

        return;
      }

      // Тело запроса — ровно текущее значение поля: контроллер не пересобирает
      // токен ни из ссылки, ни из сессии (AD-13).
      const body = token;

      submitting = true;
      failure = null;
      emit();

      try {
        const result = await deps.accept({ token: body });

        if (disposed) return;

        submitting = false;

        // Смена поколения посреди запроса: ни области, ни отказа не применяем, но
        // намерение завершено — токен стирается, экран уже мёртв (AD-36, AC5).
        if (!result.applied) {
          token = '';
          emit();

          return;
        }

        accepted = result.workspace;

        // Секрет больше не нужен: приём состоялся, и токен не переживает экран
        // (AC5).
        token = '';
      } catch (caught) {
        if (disposed) return;

        submitting = false;
        failure = describeAcceptInvitationFailure(caught);

        // Запрос ушёл — значит токен израсходован: он не остаётся ни в состоянии,
        // ни в собранном тексте отказа (AC5, AD-39). Повтор после отказа требует
        // нового ввода, а не «того же тела из памяти».
        token = '';
      }

      emit();
    },

    dispose(): void {
      disposed = true;
      // Закрытие экрана стирает секрет даже если запрос не завершился (AC5).
      token = '';
      failure = null;
      listeners.clear();
      // Снимок пересобирается без уведомления: подписчиков уже нет, а последнее
      // прочитанное состояние не должно продолжать нести секрет.
      view = snapshot();
    },
  };
}

/** Параметры хука: сессия, токен из ссылки и точки подмены (AD-45, AD-50). */
export interface UseAcceptInvitationOptions {
  /** Доступ к сессии: токен, refresh и поколение. */
  readonly auth: WorkspaceSessionAuth;
  /** Состояние сессии как строка: мутации начинаются только в `AUTHENTICATED`. */
  readonly sessionState: string;
  /** Токен из ссылки; пустая строка — ссылки не было (AC2). */
  readonly initialToken?: string;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch`. */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
}

/** Результат хука: состояние плюс два жеста. */
export interface UseAcceptInvitationResult extends InvitationAcceptState {
  /** Сессия позволяет онлайн-мутацию (иначе запрос не начнётся). */
  readonly online: boolean;
  readonly setToken: (token: string) => void;
  readonly submit: () => void;
}

/**
 * Подписывает экран на контроллер (AC2–AC6).
 *
 * Контроллер создаётся на монтирование экрана и пересоздаётся, когда приходит
 * другой токен из ссылки: новая ссылка — новое намерение, и прошлое состояние
 * (включая принятую область) к нему не относится.
 */
export function useAcceptInvitation(
  options: UseAcceptInvitationOptions,
): UseAcceptInvitationResult {
  const { auth, sessionState } = options;
  const initialToken = options.initialToken ?? '';
  const transport = options.transport;
  const apiOrigin = options.apiOrigin;
  const online = canStartWorkspaceMutation(sessionState);

  const controller = useMemo(() => {
    const operations = createInvitationAcceptOperations({
      auth,
      ...(transport === undefined ? {} : { transport }),
      ...(apiOrigin === undefined ? {} : { apiOrigin }),
    });

    return createAcceptInvitationController(
      { accept: (input) => operations.acceptInvitation(input) },
      initialToken,
    );
  }, [auth, transport, apiOrigin, initialToken]);

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const setToken = useCallback(
    (next: string) => {
      controller.setToken(next);
    },
    [controller],
  );

  // `online` захвачен замыканием: жест читает его в момент нажатия.
  const submit = useCallback(() => {
    void controller.submit(online);
  }, [controller, online]);

  return { ...view, online, setToken, submit };
}

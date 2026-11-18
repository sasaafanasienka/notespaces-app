/**
 * Создание общей рабочей области (E8-S1, AC3–AC6; AD-10, AD-36, AD-38, AD-48).
 *
 * Ключ идемпотентности живёт **намерение**, а не попытку. Поэтому контроллер
 * держит не «последний запрос», а `intent`: `id` (ULID) и `idempotencyKey`
 * рождаются один раз, тело из них собирается один раз, и повтор после сетевого
 * отказа уходит с тем же ключом и тем же телом (AC4). Новый ключ появляется
 * только тогда, когда появилось новое намерение: после успеха (форма
 * очищается) или после того, как пользователь изменил имя.
 *
 * Один POST на намерение — не «пока не получится»: клиент не повторяет `POST`
 * ни при каком отказе, повтор — жест пользователя. `401` —
 * единственное исключение, и его делает клиент: один single-flight refresh и
 * одна переигровка **того же** тела с **тем же** ключом (AC6).
 *
 * Чего здесь нет: очереди команд, офлайна и второго пути записи (AD-48). В
 * `DEGRADED`/`REJECTED` запрос не начинается вовсе: модель отдаёт
 * `needsNetwork`, кнопка не отправляет, и вторая очередь «на всякий случай» не
 * появляется.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import {
  ApiError,
  type CreateWorkspaceInput,
  type CreateWorkspaceResult,
  type HttpTransport,
} from '@/shared/api';
import { COPY } from '@/shared/config';
import { createUlid } from '@/shared/lib/core';

import { createWorkspaceOperations, type WorkspaceSessionAuth } from './workspaceApi';

/**
 * Максимальная длина имени по контракту (`Workspace.name`/`CreateWorkspaceRequest`).
 *
 * Число не выдумано: `openapi.yaml` объявляет `minLength: 1`, `maxLength: 120`.
 * Клиент им **не обрезает** имя — он только не отправляет заведомо неверное и
 * говорит об этом словом. Обрезка подменила бы ввод пользователя, а `422`
 * обязан быть показан, а не предотвращён догадкой (AC3).
 */
export const WORKSPACE_NAME_MAX_LENGTH = 120;

/**
 * Минимальная длина имени: `minLength: 1` у той же схемы.
 *
 * Пустая строка — не имя, и отправлять её значит получать `422` на заведомо
 * пустой ввод.
 */
export const WORKSPACE_NAME_MIN_LENGTH = 1;

/** Единственное состояние сессии, в котором онлайн-мутация начинается (AC5). */
export const WORKSPACE_MUTATION_SESSION_STATE = 'AUTHENTICATED';

/**
 * Начинается ли онлайн-мутация в этом состоянии сессии (AC5, AD-36).
 *
 * `DEGRADED` — «access истёк, refresh не выполнен из-за сети»: выгрузка
 * запрещена, значит и создание области не начинается. `REJECTED` и
 * `LOGGED_OUT` — тем более. Чистая функция, чтобы это правило проверялось
 * тестом, а не взглядом на JSX.
 */
export function canStartWorkspaceMutation(sessionState: string): boolean {
  return sessionState === WORKSPACE_MUTATION_SESSION_STATE;
}

/** Что не так с именем; `null` — имя принимается контрактом. */
export type WorkspaceNameIssue = 'empty' | 'too-long';

/**
 * Проверка имени по контракту, без нормализации (AC3).
 *
 * Ни `trim`, ни приведения регистра, ни обрезки: `Дача ` и `Дача` — разные
 * имена, и решает это сервер. Проверяются только границы `1…120`.
 */
export function workspaceNameIssue(name: string): WorkspaceNameIssue | null {
  if (name.length < WORKSPACE_NAME_MIN_LENGTH) {
    return 'empty';
  }

  if (name.length > WORKSPACE_NAME_MAX_LENGTH) {
    return 'too-long';
  }

  return null;
}

/**
 * Намерение создать область (AC3, AC4).
 *
 * `workspaceId` и `idempotencyKey` — разные ULID: первый становится `id` ресурса,
 * второй — заголовком `Idempotency-Key`. Оба создаются один раз и живут ровно
 * столько, сколько живёт намерение.
 */
export interface WorkspaceCreateIntent {
  readonly workspaceId: string;
  readonly name: string;
  readonly idempotencyKey: string;
}

/** Создаёт намерение: два ULID и имя как есть (AC3). */
export function createWorkspaceIntent(
  name: string,
  generateId: () => string = createUlid,
): WorkspaceCreateIntent {
  return {
    workspaceId: generateId(),
    name,
    idempotencyKey: generateId(),
  };
}

/** Фаза формы: `created` — успех, после которого имя очищено. */
export type WorkspaceCreatePhase = 'idle' | 'pending' | 'failed' | 'created';

/** Что показывает экран создания. */
export interface WorkspaceCreateView {
  /** Имя как ввёл пользователь. */
  readonly name: string;
  readonly phase: WorkspaceCreatePhase;
  /** Текст отказа; `null` — отказа нет. */
  readonly error: string | null;
  /** Код отказа (`Problem.code`, `UNSUPPORTED`, `NETWORK`); `null` — нет отказа. */
  readonly errorCode: string | null;
  /** Осмыслен ли повтор того же намерения (тот же ключ и тело). */
  readonly repeatable: boolean;
  /** Сессия не позволяет онлайн-мутацию: запрос не начнётся (AC5). */
  readonly needsNetwork: boolean;
  /** Можно ли нажать «Создать» сейчас. */
  readonly canSubmit: boolean;
  /**
   * Сколько успешных созданий было: рост — сигнал «перечитай список» (AC2).
   *
   * Счётчик, а не колбэк: экран вызывает перечитывание эффектом на примитив,
   * поэтому React Compiler не теряет зависимость, а контроллер не держит
   * чужую функцию в замыкании.
   */
  readonly createdRevision: number;
}

/**
 * Применяет состояние сессии к виду формы (AC5).
 *
 * Отдельная чистая функция, потому что контроллер не знает о сессии: она
 * приходит аргументом и меняется независимо от «что введено». Так одно и то же
 * правило проверяется тестом, а не взглядом на JSX, и `DEGRADED` нельзя
 * «забыть» ни в кнопке, ни в `submit`.
 */
export function workspaceCreateAvailability(
  view: WorkspaceCreateView,
  online: boolean,
): WorkspaceCreateView {
  return {
    ...view,
    needsNetwork: !online,
    canSubmit: online && view.canSubmit,
  };
}

/** Причина отказа создания в терминах экрана. */
interface CreateFailure {
  readonly code: string;
  readonly text: string;
  readonly repeatable: boolean;
}

/** Текст отказа по умолчанию: пустая строка в состоянии отказа запрещена. */
const UNKNOWN_CREATE_FAILURE_TEXT = COPY.workspaces.createFailure.unknown;

/**
 * Превращает отказ в типизированное состояние (AC3, AC4, AD-38).
 *
 * `IDEMPOTENCY_KEY_REUSED` показывается, а не обходится: повтор с тем же ключом
 * и другим телом — уже другая операция, и «тихо сменить ключ» значило бы
 * выдать чужой результат за свой. Поэтому у этого кода `repeatable: false`.
 */
function describeCreateFailure(error: unknown): CreateFailure {
  if (error instanceof ApiError) {
    if (error.kind === 'aborted') {
      return {
        code: 'INVALID_REQUEST',
        text: COPY.workspaces.createFailure.aborted,
        repeatable: false,
      };
    }

    if (error.kind === 'network') {
      return {
        code: 'NETWORK',
        text: COPY.workspaces.createFailure.network,
        repeatable: true,
      };
    }

    const code = error.code ?? 'UNSUPPORTED';

    switch (code) {
      case 'IDEMPOTENCY_KEY_REUSED':
        return {
          code,
          text: COPY.workspaces.createFailure.idempotencyReused,
          repeatable: false,
        };
      case 'VALIDATION_FAILED':
        return {
          code,
          text: COPY.workspaces.createFailure.validation(
            WORKSPACE_NAME_MIN_LENGTH,
            WORKSPACE_NAME_MAX_LENGTH,
          ),
          repeatable: false,
        };
      case 'FORBIDDEN':
        return {
          code,
          text: COPY.workspaces.createFailure.forbidden,
          repeatable: false,
        };
      case 'RATE_LIMITED':
      case 'SERVICE_UNAVAILABLE':
        return {
          code,
          text: COPY.workspaces.createFailure.overloaded(code),
          repeatable: true,
        };
      default:
        // Неизвестный код не повторяем: `AD-38` требует не маппить незнакомое в
        // «повторим», а показать его как есть.
        return {
          code,
          text: COPY.workspaces.createFailure.serverRejected(code),
          repeatable: false,
        };
    }
  }

  return { code: 'UNSUPPORTED', text: UNKNOWN_CREATE_FAILURE_TEXT, repeatable: false };
}

/** Зависимости контроллера: единственные точки, которые подменяет тест. */
export interface WorkspaceCreateControllerDeps {
  /** Один `POST /workspaces` (в приложении — `client.createWorkspace`). */
  readonly create: (input: CreateWorkspaceInput) => Promise<CreateWorkspaceResult>;
  /** Генератор ULID; в тестах — детерминированная последовательность. */
  readonly ulid?: () => string;
}

/** Контроллер формы создания; React не нужен. */
export interface WorkspaceCreateController {
  getView(): WorkspaceCreateView;
  subscribe(listener: () => void): () => void;
  /** Ввод имени; смена имени начинает новое намерение (AC4). */
  setName(name: string): void;
  /**
   * Отправляет намерение; повтор использует тот же ключ и то же тело (AC4).
   *
   * `online` приходит аргументом: состояние сессии — не свойство формы, и
   * `DEGRADED` обязан останавливать запрос в самом контроллере, а не только
   * серым цветом кнопки (AC5).
   */
  submit(online: boolean): Promise<void>;
  dispose(): void;
}

/**
 * Создаёт контроллер формы (AC3–AC6).
 *
 * Начальное состояние — `idle` с пустым именем и `canSubmit: false`: отправлять
 * пустое имя нечего. Про сессию контроллер не знает — `online` приходит
 * аргументом `submit`, а вид дополняется `workspaceCreateAvailability`.
 */
export function createWorkspaceCreateController(
  deps: WorkspaceCreateControllerDeps,
): WorkspaceCreateController {
  const listeners = new Set<() => void>();
  const generateId = deps.ulid ?? createUlid;

  let name = '';
  let phase: WorkspaceCreatePhase = 'idle';
  let error: string | null = null;
  let errorCode: string | null = null;
  let repeatable = false;
  let intent: WorkspaceCreateIntent | null = null;
  let createdRevision = 0;
  let disposed = false;

  function build(): WorkspaceCreateView {
    const issue = workspaceNameIssue(name);
    const pending = phase === 'pending';

    return {
      name,
      phase,
      error,
      errorCode,
      repeatable,
      // Доступность приходит извне (`workspaceCreateAvailability`): сам вид
      // формы про сессию не знает.
      needsNetwork: false,
      canSubmit: !pending && issue === null,
      createdRevision,
    };
  }

  let view = build();

  const emit = (): void => {
    view = build();

    for (const listener of listeners) {
      listener();
    }
  };

  function fail(failure: CreateFailure): void {
    phase = 'failed';
    error = failure.text;
    errorCode = failure.code;
    repeatable = failure.repeatable;
    emit();
  }

  return {
    getView(): WorkspaceCreateView {
      return view;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    setName(next: string): void {
      // Во время запроса ввод заблокирован: иначе новая строка уже не совпадает
      // с телом, которое в полёте, а успех очистил бы и её.
      if (disposed || phase === 'pending') return;

      name = next;

      // Новый ввод имени — новое намерение: старое тело уже не соответствует
      // тому, что видит пользователь, и ключ к нему больше не относится (AC4).
      if (intent !== null && intent.name !== next) {
        intent = null;
      }

      // Правка поля снимает прошлый отказ: иначе экран показывал бы ошибку
      // предыдущего намерения над уже другим именем.
      if (phase === 'failed') {
        phase = 'idle';
        error = null;
        errorCode = null;
        repeatable = false;
      }

      emit();
    },

    async submit(online: boolean): Promise<void> {
      if (disposed || phase === 'pending') return;

      // `DEGRADED`/`REJECTED` не начинают онлайн-мутацию вовсе (AC5): никакого
      // запроса, никакой постановки в очередь.
      if (!online) return;

      const issue = workspaceNameIssue(name);
      if (issue !== null) {
        fail({
          code: issue === 'empty' ? 'NAME_EMPTY' : 'NAME_TOO_LONG',
          text:
            issue === 'empty'
              ? COPY.workspaces.nameIssue.empty
              : COPY.workspaces.nameIssue.tooLong(WORKSPACE_NAME_MAX_LENGTH),
          repeatable: false,
        });

        return;
      }

      // Намерение создаётся один раз: `id` и ключ не перегенерируются на
      // повтор, иначе сервер увидел бы другую операцию (AC4).
      intent ??= createWorkspaceIntent(name, generateId);
      const pending = intent;

      phase = 'pending';
      error = null;
      errorCode = null;
      repeatable = false;
      emit();

      try {
        const result = await deps.create({
          id: pending.workspaceId,
          name: pending.name,
          idempotencyKey: pending.idempotencyKey,
        });

        if (disposed) return;

        // Поколение сменилось: ни успеха, ни ошибки от чужой сессии (AC6).
        if (!result.applied) {
          phase = 'idle';
          emit();

          return;
        }

        // Успех: форма очищается, намерение закрыто — следующее получит новый
        // ключ (AC3, AC4).
        phase = 'created';
        name = '';
        intent = null;
        error = null;
        errorCode = null;
        repeatable = false;
        createdRevision += 1;
        emit();
      } catch (caught) {
        if (disposed) return;

        fail(describeCreateFailure(caught));
      }
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Параметры хука: сессия и точки подмены (AD-45, AD-50). */
export interface UseCreateWorkspaceOptions {
  /** Доступ к сессии: токен, refresh и поколение. */
  readonly auth: WorkspaceSessionAuth;
  /** Состояние сессии как строка: только `AUTHENTICATED` разрешает мутацию (AC5). */
  readonly sessionState: string;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch`. */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке. */
  readonly apiOrigin?: string;
}

/** Результат хука: состояние плюс два жеста. */
export interface CreateWorkspaceResultView extends WorkspaceCreateView {
  setName: (name: string) => void;
  submit: () => void;
}

/**
 * Подписывает форму на контроллер (AC3–AC6).
 *
 * Контроллер не зависит от состояния сессии и поэтому не пересоздаётся при
 * переходе `AUTHENTICATED → DEGRADED`: введённое имя не теряется, а доступность
 * применяется чистой функцией `workspaceCreateAvailability` к тому же виду.
 */
export function useCreateWorkspace(
  options: UseCreateWorkspaceOptions,
): CreateWorkspaceResultView {
  const { auth, sessionState } = options;
  const transport = options.transport;
  const apiOrigin = options.apiOrigin;
  const online = canStartWorkspaceMutation(sessionState);

  const controller = useMemo(() => {
    const operations = createWorkspaceOperations({
      auth,
      ...(transport === undefined ? {} : { transport }),
      ...(apiOrigin === undefined ? {} : { apiOrigin }),
    });

    return createWorkspaceCreateController({
      create: (input) => operations.createWorkspace(input),
    });
  }, [auth, transport, apiOrigin]);

  const raw = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  const view = workspaceCreateAvailability(raw, online);

  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const setName = useCallback(
    (next: string) => {
      controller.setName(next);
    },
    [controller],
  );

  // `online` захвачен замыканием: `submit` читает его в момент жеста, а не в
  // момент создания контроллера.
  const submit = useCallback(() => {
    void controller.submit(online);
  }, [controller, online]);

  return { ...view, setName, submit };
}

/**
 * Триггеры сессии синхронизации (E6-S7; AD-30, AD-36).
 *
 * Четыре повода запросить сессию, и ни одного сверх них:
 *
 * 1. явный жест — `syncNow()`;
 * 2. возврат приложения на экран — `AppState` → `active`;
 * 3. вход/восстановление сессии — `AUTHENTICATED` (зовёт `SyncSessionScope`);
 * 4. локальный коммит — событие среза `notifyLocalCommit` (постановка команды в
 *    outbox, резолюция конфликта, успешная правка контента).
 *
 * Чего здесь нет и почему:
 * - **подписки на сеть.** «Сеть восстановилась» — это снова `AUTHENTICATED`
 *   (AD-36) или прошедший HTTP-запрос, а не второй канал состояния. Новых
 *   зависимостей эпик не заводит.
 * - **Своих таймеров.** Триггер не откладывает и не дебаунсит: он просит прогон
 *   сейчас, а наложение срабатываний схлопывает сам движок сессии (флаг «нужен
 *   ещё один прогон»). Поэтому в файле нет ни одного отложенного вызова.
 * - **Сети.** Ни одного запроса: движок приходит портом `runSync`.
 * - **Второго single-flight.** Он у сессии: второй запрос возвращает тот же
 *   промис и добавляет ровно один дополнительный прогон. Здесь только снимок
 *   для экрана.
 */

import { isAppStateActive, type AppStateLike } from '../realtime';
import { subscribeLocalCommit } from './localCommits';
import {
  failureCodeOf,
  type SyncRunResult,
  type SyncSkipReason,
  type SyncTriggerReason,
} from './session';

/**
 * Событие локального коммита живёт в `localCommits.ts`, а наружу срез отдаёт
 * его отсюда: экрану и композиции не нужно знать, в каком файле лежит множество
 * слушателей, а `triggers` — единственный владелец подписки.
 */
export {
  LOCAL_COMMIT_KINDS,
  notifyLocalCommit,
  resetLocalCommitListeners,
  subscribeLocalCommit,
  type LocalCommitKind,
} from './localCommits';

/** Итог последнего прогона глазами экрана. */
export type SyncTriggerOutcome = 'completed' | 'skipped' | 'discarded' | 'failed';

/** Снимок триггеров: то, что читают `useSyncExternalStore` и индикатор (AC3). */
export interface SyncTriggerSnapshot {
  /** Идёт ли прогон прямо сейчас. */
  readonly running: boolean;
  /** Причина текущего (или последнего) прогона. */
  readonly reason: SyncTriggerReason | null;
  /** Сколько запросов прогона завершено (растёт и при схлопнутых триггерах). */
  readonly runs: number;
  /** Исход последнего прогона; `null` — прогонов ещё не было. */
  readonly lastOutcome: SyncTriggerOutcome | null;
  /** Причина пропуска последнего прогона. */
  readonly lastSkip: SyncSkipReason | null;
  /** Код отказа последнего прогона (без сообщения: AD-39). */
  readonly lastFailureCode: string | null;
  /** Момент завершения последнего прогона. */
  readonly lastFinishedAt: number | null;
  /** Последний результат целиком: счётчики и трасса шагов. */
  readonly lastResult: SyncRunResult | null;
}

/** Порты триггеров: один вызов движка плюс среда. */
export interface SyncTriggersPorts {
  /** Вход в сессию; приходит из композиции, а не импортом движка. */
  readonly runSync: (reason: SyncTriggerReason) => Promise<SyncRunResult>;
  /** `AppState` устройства; в тестах — объект с тем же контрактом. */
  readonly appState?: AppStateLike;
  /** Часы снимка; в тестах — фиксированные. */
  readonly now?: () => number;
}

/** Публичный контроллер триггеров. */
export interface SyncTriggers {
  /** Запрос прогона по причине; никогда не отклоняется. */
  requestSync(reason?: SyncTriggerReason): Promise<SyncTriggerSnapshot>;
  /** Явный жест пользователя. */
  syncNow(): Promise<SyncTriggerSnapshot>;
  /** Подписка на `AppState` и локальные коммиты; идемпотентна. */
  start(): void;
  /** Снимает подписки, не трогая движок. */
  stop(): void;
  /** Снимок для `useSyncExternalStore`. */
  getSnapshot(): SyncTriggerSnapshot;
  /** Подписка на смену снимка. */
  subscribe(listener: () => void): () => void;
  /** Снимает подписки и отписывает наблюдателей; после вызова не работает. */
  dispose(): void;
}

/** Снимок до первого прогона. */
export const INITIAL_SYNC_TRIGGER_SNAPSHOT: SyncTriggerSnapshot = {
  running: false,
  reason: null,
  runs: 0,
  lastOutcome: null,
  lastSkip: null,
  lastFailureCode: null,
  lastFinishedAt: null,
  lastResult: null,
};

/**
 * Создаёт контроллер триггеров.
 *
 * Один экземпляр на приложение: подписка на `AppState` и на локальные коммиты —
 * это ровно то, что должно происходить один раз, а не на каждый экран.
 */
export function createSyncTriggers(ports: SyncTriggersPorts): SyncTriggers {
  const now = ports.now ?? Date.now;
  const listeners = new Set<() => void>();
  const unsubscribes = new Set<() => void>();

  let disposed = false;
  let started = false;
  let snapshot: SyncTriggerSnapshot = INITIAL_SYNC_TRIGGER_SNAPSHOT;

  function emit(): void {
    for (const listener of Array.from(listeners)) listener();
  }

  function publish(patch: Partial<SyncTriggerSnapshot>): void {
    snapshot = { ...snapshot, ...patch };
    emit();
  }

  /** Один запрос прогона: движок сам схлопывает наложения. */
  async function perform(reason: SyncTriggerReason): Promise<SyncTriggerSnapshot> {
    publish({ running: true, reason });

    try {
      const result = await ports.runSync(reason);

      publish({
        running: false,
        reason,
        runs: snapshot.runs + 1,
        lastOutcome: result.skipped !== null ? 'skipped' : result.outcome,
        lastSkip: result.skipped,
        lastFailureCode: null,
        lastFinishedAt: now(),
        lastResult: result,
      });
    } catch (error) {
      // Отказ не выбрасывается наружу: триггер — фоновая просьба, а не запрос
      // пользователя, которому нужен ответ. Наружу уходит только код (AD-39).
      publish({
        running: false,
        reason,
        runs: snapshot.runs + 1,
        lastOutcome: 'failed',
        lastSkip: null,
        lastFailureCode: failureCodeOf(error),
        lastFinishedAt: now(),
      });
    }

    return snapshot;
  }

  function stop(): void {
    for (const unsubscribe of Array.from(unsubscribes)) unsubscribe();

    unsubscribes.clear();
    started = false;
  }

  return {
    requestSync(reason: SyncTriggerReason = 'gesture'): Promise<SyncTriggerSnapshot> {
      if (disposed) return Promise.resolve(snapshot);

      return perform(reason);
    },

    syncNow(): Promise<SyncTriggerSnapshot> {
      if (disposed) return Promise.resolve(snapshot);

      return perform('gesture');
    },

    start(): void {
      if (disposed || started) return;

      started = true;

      const appState = ports.appState;

      if (appState !== undefined) {
        const subscription = appState.addEventListener('change', (state: string) => {
          // Только возврат на экран: уход в background закрывает сокеты
          // (AD-33), а не запускает прогон.
          if (isAppStateActive(state)) void perform('foreground');
        });

        if (subscription?.remove !== undefined) {
          unsubscribes.add(subscription.remove.bind(subscription));
        }
      }

      unsubscribes.add(subscribeLocalCommit(() => void perform('local-commit')));
    },

    stop,

    getSnapshot(): SyncTriggerSnapshot {
      return snapshot;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    dispose(): void {
      disposed = true;
      stop();
      listeners.clear();
    },
  };
}

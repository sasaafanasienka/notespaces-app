/**
 * Публичный снимок синхронизации для экрана (E6-S6; AD-31, AD-38, AD-41, AD-50).
 *
 * Зачем отдельное ядро, а не логика в хуке. Рендерера в тестовом стеке нет, поэтому
 * правило «конфликт важнее отказа, отказ важнее очереди» и сама резолюция обязаны
 * жить в модуле без React: контроллер хранит снимок, уведомляет подписчиков и
 * перечитывает состояние, а хук остаётся тонкой привязкой `useSyncExternalStore`.
 *
 * Что именно уходит на экран. `EntitySyncState` из движка, а не строка `outbox`:
 * ни `payload_json`, ни `attempts`, ни `state` наружу не отдаются (AD-41, AD-50).
 * Код отказа `REJECTED` приходит из результата прогона push; если прогона в этой
 * жизни процесса не было, `code === null`, и экран говорит «не сохранено» без
 * кода — выдумывать его из `detail` запрещено (AD-38).
 *
 * Чего здесь нет: сети, таймеров и автоматической резолюции. Чтение — локальная
 * база, действие — явный вызов `resolve`, и он заканчивается постановкой новой
 * команды в очередь (отправит её S7, а не этот срез).
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import type { ProblemCodeValue } from '@/shared/api';
import { COPY } from '@/shared/config';
import { openAppDatabase } from '@/shared/lib/storage';
import {
  readEntitySyncStates,
  resolveWithCurrentVersion,
  type EntitySyncConflict,
  type EntitySyncState,
} from '@/shared/lib/sync';

/** Состояние синхронизации заметки, каким его видит экран (AC5–AC7). */
export type NoteSyncState = EntitySyncState;

/** Состояние заметки с сохранённым конфликтом (AC6). */
export type NoteSyncConflictState = EntitySyncConflict;

/** Снимок: состояния по `noteId` и последний отказ чтения. */
export interface NoteSyncSnapshot {
  /** Состояния по `entityId` (он же `noteId`); пустая карта — проблем нет. */
  readonly states: ReadonlyMap<string, NoteSyncState>;
  /** Текст последнего отказа чтения состояния; `null` — отказов не было. */
  readonly error: string | null;
}

/**
 * Пустой снимок: ссылка стабильна, `useSyncExternalStore` не видит новый объект.
 *
 * Пустая карта — это и есть «ни одной проблемы»: заметка без команд показывает
 * ничего (AC7), а не «в очереди».
 */
export const EMPTY_NOTE_SYNC_SNAPSHOT: NoteSyncSnapshot = {
  states: new Map(),
  error: null,
};

/** Зависимости ядра: ровно две подменяемые точки. */
export interface NoteSyncControllerDeps {
  /** Читает снимок из локальной базы; сети не касается. */
  readonly readStates: () => Promise<ReadonlyMap<string, NoteSyncState>>;
  /** Резолюция: новая команда против `currentVersion` (движок `shared/lib/sync`). */
  readonly resolve: (state: NoteSyncConflictState) => Promise<void>;
  /** Подписка на внешние изменения, если снимок меняется вне контроллера. */
  readonly subscribeSource?: (listener: () => void) => () => void;
}

/** Ядро снимка: чтение, резолюция, подписка. */
export interface NoteSyncController {
  getSnapshot(): NoteSyncSnapshot;
  subscribe(listener: () => void): () => void;
  /** Перечитывает снимок (без сети). */
  refresh(): Promise<void>;
  /**
   * Разрешает конфликт заметки; `false` — конфликта нет, он недоступен или уже
   * разрешён. Резолюция перечитывает снимок даже при отказе: причина могла
   * измениться (например, строку успели разрешить другим путём).
   */
  resolve(entityId: string): Promise<boolean>;
  /** Отписывается от источника и забывает подписчиков. */
  dispose(): void;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : COPY.errors.notesSyncRead;
}

/**
 * Создаёт ядро снимка синхронизации.
 *
 * Контроллер не знает ни workspace, ни `noteId`: снимок — карта по всем сущностям
 * пользователя, а совпадение с строкой списка делает экран по `noteId`. Так у
 * списка один читатель и один снимок, а не запрос на каждую строку.
 */
export function createNoteSyncController(
  deps: NoteSyncControllerDeps,
): NoteSyncController {
  const listeners = new Set<() => void>();
  let snapshot: NoteSyncSnapshot = EMPTY_NOTE_SYNC_SNAPSHOT;
  let disposed = false;

  const emit = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const unsubscribeSource =
    deps.subscribeSource?.(() => {
      void controller.refresh();
    }) ?? (() => undefined);

  const controller: NoteSyncController = {
    getSnapshot(): NoteSyncSnapshot {
      return snapshot;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    async refresh(): Promise<void> {
      if (disposed) return;

      try {
        const states = await deps.readStates();

        if (disposed) return;

        snapshot = { states, error: null };
        emit();
      } catch (error) {
        if (disposed) return;

        snapshot = { states: snapshot.states, error: toErrorMessage(error) };
        emit();
      }
    },

    async resolve(entityId: string): Promise<boolean> {
      if (disposed) return false;

      const state = snapshot.states.get(entityId);

      if (state === undefined || state.kind !== 'conflict' || !state.resolution.resolvable) {
        await controller.refresh();

        return false;
      }

      try {
        await deps.resolve(state);
      } catch (error) {
        if (!disposed) {
          snapshot = { states: snapshot.states, error: toErrorMessage(error) };
          emit();
        }

        return false;
      }

      await controller.refresh();

      return true;
    },

    dispose(): void {
      disposed = true;
      unsubscribeSource();
      listeners.clear();
    },
  };

  return controller;
}

/**
 * Сборка ядра с настоящими точками чтения и резолюции.
 *
 * Отдельная функция, потому что проводку «снимок пришёл из базы, резолюция — новая
 * команда в outbox» нужно проверять тестом без рендерера: хук и тест зовут одну и
 * ту же сборку, а не её копию.
 */
export function createAppNoteSyncController(
  problemCodes?: ReadonlyMap<string, ProblemCodeValue>,
): NoteSyncController {
  return createNoteSyncController({
    readStates: async () => {
      const db = await openAppDatabase();

      return readEntitySyncStates(db.driver, problemCodes === undefined ? {} : { problemCodes });
    },
    resolve: async (state) => {
      const db = await openAppDatabase();

      await resolveWithCurrentVersion(db.driver, state.commandId);
    },
  });
}

/** Параметры хука. */
export interface UseNoteSyncStatesOptions {
  /**
   * Коды отказов, известные с последнего прогона push (`commandId → code`).
   *
   * Необязательны: без них экран показывает «не сохранено» без кода, а не
   * выдуманный код (AD-38). Проводку карты делает оркестратор сессии.
   */
  readonly problemCodes?: ReadonlyMap<string, ProblemCodeValue>;
  /**
   * Версия локальной проекции: рост перезапускает чтение снимка.
   *
   * Тот же приём, что у `useNotesList`: массив зависимостей эффекта React Compiler
   * сохраняет как написан.
   */
  readonly revision?: number;
}

/** Результат хука: снимок плюс два действия. */
export interface NoteSyncStatesResult extends NoteSyncSnapshot {
  /** Разрешает конфликт заметки «повторить против текущей версии». */
  resolve: (entityId: string) => void;
  /** Перечитывает снимок вручную. */
  refresh: () => void;
}

/**
 * Подписывает экран на снимок синхронизации (AC5–AC7).
 *
 * Сеть отсюда не инициируется: снимок читается из SQLite, а резолюция только
 * ставит новую команду в очередь — отправит её сессия синхронизации (S7).
 */
export function useNoteSyncStates(
  options: UseNoteSyncStatesOptions = {},
): NoteSyncStatesResult {
  const { problemCodes, revision = 0 } = options;

  const controller = useMemo(
    () => createAppNoteSyncController(problemCodes),
    [problemCodes],
  );

  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  // Чтение при монтировании и на каждый рост версии проекции: после pull в базе
  // мог появиться `NOTE_UPSERT`, а после push — `REJECTED` (AC2, AC5).
  useEffect(() => {
    void controller.refresh();
  }, [controller, revision]);

  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const resolve = useCallback(
    (entityId: string) => {
      void controller.resolve(entityId);
    },
    [controller],
  );

  const refresh = useCallback(() => {
    void controller.refresh();
  }, [controller]);

  return { ...snapshot, resolve, refresh };
}

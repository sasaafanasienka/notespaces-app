/**
 * Привязка снимка расписания к экрану (E7-S5, AC4; AD-24, AD-41, AD-50).
 *
 * Рендерера в стеке нет, поэтому всё, что можно проверить без него, живёт в
 * контроллере без React: чтение снимка, решение состояния (`buildScheduleState`)
 * и резолюция конфликта. Хук — тонкая обвязка `useSyncExternalStore`, как у
 * снимка синхронизации заметки (`entities/note/model/useNoteSyncState.ts`).
 *
 * Чего здесь нет: сети, таймеров, записи в `schedules`/`occurrences` и второго
 * пути к движку. Резолюция только ставит новую команду в очередь — отправит её
 * сессия синхронизации (AD-30), а экран перечитает снимок после ответа.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import type { ProblemCodeValue } from '@/shared/api';
import { COPY } from '@/shared/config';
import { openAppDatabase, type SqlDriver } from '@/shared/lib/storage';
import { resolveWithCurrentVersion } from '@/shared/lib/sync';

import {
  buildScheduleState,
  readNoteSchedule,
  scheduleAvailability,
  type NoteScheduleSnapshot,
  type ScheduleAvailability,
  type ScheduleState,
} from './scheduleState';

/** Что видит экран: снимок, решение, доступность действий, чтение. */
export interface NoteScheduleView {
  readonly snapshot: NoteScheduleSnapshot;
  readonly state: ScheduleState;
  readonly availability: ScheduleAvailability;
  /** Идёт первое чтение: до него «расписания нет» — не факт, а догадка. */
  readonly loading: boolean;
  /** Текст отказа чтения; `null` — чтение прошло. Никогда не содержит контента (AD-39). */
  readonly error: string | null;
}

/** Пустой снимок: строки нет, расписания нет, намерения нет. */
export const EMPTY_NOTE_SCHEDULE_SNAPSHOT: NoteScheduleSnapshot = {
  note: null,
  confirmed: null,
  intent: null,
  syncState: undefined,
};

/** Текст отказа чтения: без значений полей и без payload (AD-39). */
const READ_FAILURE_TEXT = COPY.errors.scheduleRead;

/** Зависимости контроллера: ровно две подменяемые точки. */
export interface NoteScheduleControllerDeps {
  /** Читает снимок из локальной базы; сети не касается. */
  readonly read: () => Promise<NoteScheduleSnapshot>;
  /** Резолюция конфликта: новая команда против `currentVersion` (E7-S3). */
  readonly resolve: (commandId: string) => Promise<void>;
}

/** Контроллер снимка расписания. */
export interface NoteScheduleController {
  getView(): NoteScheduleView;
  subscribe(listener: () => void): () => void;
  /** Перечитывает снимок (без сети). */
  refresh(): Promise<void>;
  /** Разрешает конфликт расписания; `false` — разрешать нечего или уже поздно. */
  resolve(): Promise<boolean>;
  dispose(): void;
}

function viewOf(
  snapshot: NoteScheduleSnapshot,
  error: string | null,
  loading: boolean,
): NoteScheduleView {
  return {
    snapshot,
    state: buildScheduleState(snapshot),
    availability: scheduleAvailability(snapshot.note),
    loading,
    error,
  };
}

/** Начальное представление: пустое, «читается» и без ошибки. */
export const EMPTY_NOTE_SCHEDULE_VIEW: NoteScheduleView = viewOf(
  EMPTY_NOTE_SCHEDULE_SNAPSHOT,
  null,
  true,
);

/**
 * Создаёт контроллер снимка.
 *
 * Контроллер не знает ни `noteId`, ни базы: он получает готовые чтение и
 * резолюцию портами, поэтому тест проверяет состояния без базы, без сети и без
 * рендера.
 */
export function createNoteScheduleController(
  deps: NoteScheduleControllerDeps,
): NoteScheduleController {
  const listeners = new Set<() => void>();
  let view = EMPTY_NOTE_SCHEDULE_VIEW;
  let disposed = false;

  const emit = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const controller: NoteScheduleController = {
    getView(): NoteScheduleView {
      return view;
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
        const snapshot = await deps.read();

        if (disposed) return;

        view = viewOf(snapshot, null, false);
        emit();
      } catch {
        if (disposed) return;

        // Ошибка чтения не стирает последний снимок: показывать «расписания нет»
        // вместо уже прочитанного подтверждённого было бы ложью о проекции.
        view = { ...view, loading: false, error: READ_FAILURE_TEXT };
        emit();
      }
    },

    async resolve(): Promise<boolean> {
      if (disposed) return false;

      const state = view.state;

      if (state.kind !== 'conflict' || !state.resolvable) {
        await controller.refresh();
        return false;
      }

      try {
        await deps.resolve(state.commandId);
      } catch {
        if (!disposed) {
          view = { ...view, error: READ_FAILURE_TEXT };
          emit();
        }

        return false;
      }

      await controller.refresh();

      return true;
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };

  return controller;
}

/**
 * Сборка контроллера с настоящими точками чтения и резолюции.
 *
 * Отдельная функция, потому что проводку «снимок из базы, резолюция — новая
 * команда в outbox» нужно проверять без рендерера: хук и тест зовут одну сборку.
 */
export function createAppNoteScheduleController(input: {
  readonly noteId: string;
  readonly problemCodes?: ReadonlyMap<string, ProblemCodeValue>;
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
}): NoteScheduleController {
  const openDatabase = input.openDatabase ?? openAppDatabase;

  return createNoteScheduleController({
    read: async () => {
      const db = await openDatabase();

      return readNoteSchedule(
        db.driver,
        input.noteId,
        input.problemCodes === undefined ? {} : { problemCodes: input.problemCodes },
      );
    },
    resolve: async (commandId) => {
      const db = await openDatabase();

      await resolveWithCurrentVersion(db.driver, commandId);
    },
  });
}

/** Параметры хука. */
export interface UseNoteScheduleOptions {
  /** Заметка из маршрута `note/[noteId]/schedule`. */
  readonly noteId: string;
  /** Коды `REJECTED` из последнего прогона push; без них — «не сохранено» без кода. */
  readonly problemCodes?: ReadonlyMap<string, ProblemCodeValue>;
  /**
   * Версия локальной проекции: рост перезапускает чтение.
   *
   * Тот же приём, что у `useNotesList`: массив зависимостей эффекта React Compiler
   * сохраняет как написан.
   */
  readonly revision?: number;
}

/** Результат хука: представление плюс два действия. */
export interface NoteScheduleResult extends NoteScheduleView {
  /** Перечитывает снимок вручную (после постановки команды). */
  refresh: () => void;
  /** Резолюция конфликта «повторить против текущей версии». */
  resolve: () => void;
}

/**
 * Подписывает экран на снимок расписания (AC4).
 *
 * Сеть отсюда не инициируется: снимок читается из SQLite, а сохранение идёт
 * через срез действия `features/edit-schedule`.
 */
export function useNoteSchedule(options: UseNoteScheduleOptions): NoteScheduleResult {
  const { noteId, problemCodes, revision = 0 } = options;

  const controller = useMemo(
    () =>
      createAppNoteScheduleController(
        problemCodes === undefined ? { noteId } : { noteId, problemCodes },
      ),
    [noteId, problemCodes],
  );

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  useEffect(() => {
    void controller.refresh();
  }, [controller, revision]);

  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const refresh = useCallback(() => {
    void controller.refresh();
  }, [controller]);

  const resolve = useCallback(() => {
    void controller.resolve();
  }, [controller]);

  return { ...view, refresh, resolve };
}

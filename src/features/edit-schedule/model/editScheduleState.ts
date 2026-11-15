/**
 * Чистое ядро действия «назначить/изменить/убрать расписание» (E7-S5, AC3; AD-21,
 * AD-24, AD-29, AD-38, AD-50).
 *
 * Рендерера в закреплённом стеке нет, поэтому решения действия — «идёт ли оно»,
 * «что показать после», «какой текст у отказа» — живут в функциях без React.
 * Здесь нет ни базы, ни сети: постановка команды приходит портом, а срез
 * `features/edit-schedule` — единственное место, где пользователь инициирует
 * сохранение расписания (страница не импортирует движок).
 *
 * Почему второе нажатие не начинает второе действие. Сохранение ставит команду в
 * очередь; два одновременных нажатия дали бы либо две строки, либо замену по
 * неверной версии. Пока действие в полёте, второе не начинается, а саму замену
 * неотправленного намерения выполняет движок E7-S3 в одной транзакции (AC3).
 *
 * Почему здесь только `id` команды. Ни `payload_json`, ни состояние строки
 * наружу не уходят: экран читает намерение из снимка `entities/schedule`
 * (AD-41, AD-50).
 */

import type { ScheduleValue } from '@/shared/api';
import { openAppDatabase, type SqlDriver } from '@/shared/lib/storage';
import { deleteSchedule, putSchedule, SCHEDULE_ERROR_CODES, ScheduleError } from '@/shared/lib/sync';

/** `testID` действий: контракт разметки, второй словарь не заводится (AC5). */
export const EDIT_SCHEDULE_TEST_IDS = {
  create: 'schedule-create',
  edit: 'schedule-edit',
  save: 'schedule-save',
  remove: 'schedule-delete',
} as const;

/** Состояние действия с расписанием. */
export type EditScheduleStatus = 'idle' | 'saving' | 'removing' | 'saved' | 'removed' | 'error';

/** Что видит экран во время и после действия. */
export interface EditScheduleState {
  readonly status: EditScheduleStatus;
  /** `commandId` поставленной команды; `null` — команды нет. */
  readonly commandId: string | null;
  /** Текст отказа; `null` — отказа нет. Никогда не содержит значений полей (AD-39). */
  readonly error: string | null;
}

/** Начальное состояние: ничего не происходит. */
export const EMPTY_EDIT_SCHEDULE_STATE: EditScheduleState = {
  status: 'idle',
  commandId: null,
  error: null,
};

/** События действия. */
export type EditScheduleEvent =
  | { readonly type: 'save' }
  | { readonly type: 'remove' }
  | { readonly type: 'saved'; readonly commandId: string | null }
  | { readonly type: 'removed'; readonly commandId: string | null }
  | { readonly type: 'failed'; readonly message: string }
  | { readonly type: 'reset' };

/** Идёт ли действие прямо сейчас. */
export function isEditScheduleBusy(state: EditScheduleState): boolean {
  return state.status === 'saving' || state.status === 'removing';
}

/**
 * Редьюсер действия (AC3).
 *
 * `save`/`remove` в полёте не начинают второе действие; `saved`/`removed`
 * остаются до следующего `reset`, чтобы экран показал результат, даже если
 * снимок ещё не перечитался.
 */
export function reduceEditSchedule(
  state: EditScheduleState,
  event: EditScheduleEvent,
): EditScheduleState {
  switch (event.type) {
    case 'save':
      if (isEditScheduleBusy(state)) return state;

      return { status: 'saving', commandId: null, error: null };
    case 'remove':
      if (isEditScheduleBusy(state)) return state;

      return { status: 'removing', commandId: null, error: null };
    case 'saved':
      return { status: 'saved', commandId: event.commandId, error: null };
    case 'removed':
      return { status: 'removed', commandId: event.commandId, error: null };
    case 'failed':
      return { status: 'error', commandId: null, error: event.message };
    case 'reset':
      return EMPTY_EDIT_SCHEDULE_STATE;
  }
}

/** Зависимости действия: двери к движку и уведомление экрана. */
export interface EditScheduleControllerDeps {
  /** Ставит `PUT_SCHEDULE`; возвращает `commandId` или `null`. */
  readonly save: (schedule: ScheduleValue) => Promise<string | null>;
  /** Ставит `DELETE_SCHEDULE` (или снимает неотправленное создание). */
  readonly remove: () => Promise<string | null>;
  /** Экран перечитывает снимок после постановки команды. */
  readonly onChanged?: () => void;
}

/** Контроллер действия. */
export interface EditScheduleController {
  getState(): EditScheduleState;
  subscribe(listener: () => void): () => void;
  /** Сохраняет расписание; `false` — действие уже шло или закончилось отказом. */
  save(schedule: ScheduleValue): Promise<boolean>;
  /** Убирает расписание; `false` — действие уже шло или закончилось отказом. */
  remove(): Promise<boolean>;
  dispose(): void;
}

/**
 * Создаёт контроллер действия.
 *
 * Контроллер не знает `noteId` и не открывает базу: он получает готовые
 * `save`/`remove`, поэтому тест проверяет состояния без базы и без сети.
 */
export function createEditScheduleController(
  deps: EditScheduleControllerDeps,
): EditScheduleController {
  const listeners = new Set<() => void>();
  let state: EditScheduleState = EMPTY_EDIT_SCHEDULE_STATE;
  let disposed = false;

  const emit = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const dispatch = (event: EditScheduleEvent): void => {
    const next = reduceEditSchedule(state, event);

    if (next === state) return;

    state = next;
    emit();
  };

  const run = async (next: EditScheduleEvent, action: () => Promise<string | null>) => {
    if (disposed || isEditScheduleBusy(state)) return false;

    dispatch(next);

    try {
      const commandId = await action();

      if (disposed) return false;

      dispatch(
        next.type === 'save'
          ? { type: 'saved', commandId }
          : { type: 'removed', commandId },
      );
      deps.onChanged?.();

      return true;
    } catch (error) {
      if (disposed) return false;

      dispatch({ type: 'failed', message: describeEditScheduleFailure(error) });

      return false;
    }
  };

  return {
    getState: () => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    save(schedule: ScheduleValue): Promise<boolean> {
      return run({ type: 'save' }, () => deps.save(schedule));
    },

    remove(): Promise<boolean> {
      return run({ type: 'remove' }, () => deps.remove());
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/**
 * Текст отказа действия (AD-38, AD-39).
 *
 * Код берётся из `ScheduleError`, а значения полей — нет: модель расписания
 * (`entities/schedule`) уже объяснила пользователю каждое поле до сохранения,
 * поэтому здесь достаточно назвать причину. Неизвестное — честное «не удалось».
 */
export function describeEditScheduleFailure(error: unknown): string {
  if (error instanceof ScheduleError) {
    switch (error.code) {
      case SCHEDULE_ERROR_CODES.noteNotReady:
        return 'Заметка ещё не сохранена на сервере — расписание назначить нельзя.';
      case SCHEDULE_ERROR_CODES.invalidValue:
        return 'Расписание не по форме — проверьте дату, зону и повторение.';
    }
  }

  return 'Не удалось сохранить расписание';
}

/** Сборка находящегося в базе действия: одна дверь к движку на два жеста. */
export interface AppEditScheduleControllerInput {
  /** Заметка, которой назначается расписание. */
  readonly noteId: string;
  /** Экран перечитывает снимок после постановки команды. */
  readonly onChanged?: () => void;
  /** Точка открытия базы; в приложении — `openAppDatabase`. */
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
}

/**
 * Контроллер с настоящими точками записи (AC3).
 *
 * Отдельная функция, потому что проводку «кнопка → одна команда в outbox →
 * перечитывание снимка» нужно проверять без рендерера: кнопка и тест зовут одну
 * и ту же сборку, а не её копию.
 */
export function createAppEditScheduleController(
  input: AppEditScheduleControllerInput,
): EditScheduleController {
  const openDatabase = input.openDatabase ?? openAppDatabase;

  return createEditScheduleController({
    save: async (schedule) => {
      const db = await openDatabase();
      const result = await putSchedule(db.driver, { noteId: input.noteId, schedule });

      return result.command.commandId;
    },
    remove: async () => {
      const db = await openDatabase();
      const command = await deleteSchedule(db.driver, { noteId: input.noteId });

      return command === null ? null : command.commandId;
    },
    onChanged: input.onChanged,
  });
}

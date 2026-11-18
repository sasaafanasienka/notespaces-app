/**
 * Чистое ядро создания заметки (E6-S8, AC1; AD-24, AD-28, AD-50).
 *
 * Рендерера в закреплённом стеке нет, поэтому решение «можно ли создать ещё одну
 * заметку и что показать после» живёт в функции без React. Здесь нет ни базы, ни
 * сети: действие приходит портом, а срез `features/create-note` — единственное
 * место, где пользователь инициирует создание (страница не ходит в движок).
 *
 * Почему повторное нажатие игнорируется, а не «создаёт вторую». `CREATE_NOTE`
 * сразу пишет документ и команду, и два нажатия подряд дали бы два черновика на
 * одно намерение. Пока действие в полёте, второе не начинается (AC1); вдобавок
 * сам движок идемпотентен по `noteId`.
 */

import { COPY } from '@/shared/config';
import { openAppDatabase, type SqlDriver } from '@/shared/lib/storage';
import { createNote, type CreateNoteResult } from '@/shared/lib/sync';

/** `testID` действия создания: контракт проверки на устройстве (AC6). */
export const CREATE_NOTE_TEST_IDS = {
  button: 'note-create',
  error: 'note-create-error',
} as const;

/** Состояние действия создания. */
export type CreateNoteStatus = 'idle' | 'creating' | 'created' | 'error';

/** Что видит экран во время и после создания. */
export interface CreateNoteState {
  readonly status: CreateNoteStatus;
  /** Идентификатор созданного черновика; `null` — ещё не создан. */
  readonly noteId: string | null;
  /** Текст отказа; `null` — отказа нет. Никогда не содержит контента (AD-39). */
  readonly error: string | null;
}

/** Начальное состояние: ничего не происходит. */
export const EMPTY_CREATE_NOTE_STATE: CreateNoteState = {
  status: 'idle',
  noteId: null,
  error: null,
};

/** События действия. */
export type CreateNoteEvent =
  | { readonly type: 'pressed' }
  | { readonly type: 'created'; readonly noteId: string }
  | { readonly type: 'failed'; readonly message: string }
  | { readonly type: 'reset' };

/**
 * Редьюсер: в `creating` попадает только первое нажатие (AC1).
 *
 * `created` остаётся до следующего явного `reset`: пользователь видит, что
 * черновик создан, даже если список ещё не перечитался.
 */
export function reduceCreateNote(
  state: CreateNoteState,
  event: CreateNoteEvent,
): CreateNoteState {
  switch (event.type) {
    case 'pressed':
      // Второе нажатие во время создания не начинает второе действие.
      if (state.status === 'creating') return state;

      return { status: 'creating', noteId: null, error: null };
    case 'created':
      return { status: 'created', noteId: event.noteId, error: null };
    case 'failed':
      return { status: 'error', noteId: null, error: event.message };
    case 'reset':
      return EMPTY_CREATE_NOTE_STATE;
  }
}

/** Зависимости действия: создание и уведомление экрана. */
export interface CreateNoteControllerDeps {
  /** Создаёт черновик; в приложении — `createNote` поверх открытой базы. */
  readonly create: () => Promise<CreateNoteResult>;
  /** Экран перечитывает список после создания. */
  readonly onCreated?: (noteId: string) => void;
}

/** Контроллер действия: состояние, подписка и один запуск. */
export interface CreateNoteController {
  getState(): CreateNoteState;
  subscribe(listener: () => void): () => void;
  /** Создаёт черновик; повторный вызов во время создания ничего не делает. */
  run(): Promise<string | null>;
  dispose(): void;
}

/**
 * Создаёт контроллер действия.
 *
 * Контроллер не знает workspace и не открывает базу: он получает готовую
 * операцию портом, поэтому тест проверяет состояния без базы и без сети.
 */
export function createCreateNoteController(deps: CreateNoteControllerDeps): CreateNoteController {
  const listeners = new Set<() => void>();
  let state: CreateNoteState = EMPTY_CREATE_NOTE_STATE;
  let disposed = false;

  const emit = (): void => {
    for (const listener of listeners) listener();
  };

  const dispatch = (event: CreateNoteEvent): void => {
    const next = reduceCreateNote(state, event);

    if (next === state) return;

    state = next;
    emit();
  };

  return {
    getState: () => state,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    async run(): Promise<string | null> {
      if (disposed || state.status === 'creating') return null;

      dispatch({ type: 'pressed' });

      try {
        const result = await deps.create();

        if (disposed) return null;

        dispatch({ type: 'created', noteId: result.noteId });
        deps.onCreated?.(result.noteId);

        return result.noteId;
      } catch (error) {
        if (disposed) return null;

        dispatch({ type: 'failed', message: describeCreateNoteFailure(error) });

        return null;
      }
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/**
 * Текст отказа создания.
 *
 * Берётся `message` ошибки, но только если он непустой: у произвольного значения
 * без `message` текст был бы пустым, а пустая ошибка — дыра в вёрстке. Своего
 * словаря кодов здесь нет: код отказа показывает строка синхронизации (S6).
 */
export function describeCreateNoteFailure(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message;
  }

  return COPY.notes.createFailed;
}

/**
 * Сборка действия с настоящей точкой записи (AC1).
 *
 * Отдельная функция, потому что проводку «кнопка → одна транзакция в базе →
 * перечитывание списка» нужно проверять без рендерера: тест и кнопка зовут одну
 * и ту же сборку, а не её копию.
 */
export function createAppCreateNoteController(input: {
  readonly workspaceId: string;
  readonly onCreated?: (noteId: string) => void;
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
}): CreateNoteController {
  const openDatabase = input.openDatabase ?? openAppDatabase;

  return createCreateNoteController({
    create: async () => {
      const db = await openDatabase();

      return createNote(db.driver, { workspaceId: input.workspaceId });
    },
    onCreated: input.onCreated,
  });
}

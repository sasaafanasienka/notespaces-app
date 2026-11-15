/**
 * Привязка календаря occurrence к экрану (E7-S6, AC3–AC6; AD-24, AD-40, AD-41,
 * AD-50, AD-51).
 *
 * Рендерера в стеке нет, поэтому контроллер живёт без React: чтение SQLite,
 * решение «что видно» (`buildOccurrenceListState`), «сегодня» в зоне серии и
 * одно окно по жесту. Хук — тонкая обвязка `useSyncExternalStore`, как у снимка
 * расписания (`entities/schedule/model/useNoteSchedule.ts`).
 *
 * Порядок, который держит этот модуль и проверяет тест «окно не блокирует
 * экран»:
 * 1. при открытии читается только SQLite — диапазон берётся из **сохранённых**
 *    строк, сети нет вовсе (AC3);
 * 2. сеть бывает только по жесту (`refresh`/`setRange`): сначала публикуются
 *    строки из БД, затем запрашивается окно, поэтому список виден и без ответа;
 * 3. после успешной записи строки **перечитываются** из SQLite: ответ окна в UI
 *    не отдаётся и не кешируется (AD-51).
 *
 * Чего здесь нет: второго `push`/`pull` (порядок AD-30 не меняется), записи
 * occurrence мимо движка и вычисления дат (AD-14).
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import {
  createApiClient,
  createFetchTransport,
  type HttpTransport,
} from '@/shared/api';
import { openAppDatabase, type OccurrenceRecord, type SqlDriver } from '@/shared/lib/storage';

import {
  buildOccurrenceListState,
  type OccurrenceListState,
} from './occurrenceListState';
import {
  isRangeReady,
  readOccurrenceRange,
  readStoredRange,
  type OccurrenceRange,
} from './occurrenceRange';
import {
  createAppOccurrenceWindow,
  IDLE_OCCURRENCE_WINDOW,
  type OccurrenceWindowClient,
  type OccurrenceWindowController,
  type OccurrenceWindowOutcome,
  type OccurrenceWindowState,
} from './occurrenceWindow';
import { seriesToday } from './seriesToday';

/**
 * Доступ к сессии, нужный сетевой двери окна.
 *
 * Структурная копия `SessionAuth`, а не импорт `entities/session`: срезы одного
 * слоя не импортируют друг друга (AD-50), а страница передаёт объект аргументом —
 * ровно так же, как `entities/note` получает его в `useNoteContent`.
 */
export interface OccurrenceSessionAuth {
  getAccessToken(): string | null;
  refreshAccess(): Promise<void>;
  getEpoch(): number;
}

/** Что видит экран: модель календаря, первое чтение, отказ чтения и окно. */
export interface NoteOccurrencesView {
  readonly calendar: OccurrenceListState;
  /** Идёт первое чтение SQLite: до него «дат нет» — догадка, а не факт. */
  readonly loading: boolean;
  /** Текст отказа **чтения**; `null` — чтение прошло. Сети здесь нет (AC3). */
  readonly error: string | null;
  readonly window: OccurrenceWindowState;
}

/** Текст отказа чтения: без значений полей и без контента (AD-39). */
const READ_FAILURE_TEXT = 'Не удалось прочитать даты';

/** Зависимости контроллера: ровно те точки, которые подменяет тест. */
export interface NoteOccurrencesControllerDeps {
  /** Есть ли подтверждённое расписание: иначе `calendar-no-schedule`. */
  readonly hasSchedule: () => boolean;
  /** IANA-таймзона серии; `null` — подсветки нет (AC5). */
  readonly timezone: string | null;
  /** Чтение строк заметки за диапазон из SQLite. */
  readonly read: (range: OccurrenceRange) => Promise<readonly OccurrenceRecord[]>;
  /** Границы сохранённых строк — диапазон по умолчанию без вычисления дат. */
  readonly readDefaultRange: () => Promise<OccurrenceRange | null>;
  /** Одно обновление окна: состояние окна и итог. */
  readonly load: (range: OccurrenceRange) => Promise<{
    readonly state: OccurrenceWindowState;
    readonly outcome: OccurrenceWindowOutcome;
  }>;
  /** Мгновение для «сегодня»; по умолчанию — системные часы. */
  readonly now?: () => number;
}

/** Контроллер календаря. */
export interface NoteOccurrencesController {
  getView(): NoteOccurrencesView;
  subscribe(listener: () => void): () => void;
  /** Первое чтение: диапазон из проекции, без сети (AC3). */
  open(): Promise<void>;
  /** Жест «обновить»: читает БД, затем окно текущего диапазона. */
  refresh(): Promise<void>;
  /** Смена диапазона: новое чтение и новое окно. */
  setRange(range: OccurrenceRange): Promise<void>;
  dispose(): void;
}

/** Пустой диапазон: «ещё не выбран». */
const NO_RANGE: OccurrenceRange = { from: '', to: '' };

function windowOf(loading: boolean, state: OccurrenceWindowState): OccurrenceWindowState {
  // Во время запроса показывается `loading`, а не прошлая фаза: экран обязан
  // отличать «обновляем» от «обновлено» (AC2).
  return loading ? { phase: 'loading', failure: null } : state;
}

/** Создаёт контроллер календаря (без React, без сети по умолчанию). */
export function createNoteOccurrencesController(
  deps: NoteOccurrencesControllerDeps,
): NoteOccurrencesController {
  const listeners = new Set<() => void>();
  let rows: readonly OccurrenceRecord[] = [];
  let range: OccurrenceRange = NO_RANGE;
  let windowState: OccurrenceWindowState = IDLE_OCCURRENCE_WINDOW;
  let windowLoading = false;
  let loading = true;
  let error: string | null = null;
  let disposed = false;

  const todayOptions: { readonly now?: () => number } =
    deps.now === undefined ? {} : { now: deps.now };

  function build(): NoteOccurrencesView {
    const calendar = buildOccurrenceListState({
      hasSchedule: deps.hasSchedule(),
      range,
      rows,
      today: seriesToday(deps.timezone ?? '', todayOptions),
      windowStatus: windowOf(windowLoading, windowState).phase,
      windowFailure: windowOf(windowLoading, windowState).failure,
    });

    return {
      calendar,
      loading,
      error,
      window: windowOf(windowLoading, windowState),
    };
  }

  let view = build();

  const emit = (): void => {
    view = build();

    for (const listener of listeners) {
      listener();
    }
  };

  async function readRows(next: OccurrenceRange): Promise<void> {
    if (!isRangeReady(next)) {
      rows = [];
      return;
    }

    rows = await deps.read(next);
  }

  async function reload(next: OccurrenceRange): Promise<void> {
    if (disposed) return;

    range = next;
    error = null;
    windowLoading = false;

    try {
      await readRows(next);
    } catch {
      if (disposed) return;

      // Отказ чтения не стирает последний прочитанный список: показать «дат нет»
      // вместо уже прочитанного было бы ложью о проекции.
      error = READ_FAILURE_TEXT;
      loading = false;
      emit();

      return;
    }

    if (disposed) return;

    // Строки из БД опубликованы **до** сети: окно не блокирует экран (AC3).
    emit();

    if (!isRangeReady(next)) return;

    windowLoading = true;
    emit();

    try {
      const loaded = await deps.load(next);

      if (disposed) return;

      windowState = loaded.state;

      if (loaded.outcome.kind === 'applied') {
        // Экран читает SQLite после записи: ответ окна в UI не отдаётся (AD-51).
        await readRows(next);
      }
    } catch {
      if (disposed) return;

      windowState = { phase: 'error', failure: 'unknown' };
    }

    windowLoading = false;
    error = null;
    emit();
  }

  return {
    getView(): NoteOccurrencesView {
      return view;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    async open(): Promise<void> {
      if (disposed) return;

      loading = true;
      emit();

      try {
        const stored = await deps.readDefaultRange();

        if (disposed) return;

        if (stored !== null) {
          range = stored;
          rows = await deps.read(stored);
        } else {
          rows = [];
        }

        error = null;
      } catch {
        if (disposed) return;

        error = READ_FAILURE_TEXT;
      }

      loading = false;
      emit();
    },

    refresh(): Promise<void> {
      return reload(range);
    },

    setRange(next: OccurrenceRange): Promise<void> {
      return reload(next);
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Начальное представление: ничего не прочитано, окно не обновлялось. */
export const EMPTY_NOTE_OCCURRENCES_VIEW: NoteOccurrencesView = {
  calendar: buildOccurrenceListState({
    hasSchedule: false,
    range: NO_RANGE,
    rows: [],
    today: null,
    windowStatus: 'idle',
    windowFailure: null,
  }),
  loading: true,
  error: null,
  window: IDLE_OCCURRENCE_WINDOW,
};

/** Зависимости сборки с настоящими точками чтения и окна. */
export interface AppNoteOccurrencesInput {
  readonly noteId: string;
  readonly auth: OccurrenceSessionAuth;
  readonly timezone: string | null;
  readonly hasSchedule: boolean;
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
  /** Готовый клиент: экран с одной заметкой создаёт один клиент. */
  readonly client?: OccurrenceWindowClient;
  readonly transport?: HttpTransport;
  readonly apiOrigin?: string;
  readonly now?: () => number;
}

/**
 * Собирает контроллер с настоящими портами: SQLite, клиент `shared/api` и окно
 * движка.
 *
 * Отдельная функция, потому что проводку нужно проверять без рендерера: хук и
 * тест зовут одну сборку.
 */
export function createAppNoteOccurrencesController(
  input: AppNoteOccurrencesInput,
): NoteOccurrencesController {
  const openDatabase = input.openDatabase ?? openAppDatabase;
  let windowController: OccurrenceWindowController | null = null;

  /** Окно создаётся один раз на контроллер: своё состояние у него своё. */
  async function windowFor(): Promise<OccurrenceWindowController> {
    if (windowController !== null) {
      return windowController;
    }

    const db = await openDatabase();
    const client =
      input.client ??
      createApiClient({
        transport: input.transport ?? createFetchTransport(),
        apiOrigin: input.apiOrigin,
        getAccessToken: () => input.auth.getAccessToken(),
        onUnauthorized: () => input.auth.refreshAccess(),
        // Поколение читается в момент ответа, а не при создании клиента (AD-36).
        getEpoch: () => input.auth.getEpoch(),
      });

    windowController = createAppOccurrenceWindow({
      driver: db.driver,
      client,
      getEpoch: () => input.auth.getEpoch(),
    });

    return windowController;
  }

  return createNoteOccurrencesController({
    hasSchedule: () => input.hasSchedule,
    timezone: input.timezone,
    read: async (range) => {
      const db = await openDatabase();

      return readOccurrenceRange(db.driver, input.noteId, range);
    },
    readDefaultRange: async () => {
      const db = await openDatabase();

      return readStoredRange(db.driver, input.noteId);
    },
    load: async (range) => {
      const window = await windowFor();
      const outcome = await window.load(input.noteId, range);

      return { state: window.getState(), outcome };
    },
    ...(input.now === undefined ? {} : { now: input.now }),
  });
}

/** Параметры хука. */
export interface UseNoteOccurrencesOptions extends AppNoteOccurrencesInput {
  /**
   * Версия локальной проекции: рост перечитывает строки.
   *
   * Тот же приём, что у `useNoteSchedule`: массив зависимостей эффекта React
   * Compiler сохраняет как написан.
   */
  readonly revision?: number;
}

/** Результат хука: представление плюс два действия. */
export interface NoteOccurrencesResult extends NoteOccurrencesView {
  /** Явное «обновить»: БД, затем окно текущего диапазона. */
  refresh: () => void;
  /** Смена диапазона: новое чтение и новый запрос. */
  setRange: (range: OccurrenceRange) => void;
}

/**
 * Подписывает экран на календарь occurrence (AC3–AC6).
 *
 * При монтировании сети нет: читается SQLite, диапазон — из сохранённых строк.
 * Запрос окна инициируется только жестом.
 */
export function useNoteOccurrences(
  options: UseNoteOccurrencesOptions,
): NoteOccurrencesResult {
  const { noteId, auth, timezone, hasSchedule, revision = 0 } = options;

  const controller = useMemo(
    () =>
      createAppNoteOccurrencesController({
        noteId,
        auth,
        timezone,
        hasSchedule,
        ...(options.openDatabase === undefined
          ? {}
          : { openDatabase: options.openDatabase }),
        ...(options.client === undefined ? {} : { client: options.client }),
        ...(options.transport === undefined ? {} : { transport: options.transport }),
        ...(options.apiOrigin === undefined ? {} : { apiOrigin: options.apiOrigin }),
        ...(options.now === undefined ? {} : { now: options.now }),
      }),
    [noteId, auth, timezone, hasSchedule, options.openDatabase, options.client, options.transport, options.apiOrigin, options.now],
  );

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  useEffect(() => {
    void controller.open();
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

  const setRange = useCallback(
    (range: OccurrenceRange) => {
      void controller.setRange(range);
    },
    [controller],
  );

  return { ...view, refresh, setRange };
}

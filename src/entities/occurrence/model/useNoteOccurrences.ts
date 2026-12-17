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
import { COPY } from '@/shared/config';
import { openAppDatabase, type OccurrenceRecord, type SqlDriver } from '@/shared/lib/storage';
import {
  readEntitySyncStates,
  readOccurrenceIntent,
  type EntitySyncState,
  type OccurrenceIntent,
} from '@/shared/lib/sync';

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
const READ_FAILURE_TEXT = COPY.errors.occurrenceRead;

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
  /**
   * Снимок синхронизации по сущностям (E7-S7, AC1, AC2; E6-S6).
   *
   * Необязателен: без него строка ничего не утверждает о конфликте. Читается
   * один раз на перечитывание строк, а не на каждую строку: у драйвера одно
   * соединение (AD-25).
   */
  readonly readSyncStates?: () => Promise<ReadonlyMap<string, EntitySyncState>>;
  /**
   * Последнее намерение по occurrence (E7-S7, AC1).
   *
   * Читается по идентификаторам уже прочитанных строк: occurrence, которого нет
   * в проекции, команд не имеет по определению (AD-24).
   */
  readonly readIntents?: (
    occurrenceIds: readonly string[],
  ) => Promise<ReadonlyMap<string, OccurrenceIntent>>;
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
  /**
   * Перечитывание проекции без сети и без «первого чтения» (E7-S7, AC1).
   *
   * После постановки команды `occurrences` не меняется (AD-24), но намерение и
   * состояние строки обязаны обновиться. `loading` при этом не поднимается:
   * иначе список исчезал бы на каждый жест, и строку нельзя было бы даже
   * увидеть, не говоря о повторном нажатии.
   */
  reload(): Promise<void>;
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
  /**
   * Состояние строк (E7-S7, AC1, AC2).
   *
   * Пустые карты — не «проблем нет», а «не читали»: строки при этом не
   * утверждают ничего лишнего, и прежнее поведение календаря сохраняется.
   */
  let syncStates: ReadonlyMap<string, EntitySyncState> = new Map();
  let intents: ReadonlyMap<string, OccurrenceIntent> = new Map();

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
      syncStates,
      intents,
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
      syncStates = new Map();
      intents = new Map();

      return;
    }

    rows = await deps.read(next);
  }

  /**
   * Читает состояние строк: намерения по id и снимок синхронизации (AC1, AC2).
   *
   * Отказ этих чтений не стирает уже прочитанное: строки видны, а состояние
   * остаётся прежним — показывать «проблем нет» вместо «не прочитали» было бы
   * ложью о синхронизации.
   */
  async function readRowStates(): Promise<void> {
    if (deps.readSyncStates === undefined && deps.readIntents === undefined) {
      return;
    }

    const ids = rows.map((row) => row.id);

    try {
      if (deps.readIntents !== undefined) {
        intents = ids.length === 0 ? new Map() : await deps.readIntents(ids);
      }

      if (deps.readSyncStates !== undefined) {
        syncStates = await deps.readSyncStates();
      }
    } catch {
      // Состояние — дополнительный слой: его отказ не делает строки пустыми.
    }
  }

  async function reloadRange(next: OccurrenceRange): Promise<void> {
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

    await readRowStates();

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

        if (disposed) return;

        // Подтверждённый `status` мог смениться — состояние строк перечитывается
        // вместе с ними, иначе «пропуск не подтверждён» пережил бы подтверждение.
        await readRowStates();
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

      if (!disposed) {
        // Первое чтение тоже показывает состояние строк: «не подтверждено» и
        // «конфликт» обязаны быть видны без жеста «Обновить» (AC1, AC2).
        await readRowStates();
      }

      loading = false;
      emit();
    },

    refresh(): Promise<void> {
      return reloadRange(range);
    },

    setRange(next: OccurrenceRange): Promise<void> {
      return reloadRange(next);
    },

    async reload(): Promise<void> {
      if (disposed) return;

      error = null;

      try {
        await readRows(range);
      } catch {
        if (disposed) return;

        // Отказ чтения не стирает прочитанное: «дат нет» вместо списка было бы
        // ложью о проекции.
        error = READ_FAILURE_TEXT;
        emit();

        return;
      }

      if (disposed) return;

      await readRowStates();

      if (disposed) return;

      emit();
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
  /** Note-scoped `/v2` база; для тестового транспорта и подмены среды. */
  readonly apiV2Origin?: string;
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
        apiV2Origin: input.apiV2Origin,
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
    // Состояние строк (E7-S7, AC1, AC2): снимок синхронизации — один на всё
    // устройство, намерения — по идентификаторам прочитанных строк. Оба чтения
    // локальные, сети не касаются (AD-24, AD-41).
    readSyncStates: async () => {
      const db = await openDatabase();

      return readEntitySyncStates(db.driver);
    },
    readIntents: async (occurrenceIds) => {
      const db = await openDatabase();
      const intents = new Map<string, OccurrenceIntent>();

      // Последовательные чтения: у драйвера одно соединение (AD-25).
      for (const occurrenceId of occurrenceIds) {
        const intent = await readOccurrenceIntent(db.driver, occurrenceId);

        if (intent !== null) {
          intents.set(occurrenceId, intent);
        }
      }

      return intents;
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

/** Результат хука: представление плюс три действия. */
export interface NoteOccurrencesResult extends NoteOccurrencesView {
  /** Явное «обновить»: БД, затем окно текущего диапазона (сеть по жесту). */
  refresh: () => void;
  /** Смена диапазона: новое чтение и новый запрос. */
  setRange: (range: OccurrenceRange) => void;
  /**
   * Перечитывание проекции без сети (E7-S7).
   *
   * Нужно после постановки команды: `occurrences` не меняется до
   * `OCCURRENCE_UPSERT` (AD-24), а намерение и состояние строки обязаны стать
   * видимыми сразу.
   */
  reload: () => void;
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

  const reload = useCallback(() => {
    void controller.reload();
  }, [controller]);

  return { ...view, refresh, setRange, reload };
}

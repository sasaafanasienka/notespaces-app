/**
 * Лента календаря: дни подряд и заметки в каждом дне (CAP-2; AD-14, AD-24, AD-40,
 * AD-41, AD-51).
 *
 * Что здесь есть:
 * - **модель ленты** — чистая функция, которая из прочитанных строк проекции и
 *   стартовой даты собирает дни окна: дата, номер дня недели, строки заметок.
 *   День без строк остаётся в ленте: «пусто» — состояние дня, а не отсутствие дня;
 * - **контроллер** без React: одно локальное чтение за окно, состояние
 *   `loading`/`ready`/`error` и границы окна как строки `YYYY-MM-DD`;
 * - **хук** — тонкая обвязка `useSyncExternalStore`, как у
 *   `useWorkspaceDirectory` и `useNoteOccurrences`.
 *
 * Чего здесь нет и почему:
 * - **сети.** Ни запроса, ни окна `GET /notes/{id}/occurrences`: лента читает
 *   локальную проекцию (AD-24). Догрузка дат по заметкам с расписанием — отдельная
 *   стори, и до неё календарь честно показывает то, что уже лежит на устройстве;
 * - **второй записи.** `occurrences` пишут только подтверждение сервера и окно
 *   (E7-S1/E7-S6); календарь к ним не добавляет ни строки;
 * - **вычисления дат повторения.** Окно — N подряд идущих календарных дней
 *   (`calendarWindowDays`), а какие даты у серии, знает сервер (AD-14);
 * - **кэша ответа.** Прочитанные строки — это и есть проекция; после записи
 *   экран перечитывает SQLite, а не запоминает ответ (AD-51);
 * - **кеша дат между монтированиями.** Контроллер живёт столько же, сколько
 *   экран: закрыл календарь — забыл ленту, следующий вход читает заново.
 *
 * Дубли внутри дня схлопываются по `note_id`: две серии одной заметки на одну
 * дату — это одна заметка в этом дне, а не две одинаковые строки. Порядок строк —
 * `noteId` ASC, чтобы повторное чтение не переставляло ленту.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import { COPY } from '@/shared/config';
import {
  listCalendarRange,
  openAppDatabase,
  type CalendarNoteEntry,
  type SqlDriver,
} from '@/shared/lib/storage';

import {
  addDays,
  CALENDAR_WINDOW_DAYS,
  calendarWindowDays,
  deviceToday,
  weekdayIndex,
} from './calendarWindow';

/** Строка внутри дня: заметка, у которой на эту дату есть occurrence. */
export interface CalendarFeedNote {
  /** Идентификатор заметки: адрес открытия собирается по нему. */
  readonly noteId: string;
  /** Заголовок как прочитан; `null`/пустой подменяет модель страницы. */
  readonly title: string | null;
  /** `NOTE`/`CHECKLIST` как пришло; неизвестное значение не подменяется (AD-38). */
  readonly noteType: string;
  /** `ACTIVE`/`SKIPPED` как пришло (AD-38); фильтра по статусу в этой стори нет. */
  readonly status: string;
}

/** День ленты: подряд идущая календарная дата и её строки. */
export interface CalendarFeedDay {
  /** `YYYY-MM-DD`: календарный день устройства, не инстант (AD-40). */
  readonly date: string;
  /** Номер дня недели, `0` — воскресенье; индекс в `COPY.calendar.weekdays`. */
  readonly weekdayIndex: number;
  /** Строки дня в порядке `noteId`; пустой массив — день без заметок. */
  readonly notes: readonly CalendarFeedNote[];
}

/** Лента целиком: ровно те дни, которые видно. */
export interface CalendarFeed {
  readonly days: readonly CalendarFeedDay[];
}

/** Вход модели ленты. */
export interface CalendarFeedInput {
  /** Первый день окна — «сегодня» устройства. */
  readonly from: string;
  /** Сколько дней подряд показать; по умолчанию стартовое окно CAP-2. */
  readonly count?: number;
  /** Прочитанные строки проекции: порядок не важен, модель его задаёт сама. */
  readonly entries: readonly CalendarNoteEntry[];
}

/** Сравнение строк по возрастанию: порядок `noteId` без локали и без `Date`. */
function compareNoteIds(left: string, right: string): number {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
}

/** Строки окна, сгруппированные по дате и без дублей «дата + заметка». */
function groupEntries(
  entries: readonly CalendarNoteEntry[],
  window: readonly string[],
): ReadonlyMap<string, readonly CalendarFeedNote[]> {
  const inWindow = new Set(window);
  const seen = new Set<string>();
  const grouped = new Map<string, CalendarFeedNote[]>();

  for (const entry of entries) {
    // Дата вне окна в ленту не попадает: окно — это ответ на вопрос «что видно»,
    // а не «что вообще прочитали». Строки вне окна не ошибка: проекция могла
    // догрузиться между чтениями.
    if (!inWindow.has(entry.localDate)) {
      continue;
    }

    const key = `${entry.localDate}\u0000${entry.noteId}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);

    const bucket = grouped.get(entry.localDate);

    const note: CalendarFeedNote = {
      noteId: entry.noteId,
      title: entry.title,
      noteType: entry.noteType,
      status: entry.status,
    };

    if (bucket === undefined) {
      grouped.set(entry.localDate, [note]);
    } else {
      bucket.push(note);
    }
  }

  for (const bucket of grouped.values()) {
    bucket.sort((left, right) => compareNoteIds(left.noteId, right.noteId));
  }

  return grouped;
}

/**
 * Собирает ленту: дни окна по возрастанию и строки каждого дня.
 *
 * Пустой массив дней — стартовая дата не календарная (модель не угадывает «сегодня»
 * и не подставляет вчера). Число дней по умолчанию — стартовое окно CAP-2.
 */
export function buildCalendarFeed(input: CalendarFeedInput): CalendarFeed {
  const count = input.count ?? CALENDAR_WINDOW_DAYS;
  const window = calendarWindowOf(input.from, count);

  if (window.length === 0) {
    return { days: [] };
  }

  const grouped = groupEntries(input.entries, window);

  return {
    days: window.map((date) => ({
      date,
      // Дата пришла из окна, поэтому её номер дня недели существует: `null`
      // здесь мог бы появиться только при рассогласовании двух функций одного
      // модуля, и подставлять «воскресенье» вместо него было бы выдумкой.
      weekdayIndex: weekdayIndex(date) ?? 0,
      notes: grouped.get(date) ?? [],
    })),
  };
}

/**
 * Окно подряд идущих дней.
 *
 * Вызов ровно один — импортированный из `calendarWindow`: вторая формула окна
 * разошлась бы с первой на границе месяца, и лента показывала бы 31-е дважды.
 */
function calendarWindowOf(from: string, count: number): readonly string[] {
  return calendarWindowDays(from, count);
}

/** Фаза ленты: первое чтение, прочитано, отказ. */
export const CALENDAR_FEED_PHASES = {
  loading: 'loading',
  ready: 'ready',
  error: 'error',
} as const;

/** Фаза ленты. */
export type CalendarFeedPhase = (typeof CALENDAR_FEED_PHASES)[keyof typeof CALENDAR_FEED_PHASES];

/** Что видит экран: дни, «сегодня», фаза и текст отказа. */
export interface CalendarFeedView {
  readonly days: readonly CalendarFeedDay[];
  /** «Сегодня» устройства — первый день окна; `null` — дату взять неоткуда. */
  readonly today: string | null;
  readonly phase: CalendarFeedPhase;
  /** Текст отказа; `null` — отказа нет. Без содержимого и без кода (AD-39). */
  readonly errorText: string | null;
}

/** Отказы ленты — строки словаря, а не текст от драйвера. */
const READ_FAILURE_TEXT = COPY.calendar.readFailed;
const NO_DATE_TEXT = COPY.calendar.dateUnavailable;

/** Зависимости контроллера: ровно две подменяемые точки. */
export interface CalendarFeedControllerDeps {
  /** «Сегодня» устройства; `null` — дату взять неоткуда (AD-40). */
  readonly today: () => string | null;
  /** Чтение строк проекции за диапазон включительно; сети не касается. */
  readonly read: (from: string, to: string) => Promise<readonly CalendarNoteEntry[]>;
}

/** Контроллер ленты; React не нужен. */
export interface CalendarFeedController {
  getView(): CalendarFeedView;
  subscribe(listener: () => void): () => void;
  /** Первое чтение: окно от «сегодня» устройства, только SQLite. */
  open(): Promise<void>;
  /** Перечитывание проекции без «первого чтения»: дни не исчезают с экрана. */
  reload(): Promise<void>;
  dispose(): void;
}

/** Начальное состояние: ничего не прочитано, дни ещё не известны. */
export const EMPTY_CALENDAR_FEED_VIEW: CalendarFeedView = {
  days: [],
  today: null,
  phase: CALENDAR_FEED_PHASES.loading,
  errorText: null,
};

/**
 * Создаёт контроллер ленты.
 *
 * Порядок старшинства состояний: «даты нет» важнее отказа чтения (без даты читать
 * нечего), отказ чтения не стирает уже прочитанные дни — показывать «пусто» вместо
 * прочитанного было бы ложью о проекции.
 */
export function createCalendarFeedController(
  deps: CalendarFeedControllerDeps,
): CalendarFeedController {
  const listeners = new Set<() => void>();
  let days: readonly CalendarFeedDay[] = [];
  let today: string | null = null;
  let phase: CalendarFeedPhase = CALENDAR_FEED_PHASES.loading;
  let errorText: string | null = null;
  let disposed = false;

  /**
   * Снимок для `useSyncExternalStore`.
   *
   * Хранится, а не собирается на каждый `getView`: хук сравнивает снимки по
   * ссылке, и новый объект на каждый вызов означал бы «состояние всегда новое» —
   * React ушёл бы в бесконечный перерисовочный цикл. Снимок пересобирается ровно
   * там, где меняется состояние, — в `emit`.
   */
  let view: CalendarFeedView = EMPTY_CALENDAR_FEED_VIEW;

  const emit = (): void => {
    view = { days, today, phase, errorText };

    for (const listener of listeners) {
      listener();
    }
  };

  async function readWindow(start: string): Promise<void> {
    const last = addDays(start, CALENDAR_WINDOW_DAYS - 1);

    if (last === null) {
      days = [];
      phase = CALENDAR_FEED_PHASES.error;
      errorText = NO_DATE_TEXT;

      return;
    }

    try {
      const entries = await deps.read(start, last);

      if (disposed) return;

      days = buildCalendarFeed({ from: start, entries }).days;
      phase = CALENDAR_FEED_PHASES.ready;
      errorText = null;
    } catch {
      if (disposed) return;

      // Прочитанные дни остаются: отказ чтения — это «не перечитали», а не
      // «заметок нет».
      phase = CALENDAR_FEED_PHASES.error;
      errorText = READ_FAILURE_TEXT;
    }
  }

  return {
    getView(): CalendarFeedView {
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

      phase = CALENDAR_FEED_PHASES.loading;
      errorText = null;
      emit();

      const start = deps.today();
      today = start;

      if (start === null) {
        days = [];
        phase = CALENDAR_FEED_PHASES.error;
        errorText = NO_DATE_TEXT;
        emit();

        return;
      }

      await readWindow(start);

      if (disposed) return;

      emit();
    },

    async reload(): Promise<void> {
      if (disposed) return;

      const start = deps.today();
      today = start;

      if (start === null) {
        days = [];
        phase = CALENDAR_FEED_PHASES.error;
        errorText = NO_DATE_TEXT;
        emit();

        return;
      }

      await readWindow(start);

      if (disposed) return;

      emit();
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Сборка контроллера с настоящими точками чтения. */
export function createAppCalendarFeedController(
  input: {
    readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
    readonly now?: () => number;
  } = {},
): CalendarFeedController {
  const openDatabase = input.openDatabase ?? openAppDatabase;
  const todayOptions = input.now === undefined ? {} : { now: input.now };

  return createCalendarFeedController({
    today: () => deviceToday(todayOptions),
    read: async (from, to) => {
      const db = await openDatabase();

      return listCalendarRange(db.driver, from, to);
    },
  });
}

/** Параметры хука. */
export interface UseCalendarFeedOptions {
  /**
   * Версия локальной проекции: рост перечитывает ленту.
   *
   * Тот же приём, что у `useWorkspaceDirectory`: массив зависимостей эффекта React
   * Compiler сохраняет как написан.
   */
  readonly revision?: number;
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
  readonly now?: () => number;
}

/** Результат хука: представление плюс перечитывание. */
export interface CalendarFeedResult extends CalendarFeedView {
  readonly reload: () => void;
}

/**
 * Подписывает экран на ленту календаря (CAP-2).
 *
 * Сети здесь нет ни на монтировании, ни по жесту: экран читает SQLite. Перечитать
 * ленту можно после записи проекции — поэтому `revision` в зависимостях эффекта.
 */
export function useCalendarFeed(options: UseCalendarFeedOptions = {}): CalendarFeedResult {
  const { revision = 0 } = options;

  const controller = useMemo(
    () => createAppCalendarFeedController({
      ...(options.openDatabase === undefined ? {} : { openDatabase: options.openDatabase }),
      ...(options.now === undefined ? {} : { now: options.now }),
    }),
    [options.openDatabase, options.now],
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

  const reload = useCallback(() => {
    void controller.reload();
  }, [controller]);

  return { ...view, reload };
}

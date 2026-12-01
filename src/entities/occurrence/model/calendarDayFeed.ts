/**
 * Лента календаря: дни подряд и заметки в каждом дне (CAP-2, CAP-3, CAP-5; AD-14,
 * AD-24, AD-30, AD-36, AD-40, AD-41, AD-50, AD-51, AD-54).
 *
 * Что здесь есть:
 * - **модель ленты** — чистая функция, которая из прочитанных строк проекции и
 *   стартовой даты собирает дни окна: дата, номер дня недели, строки заметок.
 *   День без строк остаётся в ленте: «пусто» — состояние дня, а не отсутствие дня;
 * - **контроллер** без React: локальное чтение за окно, состояние
 *   `loading`/`ready`/`error`, **границы окна** `from`/`to` как строки
 *   `YYYY-MM-DD` с ростом на неделю в обе стороны и **догрузка дат окна** — сеть
 *   живёт в `calendarAutoload`, а не здесь;
 * - **хук** — тонкая обвязка `useSyncExternalStore`, как у
 *   `useWorkspaceDirectory` и `useNoteOccurrences`.
 *
 * Порядок, который держит контроллер (CAP-5): сначала публикуются локально
 * прочитанные строки, и только потом начинается догрузка. Поэтому открытие
 * календаря никогда не ждёт сеть, а отказ догрузки не стирает уже показанные
 * дни. После записи проекции окно **перечитывается из SQLite**: ответ сервера в
 * UI не отдаётся и не кешируется (AD-51).
 *
 * Рост окна (CAP-3) — то же самое для большего окна: границы сдвигает
 * `growCalendarWindow`, лента читается и публикуется за новый диапазон, а
 * догружается **только добавленный участок** — тем же `CalendarAutoload.run`,
 * что и стартовое окно. Показанные дни при этом не исчезают и не
 * переупорядочиваются: дни всегда строятся из окна по возрастанию даты.
 *
 * Чего здесь нет и почему:
 * - **сети в этом модуле.** Ни запроса, ни окна `GET /notes/{id}/occurrences`:
 *   догрузка — отдельный модуль сущности, а лента читает проекцию (AD-24);
 * - **второго пути загрузки.** Рост окна не заводит ни своего запроса, ни своего
 *   числа параллельности: он передаёт догрузке другие границы;
 * - **второй записи.** `occurrences` пишут только подтверждение сервера и окно
 *   (E7-S1/E7-S6); календарь к ним не добавляет ни строки;
 * - **вычисления дат повторения.** Окно — N подряд идущих календарных дней
 *   (`calendarWindowDays`), а какие даты у серии, знает сервер (AD-14);
 * - **кеша ответа.** Прочитанные строки — это и есть проекция; после записи
 *   экран перечитывает SQLite, а не запоминает ответ (AD-51);
 * - **кеша дат между монтированиями.** Контроллер живёт столько же, сколько
 *   экран: закрыл календарь — забыл ленту (и её окно), следующий вход читает
 *   заново.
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
  createAppCalendarAutoload,
  type CalendarAutoload,
  type CalendarAutoloadSummary,
} from './calendarAutoload';
import {
  addDays,
  CALENDAR_WINDOW_DAYS,
  calendarSpanDays,
  calendarWindowDays,
  deviceToday,
  growCalendarWindow,
  weekdayIndex,
  type CalendarWindow,
  type CalendarWindowEdge,
} from './calendarWindow';
import type { OccurrenceSessionAuth } from './useNoteOccurrences';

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

/** Фаза догрузки дат окна: не начиналась, идёт, закончилась, отказала. */
export const CALENDAR_AUTOLOAD_PHASES = {
  idle: 'idle',
  loading: 'loading',
  ready: 'ready',
  error: 'error',
} as const;

/** Фаза догрузки. */
export type CalendarAutoloadPhase =
  (typeof CALENDAR_AUTOLOAD_PHASES)[keyof typeof CALENDAR_AUTOLOAD_PHASES];

/**
 * Состояние догрузки для экрана: фаза и её текст.
 *
 * Текст — строка словаря, а не причина отказа: экран не собирает формулировок из
 * кода ошибки (AD-39). `null` — сказать нечего: догрузка ещё не начиналась или
 * прошла без отказа.
 */
export interface CalendarAutoloadView {
  readonly phase: CalendarAutoloadPhase;
  readonly text: string | null;
}

/** Начальное состояние догрузки: за окно ещё не спрашивали. */
export const IDLE_CALENDAR_AUTOLOAD_VIEW: CalendarAutoloadView = {
  phase: CALENDAR_AUTOLOAD_PHASES.idle,
  text: null,
};

/** Что видит экран: дни, окно, «сегодня», фаза, текст отказа и состояние догрузки. */
export interface CalendarFeedView {
  readonly days: readonly CalendarFeedDay[];
  /** «Сегодня» устройства — первый день стартового окна; `null` — взять неоткуда. */
  readonly today: string | null;
  /**
   * Границы видимого окна: `from`/`to` включительно (CAP-2, CAP-3).
   *
   * `null` — окна ещё нет (дата устройства неизвестна или первое чтение не
   * начиналось): растить нечего, ссылок роста экран не показывает.
   */
  readonly window: CalendarWindow | null;
  readonly phase: CalendarFeedPhase;
  /** Текст отказа чтения; `null` — отказа нет. Без содержимого и кода (AD-39). */
  readonly errorText: string | null;
  /** Догрузка дат окна: идёт она, закончилась или отказала (CAP-5). */
  readonly autoload: CalendarAutoloadView;
}

/** Отказы ленты — строки словаря, а не текст от драйвера. */
const READ_FAILURE_TEXT = COPY.calendar.readFailed;
const NO_DATE_TEXT = COPY.calendar.dateUnavailable;
const AUTOLOAD_LOADING_TEXT = COPY.calendar.autoloadLoading;
const AUTOLOAD_OFFLINE_TEXT = COPY.calendar.autoloadOffline;
const AUTOLOAD_FAILURE_TEXT = COPY.calendar.autoloadFailed;

/** Зависимости контроллера: ровно три подменяемые точки. */
export interface CalendarFeedControllerDeps {
  /** «Сегодня» устройства; `null` — дату взять неоткуда (AD-40). */
  readonly today: () => string | null;
  /** Чтение строк проекции за диапазон включительно; сети не касается. */
  readonly read: (from: string, to: string) => Promise<readonly CalendarNoteEntry[]>;
  /**
   * Догрузка дат видимого окна (CAP-5).
   *
   * Необязательна: без неё лента читает только проекцию — так её проверяет тест
   * локального чтения. В приложении она всегда есть: сборка ниже требует доступ
   * к сессии.
   */
  readonly autoload?: CalendarAutoload;
}

/** Контроллер ленты; React не нужен. */
export interface CalendarFeedController {
  getView(): CalendarFeedView;
  subscribe(listener: () => void): () => void;
  /** Первое чтение: окно от «сегодня» устройства, только SQLite. */
  open(): Promise<void>;
  /** Перечитывание проекции без «первого чтения»: дни не исчезают с экрана. */
  reload(): Promise<void>;
  /**
   * Рост окна на неделю в выбранную сторону (CAP-3).
   *
   * Границы сдвигает модель окна, чтение идёт за новый диапазон, догрузка — за
   * добавленный участок. Окна нет — рост ничего не делает.
   */
  grow(edge: CalendarWindowEdge): Promise<void>;
  dispose(): void;
}

/** Начальное состояние: ничего не прочитано, окна и дней ещё нет. */
export const EMPTY_CALENDAR_FEED_VIEW: CalendarFeedView = {
  days: [],
  today: null,
  window: null,
  phase: CALENDAR_FEED_PHASES.loading,
  errorText: null,
  autoload: IDLE_CALENDAR_AUTOLOAD_VIEW,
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
  /**
   * Границы видимого окна — единственное состояние «сколько дней видно».
   *
   * `null` — окна ещё нет: дата устройства неизвестна или первое чтение не
   * начиналось. Расти нечего, поэтому ссылки роста экран не показывает.
   */
  let window: CalendarWindow | null = null;
  let phase: CalendarFeedPhase = CALENDAR_FEED_PHASES.loading;
  let errorText: string | null = null;
  let autoload: CalendarAutoloadView = IDLE_CALENDAR_AUTOLOAD_VIEW;
  /**
   * Номер текущего прохода экрана.
   *
   * `open` и `reload` могут пересечься (возврат с заметки, повтор чтения): новый
   * проход отменяет запись состояния прежним, иначе ответ, приехавший последним,
   * мог бы объявить «нет сети» уже после успешного обновления — или наоборот.
   * Дни защищены тем, что перечитывается одно и то же окно; счётчик решает только
   * «чей итог виден».
   */
  let pass = 0;
  let disposed = false;

  /** Начинает проход: возвращает его номер для проверок после `await`. */
  function beginPass(): number {
    pass += 1;

    return pass;
  }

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
    view = { days, today, window, phase, errorText, autoload };

    for (const listener of listeners) {
      listener();
    }
  };

  /**
   * Стартовое окно от сегодняшнего дня устройства: сегодня и шесть следующих.
   *
   * `null` — дата не календарная: `addDays` уже проверил её форму и календарь, и
   * подставлять «примерно эту» неделю нельзя.
   */
  function startWindow(start: string): CalendarWindow | null {
    const last = addDays(start, CALENDAR_WINDOW_DAYS - 1);

    return last === null ? null : { from: start, to: last };
  }

  /**
   * Читает проекцию за окно и публикует дни.
   *
   * Длина окна считается `calendarSpanDays`, а дни строит тот же
   * `buildCalendarFeed`: второй формулы окна не появляется, поэтому `from`/`to` и
   * лента не могут разойтись.
   */
  async function readWindow(target: CalendarWindow): Promise<void> {
    const span = calendarSpanDays(target.from, target.to);

    if (span === null) {
      days = [];
      phase = CALENDAR_FEED_PHASES.error;
      errorText = NO_DATE_TEXT;

      return;
    }

    try {
      const entries = await deps.read(target.from, target.to);

      if (disposed) return;

      days = buildCalendarFeed({ from: target.from, count: span, entries }).days;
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

  /** Текст состояния догрузки по её итогу: одно место, а не ветка в разметке. */
  function autoloadStateOf(summary: CalendarAutoloadSummary | null): CalendarAutoloadView {
    if (summary === null) {
      return { phase: CALENDAR_AUTOLOAD_PHASES.error, text: AUTOLOAD_FAILURE_TEXT };
    }

    if (summary.failed > 0) {
      return {
        phase: CALENDAR_AUTOLOAD_PHASES.error,
        text: summary.failure === 'offline' ? AUTOLOAD_OFFLINE_TEXT : AUTOLOAD_FAILURE_TEXT,
      };
    }

    if (summary.applied > 0) {
      return { phase: CALENDAR_AUTOLOAD_PHASES.ready, text: null };
    }

    // Ничего не записано и никто не отказал: либо спрашивать было нечего, либо
    // сессия сменилась и ответы отброшены. Утверждать «обновили» или «нет сети»
    // здесь было бы выдумкой, поэтому состояние молчит.
    if (summary.discarded > 0) {
      return IDLE_CALENDAR_AUTOLOAD_VIEW;
    }

    return { phase: CALENDAR_AUTOLOAD_PHASES.ready, text: null };
  }

  /**
   * Догружает даты участка окна и перечитывает проекцию.
   *
   * Вызывается **после** публикации локальных строк: открытие календаря не ждёт
   * сеть, а уже показанные дни не исчезают ни на время запроса, ни после отказа
   * (CAP-5). Перечитывание — только при фактической записи, и всегда по текущему
   * окну: ответ окна в UI не отдаётся (AD-51).
   *
   * При росте (CAP-3) участок — ровно добавленные дни, но перечитывается весь
   * выросший диапазон: догрузка одна и та же, границы у неё другие.
   */
  async function autoloadWindow(segment: CalendarWindow, current: number): Promise<void> {
    const runner = deps.autoload;

    if (runner === undefined) {
      return;
    }

    autoload = { phase: CALENDAR_AUTOLOAD_PHASES.loading, text: AUTOLOAD_LOADING_TEXT };
    emit();

    let summary: CalendarAutoloadSummary | null;

    try {
      summary = await runner.run(segment.from, segment.to);
    } catch {
      summary = null;
    }

    if (disposed || current !== pass) return;

    if (summary !== null && summary.applied > 0) {
      const reread = window ?? segment;

      await readWindow(reread);

      if (disposed || current !== pass) return;
    }

    autoload = autoloadStateOf(summary);
    emit();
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

      const current = beginPass();

      phase = CALENDAR_FEED_PHASES.loading;
      errorText = null;
      autoload = IDLE_CALENDAR_AUTOLOAD_VIEW;
      emit();

      const start = deps.today();
      today = start;

      const initial = start === null ? null : startWindow(start);
      window = initial;

      if (initial === null) {
        days = [];
        phase = CALENDAR_FEED_PHASES.error;
        errorText = NO_DATE_TEXT;
        emit();

        return;
      }

      await readWindow(initial);

      if (disposed || current !== pass) return;

      // Локальные строки — на экран; только потом сеть (CAP-5).
      emit();

      await autoloadWindow(initial, current);
    },

    async reload(): Promise<void> {
      if (disposed) return;

      const current = beginPass();

      const start = deps.today();
      today = start;

      // Окно сохраняется: возврат с заметки и «Повторить» перечитывают то, что
      // видно, а не откатывают выращенные недели к семи дням (CAP-3). Новое окно
      // строится только тогда, когда его ещё нет.
      const target = window ?? (start === null ? null : startWindow(start));
      window = target;

      if (target === null) {
        days = [];
        phase = CALENDAR_FEED_PHASES.error;
        errorText = NO_DATE_TEXT;
        autoload = IDLE_CALENDAR_AUTOLOAD_VIEW;
        emit();

        return;
      }

      await readWindow(target);

      if (disposed || current !== pass) return;

      emit();

      await autoloadWindow(target, current);
    },

    async grow(edge: CalendarWindowEdge): Promise<void> {
      if (disposed || window === null) {
        return;
      }

      const growth = growCalendarWindow(window, edge);

      if (growth === null) {
        // Границы окна не календарные или перевёрнуты: растить нечего, и молча
        // выдумывать неделю нельзя. Окно и дни остаются как были.
        return;
      }

      const current = beginPass();

      window = growth.window;

      // Сначала перечитывание и публикация нового диапазона, затем догрузка
      // добавленного участка (CAP-3): порядок тот же, что при открытии.
      await readWindow(growth.window);

      if (disposed || current !== pass) return;

      emit();

      await autoloadWindow(growth.segment, current);
    },

    dispose(): void {
      disposed = true;
      pass += 1;
      deps.autoload?.dispose();
      listeners.clear();
    },
  };
}

/** Сборка контроллера с настоящими точками чтения и догрузки (CAP-5). */
export interface AppCalendarFeedInput {
  /** Доступ к сессии: без него догрузка дат не начинается (AD-36). */
  readonly auth: OccurrenceSessionAuth;
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
  readonly now?: () => number;
}

/**
 * Собирает контроллер ленты с настоящими портами: SQLite для чтения и окно
 * заметки через `shared/api` для догрузки.
 *
 * Сеть живёт в `createAppCalendarAutoload`, а не здесь: у ленты и у догрузки
 * разные обязанности — «что видно» и «чего не хватает в проекции».
 */
export function createAppCalendarFeedController(
  input: AppCalendarFeedInput,
): CalendarFeedController {
  const openDatabase = input.openDatabase ?? openAppDatabase;
  const todayOptions = input.now === undefined ? {} : { now: input.now };

  return createCalendarFeedController({
    today: () => deviceToday(todayOptions),
    read: async (from, to) => {
      const db = await openDatabase();

      return listCalendarRange(db.driver, from, to);
    },
    autoload: createAppCalendarAutoload({
      auth: input.auth,
      ...(input.openDatabase === undefined ? {} : { openDatabase: input.openDatabase }),
    }),
  });
}

/** Параметры хука. */
export interface UseCalendarFeedOptions {
  /**
   * Доступ к сессии: догрузка дат окна спрашивает сервер от её имени (AD-36).
   *
   * Обязателен: календарь открывается только в защищённой группе маршрутов, и
   * молчаливое «догрузки нет» при забытом доступе было бы тихой поломкой CAP-5.
   */
  readonly auth: OccurrenceSessionAuth;
  /**
   * Версия локальной проекции: её рост перечитывает ленту.
   *
   * («Рост» здесь — рост версии, а не рост окна: окно растят ссылки «раньше» и
   * «позже», и это другой механизм.)
   *
   * Тот же приём, что у `useWorkspaceDirectory`: массив зависимостей эффекта React
   * Compiler сохраняет как написан.
   */
  readonly revision?: number;
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
  readonly now?: () => number;
}

/** Результат хука: представление, перечитывание и рост окна (CAP-3). */
export interface CalendarFeedResult extends CalendarFeedView {
  readonly reload: () => void;
  /** Добавить семь предыдущих дней сверху. */
  readonly growEarlier: () => void;
  /** Добавить семь следующих дней снизу. */
  readonly growLater: () => void;
}

/**
 * Подписывает экран на ленту календаря (CAP-2, CAP-5).
 *
 * При открытии сначала читается SQLite, затем догружаются даты окна и лента
 * перечитывается после записи. `revision` перечитывает ленту и заново догружает
 * окно: это тот же проход, а не второй механизм.
 */
export function useCalendarFeed(options: UseCalendarFeedOptions): CalendarFeedResult {
  const { revision = 0 } = options;

  const controller = useMemo(
    () =>
      createAppCalendarFeedController({
        auth: options.auth,
        ...(options.openDatabase === undefined ? {} : { openDatabase: options.openDatabase }),
        ...(options.now === undefined ? {} : { now: options.now }),
      }),
    [options.auth, options.openDatabase, options.now],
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

  // Рост — тот же проход, что и перечитывание: своего механизма у ссылок роста
  // нет, они лишь называют сторону (CAP-3).
  const growEarlier = useCallback(() => {
    void controller.grow('earlier');
  }, [controller]);

  const growLater = useCallback(() => {
    void controller.grow('later');
  }, [controller]);

  return { ...view, reload, growEarlier, growLater };
}

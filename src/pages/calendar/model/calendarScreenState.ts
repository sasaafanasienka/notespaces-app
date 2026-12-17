/**
 * Состояние экрана календаря (CAP-1, CAP-3, CAP-5; AD-24, AD-40, AD-50).
 *
 * Рендерера в закреплённом стеке нет, поэтому экран проверяется этой чистой
 * функцией и словарями `testID`/текстов. В JSX не остаётся ни одного решения:
 * подпись дня, пометка «сегодня», признак выходного, текст пустого окна, текст
 * отказа, состояние (`loading`/`ready`/`error`) и доступность роста окна приходят
 * отсюда.
 *
 * Что здесь решается:
 * - **фильтр дней** — лента отдаёт все дни окна, включая пустые (CAP-2 отменена),
 *   а экран оставляет только дни с заметками; полоска дня без единой строки не
 *   рисуется;
 * - **подпись дня** — «день недели, число и месяц» (`Thu, 12 Dec`), собранная
 *   словарём COPY по индексу дня недели из модели ленты и разобранной гражданской
 *   дате: формат даты в разметке разошёлся бы с тем, что проверяет тест.
 *   Невалидная дата остаётся как есть — подставлять «примерно эту» нельзя;
 * - **выходной** — признак для страницы: выходные получают акцентный фон и
 *   `on-accent`-текст, будни — `surface`;
 * - **заголовок строки** — `notes.title` как есть, а пустой/пробельный подменяется
 *   `COPY.calendar.untitledNote`: заголовок — производная контентного слоя
 *   (AD-26), и дыры вместо подписи быть не должно;
 * - **строка состояния догрузки** (CAP-5) — текст приходит из модели ленты, а тон
 *   (`muted`/`danger`) решается здесь, а не в разметке;
 * - **пустое окно** — только при `ready`, известных границах окна и «сегодня», когда
 *   после фильтра не осталось ни одного дня: текст считает число недель назад и
 *   вперёд по `calendarSpanDays`, а не по догадке о длине окна;
 * - **рост окна** (CAP-3) — доступность ссылок «раньше/позже» решается по наличию
 *   границ окна: без окна растить нечего, и пустое окно ссылки не убирает.
 *
 * Чего здесь нет: сети, запросов и арифметики дат — рост и догрузка живут в
 * сущности, а границы окна сдвигает модель окна. Экран показывает ровно то, что
 * прочитано из проекции, плюс состояние того, удалось ли её пополнить.
 */

import { COPY } from '@/shared/config';

import {
  calendarSpanDays,
  parseCivilDate,
  type CalendarFeedNote,
  type CalendarFeedView,
} from '@/entities/occurrence';

/**
 * `testID`-контракт разметки (CAP-1, CAP-3).
 *
 * Один словарь на страницу, тест и статический страж: второй список
 * идентификаторов разошёлся бы с разметкой молча.
 */
export const CALENDAR_SCREEN_TEST_IDS = {
  /** Экран целиком. */
  screen: 'calendar-screen',
  /** Контейнер полос дней. */
  list: 'calendar-days',
  /** Полоса дня с заметками. */
  day: 'calendar-day',
  /** Подпись дня: день недели, число и месяц. */
  dayDate: 'calendar-day-date',
  /** Пометка «сегодня» у первого дня окна. */
  dayToday: 'calendar-day-today',
  /** Пустое окно: заметок нет ни в одном дне. */
  emptyState: 'calendar-no-notes',
  /** Строка заметки в дне: тап открывает заметку. */
  noteRow: 'calendar-note-row',
  /** Заголовок строки (в том числе подставленный). */
  noteTitle: 'calendar-note-title',
  /** Отказ чтения: день не выдаётся за пустой. */
  error: 'calendar-error',
  /** Повтор чтения после отказа: локальное чтение тоже может не удаться. */
  errorRetry: 'calendar-error-retry',
  /** Состояние автодогрузки дат окна: идёт она, закончилась или отказала. */
  autoload: 'calendar-autoload',
  /** Рост окна на предыдущую неделю: добавляет дни сверху (CAP-3). */
  growEarlier: 'calendar-load-earlier',
  /** Рост окна на следующую неделю: добавляет дни снизу (CAP-3). */
  growLater: 'calendar-load-later',
} as const;

/**
 * Обязательный минимум `testID` этой стори.
 *
 * Массив, а не «сколько вспомнили»: страж проверяет именно его, поэтому
 * потерянный идентификатор — падение теста, а не молчаливая правка разметки.
 */
export const CALENDAR_SCREEN_REQUIRED_TEST_IDS = [
  'calendar-screen',
  'calendar-days',
  'calendar-day',
  'calendar-day-date',
  'calendar-day-today',
  'calendar-note-row',
  'calendar-note-title',
  'calendar-error',
  'calendar-autoload',
  'calendar-load-earlier',
  'calendar-load-later',
  'calendar-no-notes',
] as const;

/**
 * Тексты экрана.
 *
 * Живут здесь, а не в JSX: их проверяет тест состояния, и они не должны меняться
 * от того, как разметка разложена. Ни содержимого заметок, ни адресов в текстах
 * нет (AD-39). Текст автодогрузки приходит из модели ленты, потому что причина
 * отказа известна только ей; текст пустого окна — из `emptyText`.
 */
export const CALENDAR_SCREEN_TEXTS = {
  title: COPY.calendar.title,
  tab: COPY.calendar.tab,
  untitledNote: COPY.calendar.untitledNote,
  today: COPY.calendar.today,
  openNoteA11y: COPY.calendar.openNoteA11y,
  loadEarlier: COPY.calendar.loadEarlier,
  loadLater: COPY.calendar.loadLater,
  retry: COPY.common.retry,
} as const;

/** Что именно показывает экран. */
export type CalendarScreenKind = 'loading' | 'ready' | 'error';

/** Строка заметки в дне, в терминах разметки. */
export interface CalendarScreenNote {
  /** Идентификатор заметки: по нему страница собирает `NOTE_ROUTE`. */
  readonly noteId: string;
  /** Заголовок: прочитанный или подставленный — пустым не бывает. */
  readonly title: string;
  /** `testID` строки. */
  readonly testID: string;
  /** Подпись для скринридера: «открыть заметку» + заголовок. */
  readonly accessibilityLabel: string;
}

/** День в ленте, в терминах разметки: только дни с заметками. */
export interface CalendarScreenDay {
  /** `YYYY-MM-DD` как есть: календарный день устройства (AD-40). */
  readonly date: string;
  /** Подпись «день недели, число и месяц»; невалидная дата — как есть. */
  readonly label: string;
  /** Выходной (`weekdayIndex` 0 или 6): полоса получает акцент. */
  readonly isWeekend: boolean;
  /** Первый день окна — сегодняшний. */
  readonly isToday: boolean;
  /** Строки дня; пустого массива здесь не бывает — такие дни отфильтрованы. */
  readonly notes: readonly CalendarScreenNote[];
  readonly testID: string;
  readonly dateTestID: string;
}

/** Всё, что решает экран. */
export interface CalendarScreenView {
  readonly kind: CalendarScreenKind;
  readonly title: string;
  /** Дни с заметками в порядке возрастания даты: порядок задан моделью ленты. */
  readonly days: readonly CalendarScreenDay[];
  /** Текст пустого окна; `null` — пустого состояния нет. */
  readonly emptyText: string | null;
  /** Текст отказа чтения; `null` — отказа нет. */
  readonly errorText: string | null;
  /** Текст состояния автодогрузки; `null` — сказать нечего. */
  readonly autoloadText: string | null;
  /**
   * Тон строки состояния: отказ выделяется, а «обновляю» — нет.
   *
   * Решение живёт здесь, а не в разметке: иначе `danger` появлялся бы по
   * наличию текста, и отказ читался бы как обычная подпись.
   */
  readonly autoloadTone: CalendarAutoloadTone;
  /** Есть ли что растить сверху: без границ окна ссылки роста нет (CAP-3). */
  readonly canGrowEarlier: boolean;
  /** Есть ли что растить снизу: без границ окна ссылки роста нет (CAP-3). */
  readonly canGrowLater: boolean;
}

/** Тон строки состояния автодогрузки. */
export type CalendarAutoloadTone = 'muted' | 'danger';

/** Вход решения: только прочитанная лента. */
export interface CalendarScreenInput {
  readonly feed: CalendarFeedView;
}

/**
 * Заголовок строки: прочитанный или подставленный.
 *
 * Пробельный заголовок считается отсутствующим: `notes.title` пишет контентный
 * слой, и строка из пробелов означала бы «заголовок есть, но пустой» — то есть
 * дыру в ленте.
 */
function noteTitle(note: CalendarFeedNote): string {
  const title = note.title?.trim() ?? '';

  return title === '' ? CALENDAR_SCREEN_TEXTS.untitledNote : title;
}

/** Выходной по номеру дня недели из модели ленты: 0 — воскресенье, 6 — суббота. */
function isWeekend(weekdayIndex: number): boolean {
  return weekdayIndex === 0 || weekdayIndex === 6;
}

/**
 * Подпись дня: `Thu, 12 Dec`.
 *
 * Индекс дня недели приходит из модели ленты и всегда в диапазоне 0…6. Месяц и
 * число берутся из гражданской даты без `Date`: невалидная дата или неизвестный
 * индекс остаются строкой как есть — «, NaN undefined» не подпись.
 */
function dayLabel(weekdayIndex: number, date: string): string {
  const parsed = parseCivilDate(date);
  const weekday = COPY.calendar.weekdays[weekdayIndex];

  if (parsed === null || weekday === undefined) {
    return date;
  }

  const month = COPY.calendar.months[parsed.month - 1];

  if (month === undefined) {
    return date;
  }

  // Склейка «день недели, число, месяц» объявлена в словаре COPY: страница не
  // должна знать, из каких частей собирается подпись, иначе третий формат
  // появился бы прямо в разметке.
  return COPY.calendar.dayLabel(weekday, parsed.day, month);
}

/**
 * Текст пустого окна по числу недель до и после «сегодня», или `null`.
 *
 * Пустое состояние — не ошибка и не загрузка: оно есть только когда проекция
 * прочитана, окно и «сегодня» известны, а после фильтра не осталось ни одного
 * дня. Число недель — из тех же границ и `calendarSpanDays`, что двигает рост
 * окна: вторая арифметика окна разошлась бы с ростом при переходе месяца.
 */
function emptyTextOf(
  feed: CalendarFeedView,
  days: readonly CalendarScreenDay[],
): string | null {
  if (
    feed.phase !== 'ready' ||
    feed.window === null ||
    feed.today === null ||
    days.length > 0
  ) {
    return null;
  }

  const previousSpan = calendarSpanDays(feed.window.from, feed.today);
  const nextSpan = calendarSpanDays(feed.today, feed.window.to);

  // Невалидные или перевёрнутые границы окна: число недель не посчитать, и
  // угадывать текст пустого окна нельзя — пусть экран молчит, а ссылки роста
  // остаются единственным путём.
  if (previousSpan === null || nextSpan === null) {
    return null;
  }

  const previousWeeks = Math.floor((previousSpan - 1) / 7);
  // «Сегодня» могло сдвинуться внутри сохранённого окна: впереди осталось меньше
  // недели, но текст «0 weeks» недопустим — минимум одна неделя.
  const nextWeeks = Math.max(1, Math.floor(nextSpan / 7));

  return COPY.calendar.noNotesInWindow(previousWeeks, nextWeeks);
}

/**
 * Собирает состояние экрана (CAP-1, CAP-3).
 *
 * Дни берутся из ленты в исходном порядке и фильтруются: лента отдаёт все дни
 * окна, включая пустые, а экран рисует только дни с заметками. Второй порядок
 * здесь не вводится — порядок задаёт модель ленты. Подписи, `testID`, признак
 * выходного и текст пустого окна добавляются здесь.
 */
export function calendarScreenState(input: CalendarScreenInput): CalendarScreenView {
  const { feed } = input;

  // Пока первое чтение не закончилось, ленты нет и растить нечего: ссылки роста
  // на месте скелетонов только мигали бы при каждом входе в календарь. Отказ
  // чтения окно не отменяет — из него рост как раз и выводит.
  const growthAvailable = feed.window !== null && feed.phase !== 'loading';

  const days: readonly CalendarScreenDay[] = feed.days
    .filter((day) => day.notes.length > 0)
    .map((day) => {
      const notes = day.notes.map((note) => ({
        noteId: note.noteId,
        title: noteTitle(note),
        testID: CALENDAR_SCREEN_TEST_IDS.noteRow,
        accessibilityLabel: `${CALENDAR_SCREEN_TEXTS.openNoteA11y}: ${noteTitle(note)}`,
      }));

      return {
        date: day.date,
        label: dayLabel(day.weekdayIndex, day.date),
        isWeekend: isWeekend(day.weekdayIndex),
        isToday: feed.today !== null && day.date === feed.today,
        notes,
        testID: CALENDAR_SCREEN_TEST_IDS.day,
        dateTestID: CALENDAR_SCREEN_TEST_IDS.dayDate,
      };
    });

  return {
    kind: feed.phase,
    title: CALENDAR_SCREEN_TEXTS.title,
    days,
    emptyText: emptyTextOf(feed, days),
    errorText: feed.errorText,
    // Текст и причину догрузки знает модель ленты: страница не собирает
    // формулировок из фазы и не отличает «нет сети» от прочих отказов сама.
    autoloadText: feed.autoload.text,
    autoloadTone: feed.autoload.phase === 'error' ? 'danger' : 'muted',
    // Границы окна — единственный признак, что растить есть от чего: ссылки
    // роста не должны появляться, когда окна нет вовсе (CAP-3). Пустое окно
    // ссылки не убирает: именно они и дают возможность найти заметки дальше.
    canGrowEarlier: growthAvailable,
    canGrowLater: growthAvailable,
  };
}

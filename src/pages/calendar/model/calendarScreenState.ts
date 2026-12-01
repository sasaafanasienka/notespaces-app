/**
 * Состояние экрана календаря (CAP-1, CAP-2, CAP-3, CAP-5; AD-24, AD-40, AD-50).
 *
 * Рендерера в закреплённом стеке нет, поэтому экран проверяется этой чистой
 * функцией и словарями `testID`/текстов. В JSX не остаётся ни одного решения:
 * подпись дня, пометка «сегодня», подпись пустого дня, текст отказа, состояние
 * (`loading`/`ready`/`error`) и доступность роста окна приходят отсюда.
 *
 * Что здесь решается:
 * - **подпись дня** — «дата и день недели» (`dayLabel`), собранная словарём COPY по
 *   номеру дня недели из модели ленты: формат даты в разметке разошёлся бы с тем,
 *   что проверяет тест;
 * - **пустой день** — то же состояние экрана, а не отдельный экран: день остаётся
 *   в ленте, а его строки заменяет подпись «нет заметок» (CAP-2);
 * - **заголовок строки** — `notes.title` как есть, а пустой/пробельный подменяется
 *   `COPY.calendar.untitledNote`: заголовок — производная контентного слоя
 *   (AD-26), и дыры вместо подписи быть не должно;
 * - **строка состояния догрузки** (CAP-5) — текст приходит из модели ленты, а тон
 *   (`muted`/`danger`) решается здесь, а не в разметке;
 * - **рост окна** (CAP-3) — доступность ссылок «раньше/позже» решается по наличию
 *   границ окна: без окна растить нечего.
 *
 * Чего здесь нет: сети, запросов и арифметики дат — рост и догрузка живут в
 * сущности, а границы окна сдвигает модель окна. Экран показывает ровно то, что
 * прочитано из проекции, плюс состояние того, удалось ли её пополнить.
 */

import { COPY } from '@/shared/config';

import type { CalendarFeedNote, CalendarFeedView } from '@/entities/occurrence';

/**
 * `testID`-контракт разметки (CAP-1, CAP-2, CAP-3).
 *
 * Один словарь на страницу, тест и статический страж: второй список
 * идентификаторов разошёлся бы с разметкой молча.
 */
export const CALENDAR_SCREEN_TEST_IDS = {
  /** Экран целиком. */
  screen: 'calendar-screen',
  /** Контейнер ленты дней. */
  list: 'calendar-days',
  /** День ленты: есть у каждого дня, в том числе пустого (CAP-2). */
  day: 'calendar-day',
  /** Подпись дня: дата и день недели. */
  dayDate: 'calendar-day-date',
  /** Пометка «сегодня» у первого дня окна. */
  dayToday: 'calendar-day-today',
  /** Подпись пустого дня «нет заметок». */
  dayEmpty: 'calendar-day-empty',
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
  'calendar-day-empty',
  'calendar-note-row',
  'calendar-note-title',
  'calendar-error',
  'calendar-autoload',
  'calendar-load-earlier',
  'calendar-load-later',
] as const;

/**
 * Тексты экрана.
 *
 * Живут здесь, а не в JSX: их проверяет тест состояния, и они не должны меняться
 * от того, как разметка разложена. Ни содержимого заметок, ни адресов в текстах
 * нет (AD-39). Текст автодогрузки приходит из модели ленты, потому что причина
 * отказа известна только ей.
 */
export const CALENDAR_SCREEN_TEXTS = {
  title: COPY.calendar.title,
  tab: COPY.calendar.tab,
  dayEmpty: COPY.calendar.dayEmpty,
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

/** День ленты, в терминах разметки. */
export interface CalendarScreenDay {
  /** `YYYY-MM-DD` как есть: календарный день устройства (AD-40). */
  readonly date: string;
  /** Подпись «день недели, дата». */
  readonly label: string;
  /** Первый день окна — сегодняшний. */
  readonly isToday: boolean;
  /** Строки дня; пустой массив — день без заметок. */
  readonly notes: readonly CalendarScreenNote[];
  /** День без заметок остаётся в ленте (CAP-2). */
  readonly isEmpty: boolean;
  /** Подпись пустого дня; `null` — день не пуст. */
  readonly emptyText: string | null;
  readonly testID: string;
  readonly dateTestID: string;
  readonly emptyTestID: string;
}

/** Всё, что решает экран. */
export interface CalendarScreenView {
  readonly kind: CalendarScreenKind;
  readonly title: string;
  /** Дни в порядке возрастания даты: порядок задан моделью ленты. */
  readonly days: readonly CalendarScreenDay[];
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

/** Подпись дня: имя дня недели из COPY по индексу из модели ленты. */
function dayLabel(weekdayIndex: number, date: string): string {
  const weekday = COPY.calendar.weekdays[weekdayIndex];

  // Номер дня недели приходит из модели окна и всегда в диапазоне 0…6. Пустая
  // подпись здесь означала бы «неизвестный день недели», и склеивать её с датой
  // нельзя: «, 2026-12-01» — не подпись. Тогда остаётся одна дата.
  if (weekday === undefined) {
    return date;
  }

  // Склейка «день недели, дата» объявлена в словаре COPY: страница не должна
  // знать, из каких частей собирается подпись, иначе третий формат появился бы
  // прямо в разметке.
  return COPY.calendar.dayLabel(weekday, date);
}

/**
 * Собирает состояние экрана (CAP-1, CAP-2, CAP-3).
 *
 * Дни берутся из ленты как есть: модель ленты уже дала подряд идущие даты и
 * строки в порядке `noteId`. Экран добавляет только подписи, `testID` и признак
 * доступности роста — второй порядок или второй фильтр здесь разошёлся бы с
 * моделью.
 */
export function calendarScreenState(input: CalendarScreenInput): CalendarScreenView {
  const { feed } = input;

  // Пока первое чтение не закончилось, ленты нет и растить нечего: ссылки роста
  // на месте скелетонов только мигали бы при каждом входе в календарь. Отказ
  // чтения окно не отменяет — из него рост как раз и выводит.
  const growthAvailable = feed.window !== null && feed.phase !== 'loading';

  const days: readonly CalendarScreenDay[] = feed.days.map((day) => {
    const notes = day.notes.map((note) => ({
      noteId: note.noteId,
      title: noteTitle(note),
      testID: CALENDAR_SCREEN_TEST_IDS.noteRow,
      accessibilityLabel: `${CALENDAR_SCREEN_TEXTS.openNoteA11y}: ${noteTitle(note)}`,
    }));

    return {
      date: day.date,
      label: dayLabel(day.weekdayIndex, day.date),
      isToday: feed.today !== null && day.date === feed.today,
      notes,
      isEmpty: notes.length === 0,
      emptyText: notes.length === 0 ? CALENDAR_SCREEN_TEXTS.dayEmpty : null,
      testID: CALENDAR_SCREEN_TEST_IDS.day,
      dateTestID: CALENDAR_SCREEN_TEST_IDS.dayDate,
      emptyTestID: CALENDAR_SCREEN_TEST_IDS.dayEmpty,
    };
  });

  return {
    kind: feed.phase,
    title: CALENDAR_SCREEN_TEXTS.title,
    days,
    errorText: feed.errorText,
    // Текст и причину догрузки знает модель ленты: страница не собирает
    // формулировок из фазы и не отличает «нет сети» от прочих отказов сама.
    autoloadText: feed.autoload.text,
    autoloadTone: feed.autoload.phase === 'error' ? 'danger' : 'muted',
    // Границы окна — единственный признак, что растить есть от чего: ссылки
    // роста не должны появляться, когда окна нет вовсе (CAP-3).
    canGrowEarlier: growthAvailable,
    canGrowLater: growthAvailable,
  };
}

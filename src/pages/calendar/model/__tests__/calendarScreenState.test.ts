/**
 * Состояние экрана календаря (CAP-1, CAP-3, CAP-5; AD-38, AD-40, AD-50).
 *
 * Рендерера нет, поэтому доказывается чистая функция и словари:
 * - лента отдаёт все дни окна, а экран оставляет только дни с заметками и не
 *   рисует пустые полосы;
 * - подпись дня — `Thu, 12 Dec`, невалидная дата остаётся как есть, выходной
 *   вычисляется по номеру дня недели;
 * - пустое окно показывается только после готового чтения, по числу недель до и
 *   после «сегодня», и только когда после фильтра не осталось дней;
 * - «сегодня» помечается ровно у дня, совпавшего с сегодняшней датой, сравнением
 *   строк, без пересчёта даты;
 * - пустой и пробельный заголовок подменяется подписью, а не пропадает;
 * - отказ чтения и отсутствие даты остаются отказом, а не пустой лентой;
 * - текст состояния догрузки приходит из модели ленты, а тон — решение экрана
 *   (CAP-5);
 * - ссылки роста окна доступны ровно тогда, когда у ленты есть границы окна
 *   (CAP-3), и пустое окно их не убирает.
 */

import { describe, expect, it, vi } from 'vitest';

import { COPY } from '@/shared/config';
import {
  calendarSpanDays,
  calendarWindowDays,
  weekdayIndex,
  type CalendarFeedDay,
  type CalendarFeedView,
} from '@/entities/occurrence';

/*
 * Публичный API `entities/occurrence` реэкспортирует UI-компоненты, а те
 * запускаются в Node без React Native. Для чистой модели экрана нужны только
 * календарные функции, поэтому UI-сущности подменяются пустышками: настоящие
 * `calendarWindow`/`calendarDayFeed` при этом загружаются как есть.
 */
vi.mock('@/entities/occurrence/ui/OccurrenceChecklist', () => ({
  OccurrenceChecklist: () => null,
}));
vi.mock('@/entities/occurrence/ui/OccurrenceList', () => ({
  OccurrenceList: () => null,
}));
vi.mock('@/entities/occurrence/ui/OccurrenceRow', () => ({
  OccurrenceRow: () => null,
}));

import {
  CALENDAR_SCREEN_REQUIRED_TEST_IDS,
  CALENDAR_SCREEN_TEST_IDS,
  CALENDAR_SCREEN_TEXTS,
  calendarScreenState,
} from '../calendarScreenState';

function day(
  date: string,
  weekday: number,
  notes: CalendarFeedDay['notes'] = [],
): CalendarFeedDay {
  return { date, weekdayIndex: weekday, notes };
}

function note(noteId: string, title: string | null = `Note ${noteId}`) {
  return { noteId, title, noteType: 'NOTE', status: 'ACTIVE' } as const;
}

function feed(overrides: Partial<CalendarFeedView> = {}): CalendarFeedView {
  return {
    days: [
      day('2026-12-01', 2, [note('A', 'Планёрка')]),
      day('2026-12-02', 3),
    ],
    today: '2026-12-01',
    window: { from: '2026-12-01', to: '2026-12-07' },
    phase: 'ready',
    errorText: null,
    autoload: { phase: 'idle', text: null },
    ...overrides,
  };
}

/** Все дни окна без заметок: лента отдаёт их, а фильтровать должен экран. */
function emptyDays(from: string, to: string): CalendarFeedDay[] {
  const span = calendarSpanDays(from, to);

  if (span === null) {
    return [];
  }

  return calendarWindowDays(from, span).map((date) =>
    day(date, weekdayIndex(date) ?? 0),
  );
}

describe('дни с заметками: фильтр на экране', () => {
  it('оставляет только дни с заметками и не рисует пустые полосы', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [
          day('2026-12-01', 2, [note('A')]),
          day('2026-12-02', 3),
          day('2026-12-03', 4, [note('B')]),
        ],
      }),
    });

    expect(view.days.map((entry) => entry.date)).toEqual(['2026-12-01', '2026-12-03']);
    expect(view.days.every((entry) => entry.notes.length > 0)).toBe(true);
  });

  it('не оставляет у дня полей пустого дня', () => {
    const view = calendarScreenState({ feed: feed() });
    const first = view.days[0];

    expect(first).toBeDefined();
    expect(first !== undefined && 'isEmpty' in first).toBe(false);
    expect(first !== undefined && 'emptyText' in first).toBe(false);
    expect(first !== undefined && 'emptyTestID' in first).toBe(false);
  });

  it('подписывает день как `Thu, 12 Dec`', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [day('2024-12-12', 4, [note('A')])],
        today: '2024-12-12',
        window: { from: '2024-12-12', to: '2024-12-18' },
      }),
    });

    expect(view.days[0]?.label).toBe('Thu, 12 Dec');
  });

  it('берёт день недели и месяц из COPY и разобранной гражданской даты', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [day('2026-12-01', 2, [note('A')])],
      }),
    });

    expect(view.days[0]?.label).toBe(
      COPY.calendar.dayLabel(COPY.calendar.weekdays[2], 1, COPY.calendar.months[11]),
    );
    expect(view.days[0]?.label).toBe('Tue, 1 Dec');
  });

  it('невалидную дату оставляет как есть', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [day('2026-02-30', 2, [note('A')])],
      }),
    });

    expect(view.days[0]?.label).toBe('2026-02-30');
  });

  it('помечает выходными субботу и воскресенье по `weekdayIndex`', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [
          day('2026-12-06', 0, [note('A')]),
          day('2026-12-07', 1, [note('B')]),
          day('2026-12-05', 6, [note('C')]),
        ],
      }),
    });

    expect(view.days.map((entry) => entry.isWeekend)).toEqual([true, false, true]);
  });

  it('скрывает пустой сегодняшний день и не оставляет на нём isToday', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [day('2026-12-01', 2), day('2026-12-03', 4, [note('A')])],
        today: '2026-12-01',
        window: { from: '2026-12-01', to: '2026-12-07' },
      }),
    });

    expect(view.days.map((entry) => entry.date)).toEqual(['2026-12-03']);
    expect(view.days.map((entry) => entry.isToday)).toEqual([false]);
    expect(view.emptyText).toBeNull();
  });

  it('помечает «сегодня» ровно один день, сравнением строк', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [
          day('2026-12-01', 2, [note('A')]),
          day('2026-12-02', 3, [note('B')]),
        ],
      }),
    });

    expect(view.days.map((entry) => entry.isToday)).toEqual([true, false]);
  });

  it('без «сегодня» подсветки нет, а дни с заметками остаются', () => {
    const view = calendarScreenState({
      feed: feed({
        today: null,
        days: [
          day('2026-12-01', 2, [note('A')]),
          day('2026-12-02', 3, [note('B')]),
        ],
      }),
    });

    expect(view.days.map((entry) => entry.isToday)).toEqual([false, false]);
    expect(view.days).toHaveLength(2);
  });

  it('отдаёт строке заметки идентификатор и подпись для скринридера', () => {
    const view = calendarScreenState({ feed: feed() });
    const entry = view.days[0]?.notes[0];

    expect(entry?.noteId).toBe('A');
    expect(entry?.title).toBe('Планёрка');
    expect(entry?.testID).toBe(CALENDAR_SCREEN_TEST_IDS.noteRow);
    expect(entry?.accessibilityLabel).toContain('Планёрка');
  });
});

describe('заголовок строки (AD-26)', () => {
  it('подменяет пустой и пробельный заголовок, а не оставляет дыру', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [
          day('2026-12-01', 2, [
            note('A', null),
            note('B', '   '),
          ]),
        ],
      }),
    });

    expect(view.days[0]?.notes.map((entry) => entry.title)).toEqual([
      COPY.calendar.untitledNote,
      COPY.calendar.untitledNote,
    ]);
  });
});

describe('пустое окно (EMPTY_WINDOW)', () => {
  it.each([
    ['2026-12-01', '2026-12-07', 'No notes in the next week'],
    ['2026-12-01', '2026-12-14', 'No notes in the next 2 weeks'],
    ['2026-11-24', '2026-12-07', 'No notes in the previous week and the next week'],
    ['2026-11-24', '2026-12-14', 'No notes in the previous week and the next 2 weeks'],
    ['2026-11-17', '2026-12-07', 'No notes in the previous 2 weeks and the next week'],
  ])(
    'окно %s…%s без заметок даёт «%s» и оставляет рост',
    (from, to, expected) => {
      const days = emptyDays(from, to);
      const view = calendarScreenState({
        feed: feed({
          days,
          today: '2026-12-01',
          window: { from, to },
          phase: 'ready',
        }),
      });

      expect(days.length).toBeGreaterThan(0);
      expect(view.days).toEqual([]);
      expect(view.emptyText).toBe(expected);
      expect(view.canGrowEarlier).toBe(true);
      expect(view.canGrowLater).toBe(true);
    },
  );

  it('текст пустого окна совпадает со словарём по числу недель', () => {
    expect(COPY.calendar.noNotesInWindow(0, 1)).toBe('No notes in the next week');
    expect(COPY.calendar.noNotesInWindow(0, 2)).toBe('No notes in the next 2 weeks');
    expect(COPY.calendar.noNotesInWindow(1, 1)).toBe(
      'No notes in the previous week and the next week',
    );
    expect(COPY.calendar.noNotesInWindow(1, 2)).toBe(
      'No notes in the previous week and the next 2 weeks',
    );
    expect(COPY.calendar.noNotesInWindow(2, 1)).toBe(
      'No notes in the previous 2 weeks and the next week',
    );
  });

  it('рост пустого окна меняет текст, а ссылки роста остаются', () => {
    const initial = calendarScreenState({
      feed: feed({
        days: emptyDays('2026-12-01', '2026-12-07'),
        window: { from: '2026-12-01', to: '2026-12-07' },
      }),
    });
    const earlier = calendarScreenState({
      feed: feed({
        days: emptyDays('2026-11-24', '2026-12-07'),
        window: { from: '2026-11-24', to: '2026-12-07' },
      }),
    });
    const later = calendarScreenState({
      feed: feed({
        days: emptyDays('2026-12-01', '2026-12-14'),
        window: { from: '2026-12-01', to: '2026-12-14' },
      }),
    });

    expect(initial.emptyText).toBe('No notes in the next week');
    expect(earlier.emptyText).toBe('No notes in the previous week and the next week');
    expect(later.emptyText).toBe('No notes in the next 2 weeks');

    for (const view of [initial, earlier, later]) {
      expect(view.canGrowEarlier).toBe(true);
      expect(view.canGrowLater).toBe(true);
    }
  });

  it('не пишет «0 weeks», когда «сегодня» сдвинулось внутри окна', () => {
    const view = calendarScreenState({
      feed: feed({
        days: emptyDays('2026-12-01', '2026-12-07'),
        today: '2026-12-02',
        window: { from: '2026-12-01', to: '2026-12-07' },
      }),
    });

    expect(view.emptyText).toBe('No notes in the next week');
    expect(view.emptyText).not.toContain('0 weeks');
  });

  it('показывает текст готового окна, даже если список дней пуст', () => {
    const view = calendarScreenState({
      feed: feed({
        days: emptyDays('2026-12-01', '2026-12-14'),
        today: '2026-12-01',
        window: { from: '2026-12-01', to: '2026-12-14' },
      }),
    });

    expect(view.emptyText).toBe('No notes in the next 2 weeks');
  });

  it('не показывает пустое состояние при loading и error', () => {
    for (const phase of ['loading', 'error'] as const) {
      const view = calendarScreenState({
        feed: feed({
          days: [],
          window: { from: '2026-12-01', to: '2026-12-07' },
          phase,
          errorText: phase === 'error' ? COPY.calendar.readFailed : null,
        }),
      });

      expect(view.kind).toBe(phase);
      expect(view.emptyText).toBeNull();
    }
  });

  it('не показывает пустое состояние без окна или без «сегодня»', () => {
    const withoutWindow = calendarScreenState({
      feed: feed({ days: [], window: null, phase: 'error', errorText: COPY.calendar.dateUnavailable }),
    });
    const withoutToday = calendarScreenState({
      feed: feed({ days: [], today: null }),
    });

    expect(withoutWindow.emptyText).toBeNull();
    expect(withoutToday.emptyText).toBeNull();
  });

  it('не показывает пустое состояние, когда calendarSpanDays вернул null', () => {
    const reversed = calendarScreenState({
      feed: feed({
        days: [],
        window: { from: '2026-12-07', to: '2026-12-01' },
      }),
    });
    const invalidWindow = calendarScreenState({
      feed: feed({
        days: [],
        window: { from: '2026-02-30', to: '2026-03-01' },
      }),
    });
    const invalidToday = calendarScreenState({
      feed: feed({
        days: [],
        today: '2026-02-30',
      }),
    });

    expect(reversed.emptyText).toBeNull();
    expect(invalidWindow.emptyText).toBeNull();
    expect(invalidToday.emptyText).toBeNull();
  });

  it('не показывает пустое состояние, если после фильтра остался день с заметками', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [
          day('2026-12-01', 2),
          day('2026-12-03', 4, [note('A')]),
          day('2026-12-07', 1),
        ],
        today: '2026-12-01',
        window: { from: '2026-12-01', to: '2026-12-07' },
      }),
    });

    expect(view.emptyText).toBeNull();
    expect(view.days.map((entry) => entry.date)).toEqual(['2026-12-03']);
  });
});

describe('состояния экрана (AD-24)', () => {
  it('читает фазу ленты как есть: загрузка, готово, отказ', () => {
    expect(calendarScreenState({ feed: feed({ phase: 'loading' }) }).kind).toBe('loading');
    expect(calendarScreenState({ feed: feed() }).kind).toBe('ready');
    expect(
      calendarScreenState({
        feed: feed({ phase: 'error', days: [], errorText: COPY.calendar.readFailed }),
      }).kind,
    ).toBe('error');
  });

  it('показывает текст отказа, а не пустую ленту', () => {
    const view = calendarScreenState({
      feed: feed({ phase: 'error', days: [], errorText: COPY.calendar.readFailed }),
    });

    expect(view.days).toEqual([]);
    expect(view.emptyText).toBeNull();
    expect(view.errorText).toBe(COPY.calendar.readFailed);
  });

  it('заголовок экрана — из словаря', () => {
    expect(calendarScreenState({ feed: feed() }).title).toBe(COPY.calendar.title);
  });
});

describe('состояние догрузки на экране (CAP-5)', () => {
  it('показывает текст модели и не выделяет его как отказ, пока догрузка идёт', () => {
    const view = calendarScreenState({
      feed: feed({ autoload: { phase: 'loading', text: COPY.calendar.autoloadLoading } }),
    });

    expect(view.autoloadText).toBe(COPY.calendar.autoloadLoading);
    expect(view.autoloadTone).toBe('muted');
  });

  it('выделяет отказ догрузки тоном `danger`', () => {
    const offline = calendarScreenState({
      feed: feed({ autoload: { phase: 'error', text: COPY.calendar.autoloadOffline } }),
    });

    expect(offline.autoloadText).toBe(COPY.calendar.autoloadOffline);
    expect(offline.autoloadTone).toBe('danger');
  });

  it('молчит, когда сказать нечего, и дни при этом остаются', () => {
    const view = calendarScreenState({ feed: feed() });

    expect(view.autoloadText).toBeNull();
    expect(view.autoloadTone).toBe('muted');
    expect(view.days).toHaveLength(1);
  });

  it('объявляет `testID` строки состояния в словаре', () => {
    expect(CALENDAR_SCREEN_TEST_IDS.autoload).toBe('calendar-autoload');
    expect(CALENDAR_SCREEN_REQUIRED_TEST_IDS).toContain('calendar-autoload');
  });
});

describe('словари разметки (CAP-1) и рост окна (CAP-3)', () => {
  it('обязательный минимум `testID` объявлен и совпадает со словарём', () => {
    const values = Object.values(CALENDAR_SCREEN_TEST_IDS);

    for (const testID of CALENDAR_SCREEN_REQUIRED_TEST_IDS) {
      expect(values, testID).toContain(testID);
    }
  });

  it('объявляет `calendar-no-notes` и удаляет `calendar-day-empty`', () => {
    expect(CALENDAR_SCREEN_TEST_IDS.emptyState).toBe('calendar-no-notes');
    expect(CALENDAR_SCREEN_REQUIRED_TEST_IDS).toContain('calendar-no-notes');
    expect(Object.values(CALENDAR_SCREEN_TEST_IDS)).not.toContain('calendar-day-empty');
    expect(CALENDAR_SCREEN_REQUIRED_TEST_IDS).not.toContain('calendar-day-empty');
  });

  it('удаляет текст пустого дня из COPY и словаря экрана', () => {
    expect('dayEmpty' in COPY.calendar).toBe(false);
    expect('dayEmpty' in CALENDAR_SCREEN_TEXTS).toBe(false);
  });

  it('объявляет все двенадцать месяцев и формат подписи дня в COPY', () => {
    expect(COPY.calendar.months).toEqual([
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ]);
    expect(COPY.calendar.dayLabel('Thu', 12, 'Dec')).toBe('Thu, 12 Dec');
  });

  it('объявляет `testID` и тексты ссылок роста', () => {
    expect(CALENDAR_SCREEN_TEST_IDS.growEarlier).toBe('calendar-load-earlier');
    expect(CALENDAR_SCREEN_TEST_IDS.growLater).toBe('calendar-load-later');
    expect(CALENDAR_SCREEN_REQUIRED_TEST_IDS).toContain('calendar-load-earlier');
    expect(CALENDAR_SCREEN_REQUIRED_TEST_IDS).toContain('calendar-load-later');
    expect(CALENDAR_SCREEN_TEXTS.loadEarlier).toBe(COPY.calendar.loadEarlier);
    expect(CALENDAR_SCREEN_TEXTS.loadLater).toBe(COPY.calendar.loadLater);
  });

  it('делает рост доступным, когда у ленты есть границы окна', () => {
    const view = calendarScreenState({ feed: feed() });

    expect(view.canGrowEarlier).toBe(true);
    expect(view.canGrowLater).toBe(true);
  });

  it('не показывает рост, пока идёт первое чтение', () => {
    const view = calendarScreenState({ feed: feed({ phase: 'loading', days: [] }) });

    expect(view.canGrowEarlier).toBe(false);
    expect(view.canGrowLater).toBe(false);
  });

  it('прячет ссылки роста, когда окна нет: растить нечего', () => {
    const view = calendarScreenState({
      feed: feed({ window: null, days: [], phase: 'error', errorText: COPY.calendar.dateUnavailable }),
    });

    expect(view.canGrowEarlier).toBe(false);
    expect(view.canGrowLater).toBe(false);
  });

  it('каждый день и каждая строка получают `testID` из словаря', () => {
    const view = calendarScreenState({ feed: feed() });

    expect(view.days[0]?.testID).toBe(CALENDAR_SCREEN_TEST_IDS.day);
    expect(view.days[0]?.dateTestID).toBe(CALENDAR_SCREEN_TEST_IDS.dayDate);
    expect(view.days[0]?.notes[0]?.testID).toBe(CALENDAR_SCREEN_TEST_IDS.noteRow);
  });

  it('подпись и тексты приходят из COPY, а не из литералов', () => {
    expect(CALENDAR_SCREEN_TEXTS.title).toBe(COPY.calendar.title);
    expect(CALENDAR_SCREEN_TEXTS.untitledNote).toBe(COPY.calendar.untitledNote);
    expect(CALENDAR_SCREEN_TEXTS.today).toBe(COPY.calendar.today);
  });
});

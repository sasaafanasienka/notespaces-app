/**
 * Состояние экрана календаря (CAP-1, CAP-2, CAP-3, CAP-5; AD-38, AD-40, AD-50).
 *
 * Рендерера нет, поэтому доказывается чистая функция и словари:
 * - пустой день остаётся в ленте и получает подпись «нет заметок» — это то же
 *   состояние экрана, а не отдельный экран;
 * - «сегодня» помечается ровно у дня, совпавшего с сегодняшней датой, сравнением
 *   строк, без пересчёта даты;
 * - пустой и пробельный заголовок подменяется подписью, а не пропадает;
 * - отказ чтения и отсутствие даты остаются отказом, а не пустой лентой;
 * - текст состояния догрузки приходит из модели ленты, а тон — решение экрана
 *   (CAP-5);
 * - ссылки роста окна доступны ровно тогда, когда у ленты есть границы окна
 *   (CAP-3).
 */

import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';
import type { CalendarFeedDay, CalendarFeedView } from '@/entities/occurrence';

import {
  CALENDAR_SCREEN_REQUIRED_TEST_IDS,
  CALENDAR_SCREEN_TEST_IDS,
  CALENDAR_SCREEN_TEXTS,
  calendarScreenState,
} from '../calendarScreenState';

function day(date: string, weekdayIndex: number, notes: CalendarFeedDay['notes'] = []) {
  return { date, weekdayIndex, notes };
}

function feed(overrides: Partial<CalendarFeedView> = {}): CalendarFeedView {
  return {
    days: [
      day('2026-12-01', 2, [
        { noteId: 'A', title: 'Планёрка', noteType: 'NOTE', status: 'ACTIVE' },
      ]),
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

describe('лента дней на экране (CAP-2)', () => {
  it('показывает каждый день, а пустой подписывает «нет заметок»', () => {
    const view = calendarScreenState({ feed: feed() });

    expect(view.kind).toBe('ready');
    expect(view.days).toHaveLength(2);
    expect(view.days[0]?.isEmpty).toBe(false);
    expect(view.days[0]?.emptyText).toBeNull();
    expect(view.days[1]?.isEmpty).toBe(true);
    expect(view.days[1]?.emptyText).toBe(CALENDAR_SCREEN_TEXTS.dayEmpty);
    expect(CALENDAR_SCREEN_TEXTS.dayEmpty).toBe(COPY.calendar.dayEmpty);
  });

  it('подписывает день датой и днём недели', () => {
    const view = calendarScreenState({ feed: feed() });

    expect(view.days[0]?.label).toBe('Tue, 2026-12-01');
    expect(view.days[1]?.label).toBe('Wed, 2026-12-02');
  });

  it('помечает «сегодня» ровно один день, сравнением строк', () => {
    const view = calendarScreenState({ feed: feed() });

    expect(view.days.map((entry) => entry.isToday)).toEqual([true, false]);
  });

  it('без «сегодня» подсветки нет, а дни остаются', () => {
    const view = calendarScreenState({ feed: feed({ today: null }) });

    expect(view.days.map((entry) => entry.isToday)).toEqual([false, false]);
    expect(view.days).toHaveLength(2);
  });

  it('пустая проекция оставляет все семь дней с подписью «нет заметок»', () => {
    const days = Array.from({ length: 7 }, (_, index) =>
      day(`2026-12-0${index + 1}`, (2 + index) % 7),
    );

    const view = calendarScreenState({ feed: feed({ days }) });

    expect(view.kind).toBe('ready');
    expect(view.days).toHaveLength(7);
    expect(view.days.every((entry) => entry.isEmpty)).toBe(true);
    expect(view.days.map((entry) => entry.emptyText)).toEqual(
      Array.from({ length: 7 }, () => COPY.calendar.dayEmpty),
    );
  });

  it('отдаёт строке заметки идентификатор и подпись для скринридера', () => {
    const view = calendarScreenState({ feed: feed() });
    const note = view.days[0]?.notes[0];

    expect(note?.noteId).toBe('A');
    expect(note?.title).toBe('Планёрка');
    expect(note?.testID).toBe(CALENDAR_SCREEN_TEST_IDS.noteRow);
    expect(note?.accessibilityLabel).toContain('Планёрка');
  });
});

describe('заголовок строки (AD-26)', () => {
  it('подменяет пустой и пробельный заголовок, а не оставляет дыру', () => {
    const view = calendarScreenState({
      feed: feed({
        days: [
          day('2026-12-01', 2, [
            { noteId: 'A', title: null, noteType: 'NOTE', status: 'ACTIVE' },
            { noteId: 'B', title: '   ', noteType: 'NOTE', status: 'ACTIVE' },
          ]),
        ],
      }),
    });

    expect(view.days[0]?.notes.map((note) => note.title)).toEqual([
      COPY.calendar.untitledNote,
      COPY.calendar.untitledNote,
    ]);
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
    expect(view.days).toHaveLength(2);
  });

  it('объявляет `testID` строки состояния в словаре', () => {
    expect(CALENDAR_SCREEN_TEST_IDS.autoload).toBe('calendar-autoload');
    expect(CALENDAR_SCREEN_REQUIRED_TEST_IDS).toContain('calendar-autoload');
  });
});

describe('словари разметки (CAP-1, CAP-2) и рост окна (CAP-3)', () => {
  it('обязательный минимум `testID` объявлен и совпадает со словарём', () => {
    const values = Object.values(CALENDAR_SCREEN_TEST_IDS);

    for (const testID of CALENDAR_SCREEN_REQUIRED_TEST_IDS) {
      expect(values, testID).toContain(testID);
    }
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
    expect(view.days[1]?.emptyTestID).toBe(CALENDAR_SCREEN_TEST_IDS.dayEmpty);
  });

  it('подпись и тексты приходят из COPY, а не из литералов', () => {
    expect(CALENDAR_SCREEN_TEXTS.title).toBe(COPY.calendar.title);
    expect(CALENDAR_SCREEN_TEXTS.dayEmpty).toBe(COPY.calendar.dayEmpty);
    expect(CALENDAR_SCREEN_TEXTS.untitledNote).toBe(COPY.calendar.untitledNote);
    expect(CALENDAR_SCREEN_TEXTS.today).toBe(COPY.calendar.today);
  });
});

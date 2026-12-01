/**
 * Лента календаря: дни, строки и состояния (CAP-2; AD-14, AD-24, AD-40, AD-51).
 *
 * Доказывается на чистой модели и на контроллере с подменённым портом чтения —
 * без рендера, без сети и без SQLite:
 * - окно — ровно семь подряд идущих дней от «сегодня» устройства; пустой день
 *   остаётся в ленте (это состояние дня, а не отсутствие дня);
 * - строки внутри дня без дублей по `noteId` и в порядке `noteId`; дата вне окна
 *   в ленту не попадает;
 * - отказ чтения не стирает уже прочитанные дни, а отсутствие «сегодня» — это
 *   отдельный текст отказа, а не пустая лента;
 * - контроллер читает ровно один раз за окно и передаёт в порт границы окна.
 */

import { describe, expect, it, vi } from 'vitest';

import type { CalendarNoteEntry } from '@/shared/lib/storage';

import {
  buildCalendarFeed,
  createCalendarFeedController,
  EMPTY_CALENDAR_FEED_VIEW,
} from '../calendarDayFeed';

function entry(overrides: Partial<CalendarNoteEntry> = {}): CalendarNoteEntry {
  return {
    noteId: '01JNOTE0000000000000000A1',
    localDate: '2026-12-01',
    noteType: 'NOTE',
    status: 'ACTIVE',
    title: 'Заметка',
    ...overrides,
  };
}

/** Контроллер с готовым ответом порта и подменёнными часами. */
function controllerWith(
  entries: readonly CalendarNoteEntry[] | Error,
  today: string | null = '2026-12-01',
) {
  const read = vi.fn(async () =>
    entries instanceof Error ? Promise.reject(entries) : entries,
  );

  const controller = createCalendarFeedController({
    today: () => today,
    read,
  });

  return { controller, read };
}

describe('buildCalendarFeed: дни и строки (CAP-2)', () => {
  it('даёт семь подряд идущих дней и оставляет пустые дни в ленте', () => {
    const feed = buildCalendarFeed({
      from: '2026-12-01',
      entries: [entry({ noteId: 'A' }), entry({ localDate: '2026-12-03', noteId: 'B' })],
    });

    expect(feed.days).toHaveLength(7);
    expect(feed.days.map((day) => day.date)).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
    ]);

    expect(feed.days[0]?.notes.map((note) => note.noteId)).toEqual(['A']);
    expect(feed.days[1]?.notes).toEqual([]);
    expect(feed.days[2]?.notes.map((note) => note.noteId)).toEqual(['B']);
  });

  it('схлопывает дубли «дата + заметка» и сортирует строки по `noteId`', () => {
    const feed = buildCalendarFeed({
      from: '2026-12-01',
      entries: [
        entry({ noteId: 'B' }),
        entry({ noteId: 'A' }),
        // Вторая серия той же заметки на ту же дату — всё ещё одна строка.
        entry({ noteId: 'A', status: 'SKIPPED' }),
      ],
    });

    expect(feed.days[0]?.notes.map((note) => note.noteId)).toEqual(['A', 'B']);
  });

  it('не показывает даты вне окна', () => {
    const feed = buildCalendarFeed({
      from: '2026-12-01',
      entries: [entry({ localDate: '2026-11-30' }), entry({ localDate: '2026-12-08' })],
    });

    expect(feed.days.flatMap((day) => day.notes)).toEqual([]);
  });

  it('ставит каждому дню номер дня недели', () => {
    const feed = buildCalendarFeed({ from: '2026-12-01', entries: [] });

    // 2026-12-01 — вторник, значит 2 при «воскресенье = 0».
    expect(feed.days[0]?.weekdayIndex).toBe(2);
    expect(feed.days.map((day) => day.weekdayIndex)).toEqual([2, 3, 4, 5, 6, 0, 1]);
  });

  it('пустая лента — не календарная стартовая дата', () => {
    expect(buildCalendarFeed({ from: '2026-02-30', entries: [] }).days).toEqual([]);
  });
});

describe('контроллер ленты (AD-24, AD-51)', () => {
  it('читает окно один раз и передаёт его границы в порт', async () => {
    const { controller, read } = controllerWith([entry()]);

    expect(controller.getView()).toEqual(EMPTY_CALENDAR_FEED_VIEW);

    await controller.open();

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith('2026-12-01', '2026-12-07');

    const view = controller.getView();

    expect(view.phase).toBe('ready');
    expect(view.today).toBe('2026-12-01');
    expect(view.errorText).toBeNull();
    expect(view.days).toHaveLength(7);
  });

  it('сообщает об отказе чтения, не выдавая его за пустую ленту', async () => {
    const { controller } = controllerWith(new Error('disk'));

    await controller.open();

    const view = controller.getView();

    expect(view.phase).toBe('error');
    expect(view.days).toEqual([]);
    expect(view.errorText).not.toBeNull();
  });

  it('не стирает прочитанные дни при отказе перечитывания', async () => {
    let fail = false;
    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => {
        if (fail) throw new Error('disk');

        return [entry()];
      },
    });

    await controller.open();
    fail = true;
    await controller.reload();

    const view = controller.getView();

    expect(view.phase).toBe('error');
    expect(view.days[0]?.notes).toHaveLength(1);
  });

  it('без «сегодня» не читает вовсе и говорит об этом', async () => {
    const { controller, read } = controllerWith([entry()], null);

    await controller.open();

    const view = controller.getView();

    expect(read).not.toHaveBeenCalled();
    expect(view.phase).toBe('error');
    expect(view.days).toEqual([]);
    expect(view.errorText).not.toBeNull();
  });

  it('уведомляет подписчика и после отписки молчит', async () => {
    const { controller } = controllerWith([entry()]);
    const listener = vi.fn();
    const unsubscribe = controller.subscribe(listener);

    await controller.open();

    const notified = listener.mock.calls.length;

    expect(notified).toBeGreaterThan(0);

    unsubscribe();
    await controller.reload();

    // Отписка проверяется вторым чтением: если бы `unsubscribe` не убирал
    // слушателя, счётчик вырос бы, и экран после размонтирования продолжал бы
    // перерисовываться.
    expect(listener.mock.calls.length).toBe(notified);
    expect(controller.getView().phase).toBe('ready');
  });
});

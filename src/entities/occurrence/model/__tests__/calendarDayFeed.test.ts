/**
 * Лента календаря: дни, строки и состояния (CAP-2, CAP-5; AD-14, AD-24, AD-36,
 * AD-40, AD-51).
 *
 * Доказывается на чистой модели и на контроллере с подменёнными портами чтения и
 * догрузки — без рендера, без сети и без SQLite:
 * - окно — ровно семь подряд идущих дней от «сегодня» устройства; пустой день
 *   остаётся в ленте (это состояние дня, а не отсутствие дня);
 * - строки внутри дня без дублей по `noteId` и в порядке `noteId`; дата вне окна
 *   в ленту не попадает;
 * - отказ чтения не стирает уже прочитанные дни, а отсутствие «сегодня» — это
 *   отдельный текст отказа, а не пустая лента;
 * - контроллер читает ровно один раз за окно и передаёт в порт границы окна;
 * - локальные строки публикуются раньше догрузки, а проекция перечитывается
 *   только после фактической записи (CAP-5; AD-51);
 * - отказ сети остаётся честным состоянием и не стирает дни.
 */

import { describe, expect, it, vi } from 'vitest';

import { COPY } from '@/shared/config';
import type { CalendarNoteEntry } from '@/shared/lib/storage';

import type { CalendarAutoload, CalendarAutoloadSummary } from '../calendarAutoload';
import {
  buildCalendarFeed,
  createCalendarFeedController,
  EMPTY_CALENDAR_FEED_VIEW,
  IDLE_CALENDAR_AUTOLOAD_VIEW,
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

/** Итог догрузки: «ничего не спрашивали» плюс то, что важно тесту. */
function summary(overrides: Partial<CalendarAutoloadSummary> = {}): CalendarAutoloadSummary {
  return { requested: 0, applied: 0, failed: 0, discarded: 0, failure: null, ...overrides };
}

/** Порт догрузки с записанными вызовами и подменяемым итогом. */
function autoloadWith(result: CalendarAutoloadSummary | (() => Promise<CalendarAutoloadSummary>)) {
  const run = vi.fn(async () =>
    typeof result === 'function' ? result() : Promise.resolve(result),
  );
  const dispose = vi.fn();
  const autoload: CalendarAutoload = { run, dispose };

  return { autoload, run, dispose };
}

/** Отложенный сигнал: тесту нужно отпустить догрузку в выбранный момент. */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

describe('догрузка дат окна (CAP-5; AD-24, AD-36, AD-51)', () => {
  it('публикует локальные строки раньше первого запроса', async () => {
    let daysAtRequest = -1;
    let phaseAtRequest = '';

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => [entry()],
      autoload: {
        async run() {
          // Догрузка застаёт экран уже с прочитанной лентой: открытие не ждёт сеть.
          daysAtRequest = controller.getView().days.length;
          phaseAtRequest = controller.getView().phase;

          return summary();
        },
        dispose() {
          // Порт без состояния: тесту нужен только сам вызов.
        },
      },
    });

    await controller.open();

    expect(daysAtRequest).toBe(7);
    expect(phaseAtRequest).toBe('ready');
  });

  it('перечитывает проекцию после записи и показывает новые даты', async () => {
    let readCount = 0;

    const { autoload, run } = autoloadWith(summary({ requested: 1, applied: 1 }));

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => {
        readCount += 1;

        // Первое чтение — только то, что уже было локально; второе — после
        // записи окна в проекцию.
        return readCount === 1
          ? [entry({ noteId: 'A' })]
          : [entry({ noteId: 'A' }), entry({ localDate: '2026-12-03', noteId: 'B' })];
      },
      autoload,
    });

    await controller.open();

    expect(run).toHaveBeenCalledWith('2026-12-01', '2026-12-07');
    expect(readCount).toBe(2);

    const view = controller.getView();

    expect(view.days[2]?.notes.map((note) => note.noteId)).toEqual(['B']);
    expect(view.autoload).toEqual({ phase: 'ready', text: null });
  });

  it('показывает, что догрузка идёт, не убирая уже видимые дни', async () => {
    const started = deferred();
    const gate = deferred();

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => [entry()],
      autoload: {
        run: async () => {
          started.resolve();

          await gate.promise;

          return summary({ requested: 1, applied: 1 });
        },
        dispose() {
          // Порт без состояния.
        },
      },
    });

    const opening = controller.open();

    await started.promise;

    const inFlight = controller.getView();

    expect(inFlight.autoload).toEqual({
      phase: 'loading',
      text: COPY.calendar.autoloadLoading,
    });
    expect(inFlight.days).toHaveLength(7);
    expect(inFlight.days[0]?.notes).toHaveLength(1);

    gate.resolve();
    await opening;

    expect(controller.getView().autoload.phase).toBe('ready');
  });

  it('отказ сети не стирает дни и говорит об отсутствии сети', async () => {
    const { autoload } = autoloadWith(
      summary({ requested: 2, failed: 2, failure: 'offline' }),
    );

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => [entry()],
      autoload,
    });

    await controller.open();

    const view = controller.getView();

    expect(view.days[0]?.notes).toHaveLength(1);
    expect(view.autoload).toEqual({
      phase: 'error',
      text: COPY.calendar.autoloadOffline,
    });
  });

  it('прочий отказ — отдельный текст, а не «нет сети»', async () => {
    const { autoload } = autoloadWith(
      summary({ requested: 1, failed: 1, failure: 'forbidden' }),
    );

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => [],
      autoload,
    });

    await controller.open();

    expect(controller.getView().autoload).toEqual({
      phase: 'error',
      text: COPY.calendar.autoloadFailed,
    });
  });

  it('без записей не перечитывает проекцию и молчит об обновлении', async () => {
    const read = vi.fn(async () => [entry()]);
    const { autoload } = autoloadWith(summary({ requested: 2 }));

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read,
      autoload,
    });

    await controller.open();

    expect(read).toHaveBeenCalledTimes(1);
    expect(controller.getView().autoload).toEqual({ phase: 'ready', text: null });
  });

  it('не отдаёт итог догрузки проходу, который стартовал раньше', async () => {
    const enteredFirst = deferred();
    const enteredSecond = deferred();
    const gateFirst = deferred();
    const gateSecond = deferred();
    let call = 0;

    const run = vi.fn(async () => {
      call += 1;

      if (call === 1) {
        enteredFirst.resolve();

        await gateFirst.promise;

        return summary({ requested: 1, failed: 1, failure: 'offline' });
      }

      enteredSecond.resolve();

      await gateSecond.promise;

      return summary({ requested: 1, applied: 1 });
    });

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => [entry()],
      autoload: {
        run,
        dispose() {
          // Порт без состояния.
        },
      },
    });

    const opening = controller.open();

    await enteredFirst.promise;

    // Второй проход стартует, пока первый ещё в полёте (возврат с заметки).
    const reloading = controller.reload();

    await enteredSecond.promise;

    gateSecond.resolve();
    await reloading;

    // Первый проход завершается последним и не имеет права объявить «нет сети».
    gateFirst.resolve();
    await opening;

    expect(controller.getView().autoload).toEqual({ phase: 'ready', text: null });
  });

  it('без «сегодня» не спрашивает ничего', async () => {
    const { autoload, run } = autoloadWith(summary());

    const controller = createCalendarFeedController({
      today: () => null,
      read: async () => [],
      autoload,
    });

    await controller.open();

    expect(run).not.toHaveBeenCalled();
    expect(controller.getView().autoload).toEqual(IDLE_CALENDAR_AUTOLOAD_VIEW);
  });

  it('частичный отказ: записанное видно, отказ показан, дни не стёрты', async () => {
    let readCount = 0;

    const { autoload } = autoloadWith(
      summary({ requested: 2, applied: 1, failed: 1, failure: 'forbidden' }),
    );

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => {
        readCount += 1;

        return readCount === 1
          ? [entry({ noteId: 'A' })]
          : [entry({ noteId: 'A' }), entry({ localDate: '2026-12-04', noteId: 'B' })];
      },
      autoload,
    });

    await controller.open();

    const view = controller.getView();

    expect(readCount).toBe(2);
    expect(view.days[3]?.notes.map((note) => note.noteId)).toEqual(['B']);
    expect(view.days[0]?.notes).toHaveLength(1);
    expect(view.autoload).toEqual({ phase: 'error', text: COPY.calendar.autoloadFailed });
  });

  it('смена поколения не выдаётся за «обновили»', async () => {
    const read = vi.fn(async () => [entry()]);
    const { autoload } = autoloadWith(summary({ requested: 2, discarded: 2 }));

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read,
      autoload,
    });

    await controller.open();

    // Ответы отброшены, записей не было: ни «обновили», ни «нет сети» сказать
    // нельзя, поэтому состояние молчит, а прочитанные дни остаются.
    expect(controller.getView().autoload).toEqual(IDLE_CALENDAR_AUTOLOAD_VIEW);
    expect(controller.getView().days[0]?.notes).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('передаёт в догрузку строковые границы окна, в том числе через год', async () => {
    const { autoload, run } = autoloadWith(summary());

    const controller = createCalendarFeedController({
      today: () => '2026-12-30',
      read: async () => [],
      autoload,
    });

    await controller.open();

    expect(run).toHaveBeenCalledWith('2026-12-30', '2027-01-05');
    expect(controller.getView().days.map((day) => day.date)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
      '2027-01-04',
      '2027-01-05',
    ]);
  });

  it('освобождает догрузку вместе с контроллером', async () => {
    const { autoload, dispose } = autoloadWith(summary());

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => [],
      autoload,
    });

    await controller.open();
    controller.dispose();

    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('после dispose ответ догрузки не перечитывает проекцию', async () => {
    const started = deferred();
    const gate = deferred();
    const read = vi.fn(async () => [entry()]);

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read,
      autoload: {
        run: async () => {
          started.resolve();

          await gate.promise;

          return summary({ requested: 1, applied: 1 });
        },
        dispose() {
          // Порт без состояния.
        },
      },
    });

    const opening = controller.open();

    await started.promise;

    expect(read).toHaveBeenCalledTimes(1);

    controller.dispose();
    gate.resolve();
    await opening;

    // Ответ пришёл после освобождения: ни перечитывания, ни записи состояния.
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('без порта догрузки лента остаётся локальной', async () => {
    const { controller } = controllerWith([entry()]);

    await controller.open();

    expect(controller.getView().autoload).toEqual(IDLE_CALENDAR_AUTOLOAD_VIEW);
    expect(controller.getView().days).toHaveLength(7);
  });
});

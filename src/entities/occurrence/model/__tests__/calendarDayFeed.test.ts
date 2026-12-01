/**
 * Лента календаря: дни, строки, состояния и рост окна (CAP-2, CAP-3, CAP-5; AD-14,
 * AD-24, AD-36, AD-40, AD-51).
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
 * - отказ сети остаётся честным состоянием и не стирает дни;
 * - рост окна (CAP-3) идёт тем же порядком, догружает только добавленный участок,
 *   не теряет и не переставляет показанные дни, а перечитывание не сжимает окно.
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

/**
 * Контроллер поверх мутируемой проекции: `read` отдаёт строки за диапазон, а
 * догрузка записывает вызовы и итог. Так рост проверяется без SQLite и без сети.
 */
function growthController(
  initial: readonly CalendarNoteEntry[],
  detail: (from: string, to: string) => string | null = () => null,
) {
  const entries: CalendarNoteEntry[] = [...initial];
  const calls: string[][] = [];
  const read = vi.fn(async (from: string, to: string) =>
    entries.filter((item) => item.localDate >= from && item.localDate <= to),
  );
  const run = vi.fn(async (from: string, to: string) => {
    calls.push([from, to]);

    // Догрузка пишет в проекцию, как настоящее окно: экран увидит это только
    // после перечитывания, а не из ответа (AD-51).
    const added = detail(from, to);

    if (added !== null) {
      entries.push(entry({ localDate: added, noteId: 'FRESH' }));
    }

    return added === null ? summary({ requested: 1 }) : summary({ requested: 1, applied: 1 });
  });

  const controller = createCalendarFeedController({
    today: () => '2026-12-01',
    read,
    autoload: { run, dispose() {} },
  });

  return { controller, entries, read, run, calls };
}

describe('рост окна (CAP-3)', () => {
  it('добавляет неделю сверху: публикует новое окно, потом догружает участок', async () => {
    const read = vi.fn(async (from: string, _to: string) => [entry({ localDate: from })]);
    let daysAtRequest = -1;
    let windowAtRequest = '';

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read,
      autoload: {
        async run() {
          // Догрузка участка застаёт уже опубликованное выросшее окно: экран не
          // ждёт сеть, а дни добавленной недели уже видны.
          daysAtRequest = controller.getView().days.length;
          windowAtRequest = `${controller.getView().window?.from ?? ''}…${controller.getView().window?.to ?? ''}`;

          return summary({ requested: 1, applied: 0 });
        },
        dispose() {},
      },
    });

    await controller.open();
    await controller.grow('earlier');

    expect(daysAtRequest).toBe(14);
    expect(windowAtRequest).toBe('2026-11-24…2026-12-07');
    // Догрузка идёт по добавленному участку, а не по всему окну.
    expect(read).toHaveBeenLastCalledWith('2026-11-24', '2026-12-07');
  });

  it('передаёт в догрузку границы участка, а в чтение — всё новое окно', async () => {
    const { controller, calls, read } = growthController([entry()]);

    await controller.open();
    await controller.grow('earlier');

    expect(calls).toEqual([
      ['2026-12-01', '2026-12-07'],
      ['2026-11-24', '2026-11-30'],
    ]);
    expect(read).toHaveBeenCalledWith('2026-11-24', '2026-12-07');

    const view = controller.getView();

    expect(view.window).toEqual({ from: '2026-11-24', to: '2026-12-07' });
    expect(view.days.map((day) => day.date)).toEqual([
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
    ]);
  });

  it('добавляет неделю снизу и наполняет её перечитыванием, а не ответом', async () => {
    const { controller, calls } = growthController(
      [entry()],
      (_from, _to) => '2026-12-10',
    );

    await controller.open();
    await controller.grow('later');

    expect(calls.at(-1)).toEqual(['2026-12-08', '2026-12-14']);

    const view = controller.getView();

    expect(view.window).toEqual({ from: '2026-12-01', to: '2026-12-14' });
    expect(view.days).toHaveLength(14);
    // Строка пришла из проекции после перечитывания: догрузка её только записала.
    expect(view.days[9]?.notes.map((note) => note.noteId)).toEqual(['FRESH']);
    expect(view.autoload).toEqual({ phase: 'ready', text: null });
  });

  it('повторный рост не даёт дублей дат и не переставляет дни', async () => {
    const { controller } = growthController([entry({ noteId: 'A' })]);

    await controller.open();
    await controller.grow('earlier');
    await controller.grow('earlier');

    const twice = controller.getView().days.map((day) => day.date);

    // Два роста «раньше»: 7 стартовых + 7 + 7 = 21 подряд идущий день.
    expect(twice).toHaveLength(21);
    expect(new Set(twice).size).toBe(21);
    expect(twice).toEqual([...twice].sort());
    // Прежние дни остались на своих местах: 12-01 — пятнадцатый день окна
    // (индекс 14), и единственная строка прежней проекции стоит в нём.
    expect(twice[14]).toBe('2026-12-01');
    expect(controller.getView().days[14]?.notes.map((note) => note.noteId)).toEqual(['A']);

    await controller.grow('later');

    const full = controller.getView().days.map((day) => day.date);

    expect(full).toHaveLength(28);
    expect(new Set(full).size).toBe(28);
    expect(full).toEqual([...full].sort());
    expect(full[0]).toBe(twice[0]);
  });

  it('добавленная неделя без заметок остаётся видимой', async () => {
    const { controller } = growthController([]);

    await controller.open();
    await controller.grow('earlier');

    const added = controller.getView().days.slice(0, 7);

    expect(added).toHaveLength(7);
    expect(added.every((day) => day.notes.length === 0)).toBe(true);
    expect(added.map((day) => day.date)).toEqual([
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
    ]);
  });

  it('отказ сети на участке не убирает показанные дни', async () => {
    const read = vi.fn(async () => [entry()]);
    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read,
      autoload: {
        async run() {
          return summary({ requested: 2, failed: 2, failure: 'offline' });
        },
        dispose() {},
      },
    });

    await controller.open();
    await controller.grow('earlier');

    const view = controller.getView();

    expect(view.days).toHaveLength(14);
    expect(view.autoload).toEqual({ phase: 'error', text: COPY.calendar.autoloadOffline });
    expect(view.autoload.phase === 'error').toBe(true);
  });

  it('отказ чтения после роста оставляет прежние дни и говорит об отказе', async () => {
    let fail = false;
    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read: async () => {
        if (fail) throw new Error('disk');

        return [entry()];
      },
      autoload: {
        async run() {
          return summary({ requested: 1 });
        },
        dispose() {},
      },
    });

    await controller.open();
    fail = true;
    await controller.grow('earlier');

    const view = controller.getView();

    expect(view.window).toEqual({ from: '2026-11-24', to: '2026-12-07' });
    expect(view.days).toHaveLength(7);
    expect(view.phase).toBe('error');
    expect(view.errorText).not.toBeNull();

    // Повтор перечитывает то же выросшее окно: отказ не откатывает рост.
    fail = false;
    await controller.reload();

    expect(controller.getView().days).toHaveLength(14);
    expect(controller.getView().phase).toBe('ready');
  });

  it('перечитывание не сжимает выросшее окно', async () => {
    const { controller, calls, read } = growthController([entry()]);

    await controller.open();
    await controller.grow('earlier');

    read.mockClear();
    calls.length = 0;

    await controller.reload();

    // Возврат с заметки перечитывает то, что видно, а не откатывает неделю.
    expect(read).toHaveBeenCalledWith('2026-11-24', '2026-12-07');
    expect(calls).toEqual([['2026-11-24', '2026-12-07']]);
    expect(controller.getView().days).toHaveLength(14);
  });

  it('схлопывает две даты одной заметки в добавленном дне', async () => {
    const { controller } = growthController([
      entry({ localDate: '2026-11-25', noteId: 'A' }),
      entry({ localDate: '2026-11-25', noteId: 'A', status: 'SKIPPED' }),
    ]);

    await controller.open();
    await controller.grow('earlier');

    expect(controller.getView().days[1]?.notes.map((note) => note.noteId)).toEqual(['A']);
  });

  it('пересечение роста и перечитывания не теряет дни и не дублирует их', async () => {
    /** Отложенное чтение: тесту нужно отпустить оба прохода в выбранном порядке. */
    const gates: (() => void)[] = [];
    const read = vi.fn(
      (from: string, _to: string) =>
        new Promise<CalendarNoteEntry[]>((done) => {
          gates.push(() => done([entry({ localDate: from })]));
        }),
    );
    const run = vi.fn(async () => summary({ requested: 1, applied: 0 }));

    const controller = createCalendarFeedController({
      today: () => '2026-12-01',
      read,
      autoload: { run, dispose() {} },
    });

    const opening = controller.open();

    // Первое чтение отпускается сразу: окно и дни на экране.
    gates.shift()?.();
    await opening;

    // Рост и возврат с заметки идут одновременно: второй проход старше и его
    // окно — уже выросшее, поэтому сжатия до семи дней быть не должно.
    const growing = controller.grow('earlier');
    const reloading = controller.reload();

    // Отпускаем чтения в порядке старта; итог старшего прохода и виден.
    while (gates.length > 0) {
      gates.shift()?.();
      await Promise.resolve();
    }

    await Promise.all([growing, reloading]);

    const view = controller.getView();
    const dates = view.days.map((day) => day.date);

    expect(view.window).toEqual({ from: '2026-11-24', to: '2026-12-07' });
    expect(dates).toHaveLength(14);
    expect(new Set(dates).size).toBe(14);
  });

  it('без окна и без порта догрузки рост безопасен', async () => {
    const { controller, read } = controllerWith([entry()], null);

    await controller.open();

    expect(controller.getView().window).toBeNull();

    await controller.grow('earlier');

    // Даты нет — растить нечего: ни чтения, ни дней.
    expect(read).not.toHaveBeenCalled();
    expect(controller.getView().days).toEqual([]);
    expect(controller.getView().window).toBeNull();

    const local = controllerWith([entry()]).controller;

    await local.open();
    await local.grow('later');

    // Порт догрузки необязателен: рост всё равно работает на локальном чтении.
    expect(local.getView().days).toHaveLength(14);
  });
});

/**
 * Автодогрузка дат видимого окна (CAP-5; AD-14, AD-24, AD-30, AD-36, AD-51, AD-54).
 *
 * Доказывается на чистом контроллере с подменёнными портами и на сборке с
 * настоящими: настоящая SQLite, настоящая транзакционная функция движка и
 * подменённый транспорт. Ни одного запроса в сеть тест не делает (NFR2).
 *
 * Что проверяется:
 * - один запрос на заметку, дедупликация по `noteId` и порядок `noteId`;
 * - параллельность не выше `resolveConcurrency()`, своего числа нет;
 * - счётчики и причина отказа: `offline` важнее прочих причин (AD-39 — без
 *   содержимого, без идентификаторов дат);
 * - смена поколения сессии останавливает фан-аут, а ответы прежнего прохода не
 *   учитываются (AD-36);
 * - `GET /notes/{noteId}/occurrences` уходит с границами окна, `items` пишутся в
 *   проекцию, а читаются из неё (AD-51).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HttpTransport, Occurrence } from '@/shared/api';
import { resetFenceForTests, resolveConcurrency } from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';
import { listCalendarRange } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  createAppCalendarAutoload,
  createCalendarAutoload,
  EMPTY_CALENDAR_AUTOLOAD_SUMMARY,
  type CalendarAutoloadPorts,
  type CalendarAutoloadSummary,
  type CalendarAutoloadTarget,
} from '../calendarAutoload';
import type { OccurrenceWindowOutcome } from '../occurrenceWindow';

const WINDOW = { from: '2026-12-01', to: '2026-12-07' } as const;
const WORKSPACE_ID = '01JWORKSPACE0000000000000A';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
  resetFenceForTests();
});

function applied(note: number): OccurrenceWindowOutcome {
  return { kind: 'applied', received: note, applied: note, ignored: 0, fenced: 0, failure: null };
}

/** Отложенный сигнал: тесту нужно отпустить запрос в выбранный момент. */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

function failed(failure: OccurrenceWindowOutcome['failure']): OccurrenceWindowOutcome {
  return { kind: 'failed', received: 0, applied: 0, ignored: 0, fenced: 0, failure };
}

interface Harness {
  readonly autoload: ReturnType<typeof createCalendarAutoload>;
  readonly calls: string[];
  readonly readTargets: ReturnType<typeof vi.fn>;
  readonly loadNote: ReturnType<typeof vi.fn>;
}

/** Контроллер с портами, которые записывают вызовы и отдают заданные итоги. */
function harness(
  options: {
    readonly targets?: readonly CalendarAutoloadTarget[];
    readonly outcomes?: (noteId: string) => Promise<OccurrenceWindowOutcome>;
    readonly getEpoch?: () => number;
    readonly failTargets?: boolean;
  } = {},
): Harness {
  const calls: string[] = [];
  const targets = options.targets ?? [{ noteId: 'A' }, { noteId: 'B' }];
  const readTargets = vi.fn(async () => {
    if (options.failTargets === true) {
      throw new Error('disk');
    }

    return targets;
  });
  const loadNote = vi.fn(async (noteId: string) => {
    calls.push(noteId);

    return options.outcomes === undefined ? applied(1) : options.outcomes(noteId);
  });

  const ports: CalendarAutoloadPorts = {
    readTargets,
    loadNote,
    getEpoch: options.getEpoch ?? (() => 1),
  };

  return { autoload: createCalendarAutoload(ports), calls, readTargets, loadNote };
}

describe('контроллер автодогрузки (CAP-5)', () => {
  it('спрашивает каждую заметку один раз и отдаёт счётчики', async () => {
    const { autoload, readTargets, loadNote } = harness({
      targets: [{ noteId: 'B' }, { noteId: 'A' }, { noteId: 'A' }],
    });

    const summary = await autoload.run(WINDOW.from, WINDOW.to);

    expect(readTargets).toHaveBeenCalledWith(WINDOW.from, WINDOW.to);
    expect(loadNote.mock.calls.map((call) => call[0])).toEqual(['B', 'A']);
    expect(loadNote).toHaveBeenCalledTimes(2);
    expect(loadNote).toHaveBeenCalledWith('B', WINDOW.from, WINDOW.to);
    expect(summary).toEqual({ ...EMPTY_CALENDAR_AUTOLOAD_SUMMARY, requested: 2, applied: 2 });
  });

  it('не поднимает параллельность выше существующего предела', async () => {
    const targets = Array.from({ length: 6 }, (_, index) => ({ noteId: `note-${index}` }));
    let inFlight = 0;
    let peak = 0;

    const { autoload } = harness({
      targets,
      outcomes: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);

        await new Promise((resolve) => setTimeout(resolve, 1));

        inFlight -= 1;

        return applied(1);
      },
    });

    await autoload.run(WINDOW.from, WINDOW.to);

    expect(peak).toBe(Math.min(resolveConcurrency(undefined), targets.length));
    expect(peak).toBeLessThanOrEqual(resolveConcurrency(undefined));
  });

  it('считает отказы и ставит «нет сети» выше прочих причин', async () => {
    const { autoload } = harness({
      targets: [{ noteId: 'A' }, { noteId: 'B' }, { noteId: 'C' }],
      outcomes: async (noteId) => {
        if (noteId === 'A') return failed('forbidden');
        if (noteId === 'B') return failed('offline');

        return applied(2);
      },
    });

    const summary = await autoload.run(WINDOW.from, WINDOW.to);

    expect(summary.failed).toBe(2);
    expect(summary.applied).toBe(1);
    expect(summary.failure).toBe('offline');
  });

  it('не перечитывает то, что не записалось', async () => {
    const { autoload } = harness({
      targets: [{ noteId: 'A' }, { noteId: 'B' }],
      outcomes: async (noteId) =>
        noteId === 'A'
          ? { kind: 'applied', received: 3, applied: 0, ignored: 3, fenced: 0, failure: null }
          : { kind: 'applied', received: 0, applied: 0, ignored: 0, fenced: 0, failure: null },
    });

    const summary = await autoload.run(WINDOW.from, WINDOW.to);

    // Запросы прошли, но строк не записано: повторное чтение проекции не нужно.
    expect(summary).toEqual({ ...EMPTY_CALENDAR_AUTOLOAD_SUMMARY, requested: 2 });
  });

  it('пустой список целей — ни одного запроса', async () => {
    const { autoload, loadNote } = harness({ targets: [] });

    const summary = await autoload.run(WINDOW.from, WINDOW.to);

    expect(summary).toEqual(EMPTY_CALENDAR_AUTOLOAD_SUMMARY);
    expect(loadNote).not.toHaveBeenCalled();
  });

  it('отказ чтения целей — честный отказ, а не пустой список', async () => {
    const { autoload } = harness({ failTargets: true });

    const summary = await autoload.run(WINDOW.from, WINDOW.to);

    expect(summary.failure).toBe('unknown');
    expect(summary.requested).toBe(0);
  });

  it('падение загрузки одной заметки не роняет проход', async () => {
    const { autoload } = harness({
      targets: [{ noteId: 'A' }, { noteId: 'B' }],
      outcomes: async (noteId) => {
        if (noteId === 'A') {
          throw new Error('boom');
        }

        return applied(1);
      },
    });

    const summary = await autoload.run(WINDOW.from, WINDOW.to);

    expect(summary.requested).toBe(2);
    expect(summary.failed).toBe(1);
    expect(summary.applied).toBe(1);
    expect(summary.failure).toBe('unknown');
  });

  it('смена поколения сессии останавливает запросы, а ответы не применяются', async () => {
    let epoch = 1;
    const targets = Array.from({ length: 4 }, (_, index) => ({ noteId: `note-${index}` }));

    const { autoload, calls } = harness({
      targets,
      getEpoch: () => epoch,
      outcomes: async () => {
        // Окно проверяет поколение до применения: ответ, приехавший после
        // `signOut`, приходит сюда как отброшенный (AD-36).
        epoch = 2;

        return { kind: 'discarded', received: 1, applied: 0, ignored: 0, fenced: 0, failure: null };
      },
    });

    const summary = await autoload.run(WINDOW.from, WINDOW.to);

    expect(calls.length).toBeLessThan(4);
    expect(summary.discarded).toBeGreaterThan(0);
    expect(summary.applied).toBe(0);
  });

  it('новый проход отменяет прежний: его ответы не учитываются', async () => {
    const targets = [{ noteId: 'A' }, { noteId: 'B' }];
    const entered = deferred();
    const gate = deferred();
    let run = 0;

    const autoload = createCalendarAutoload({
      readTargets: async () => targets,
      loadNote: async () => {
        run += 1;

        if (run === 1) {
          entered.resolve();

          await gate.promise;
        }

        return applied(1);
      },
      getEpoch: () => 1,
    });

    const first = autoload.run(WINDOW.from, WINDOW.to);

    // Первая загрузка в полёте: отпустим её после того, как стартует новый проход.
    await entered.promise;

    const second = autoload.run(WINDOW.from, WINDOW.to);

    gate.resolve();

    const [firstSummary, secondSummary] = await Promise.all([first, second]);

    expect(firstSummary.applied).toBe(0);
    expect(secondSummary.applied).toBe(2);
  });

  it('dispose отменяет проход и больше не читает цели', async () => {
    const gate = deferred();
    const autoload = createCalendarAutoload({
      readTargets: async () => [{ noteId: 'A' }, { noteId: 'B' }],
      loadNote: async () => {
        await gate.promise;

        return applied(1);
      },
      getEpoch: () => 1,
    });

    const pending = autoload.run(WINDOW.from, WINDOW.to);

    autoload.dispose();
    gate.resolve();

    const summary = await pending;

    expect(summary.applied).toBe(0);
    expect((await autoload.run(WINDOW.from, WINDOW.to))).toEqual(
      EMPTY_CALENDAR_AUTOLOAD_SUMMARY,
    );
  });
});

/** Заметка в проекции: по ней движок выводит workspace для fence. */
async function insertNote(database: Db, noteId: string, lifecycle = 'READY'): Promise<void> {
  await database.driver.run(
    `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      noteId,
      WORKSPACE_ID,
      noteId,
      'NOTE',
      lifecycle,
      1,
      1,
      JSON.stringify({ id: noteId, type: 'NOTE' }),
      '2026-12-01T00:00:00.000Z',
    ],
  );
}

/** Расписание заметки: правило повторения здесь строка, его никто не читает. */
async function insertSchedule(
  database: Db,
  noteId: string,
  options: { readonly recurrence?: string | null; readonly startDate?: string } = {},
): Promise<void> {
  await database.driver.run(
    `INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      `01JSCHEDULE-${noteId}`,
      noteId,
      1,
      options.startDate ?? '2026-11-01',
      'Europe/Warsaw',
      options.recurrence === undefined
        ? JSON.stringify({ frequency: 'WEEKLY', interval: 1, weekdays: ['MO'] })
        : options.recurrence,
    ],
  );
}

/** Occurrence в форме контракта: `id` собран сервером, не клиентом (AD-14). */
function occurrence(noteId: string, localDate: string): Occurrence {
  return {
    id: `occ:v1:${noteId}:1:${localDate}`,
    noteId,
    scheduleId: `01JSCHEDULE-${noteId}`,
    noteType: 'TEXT',
    scheduleKind: 'RECURRING',
    localDate,
    status: 'ACTIVE',
    version: 1,
  };
}

/** Транспорт, объявленный тестом: один ответ на заметку и запись URL. */
function scriptedTransport(
  respond: (url: string) => readonly Occurrence[],
): { readonly requests: string[]; readonly transport: HttpTransport } {
  const requests: string[] = [];

  return {
    requests,
    transport: {
      async request(request) {
        requests.push(request.url);

        const noteId = /notes\/([^/]+)\/occurrences/.exec(request.url)?.[1] ?? '';

        return { status: 200, headers: {}, text: JSON.stringify({ items: respond(noteId) }) };
      },
    },
  };
}

describe('автодогрузка с настоящими портами (CAP-5; AD-51)', () => {
  it('делает один GET на заметку за окно и пишет даты в проекцию', async () => {
    db = await openTestDatabase();
    const database = db;

    await insertNote(database, 'note-a');
    await insertNote(database, 'note-b');
    await insertSchedule(database, 'note-a', { startDate: '2026-11-01' });
    await insertSchedule(database, 'note-b', {
      startDate: '2026-12-03',
      recurrence: null,
    });

    const { requests, transport } = scriptedTransport((noteId) => [
      occurrence(noteId, noteId === 'note-a' ? '2026-12-01' : '2026-12-03'),
    ]);

    const autoload = createAppCalendarAutoload({
      auth: {
        getAccessToken: () => 'access-1',
        refreshAccess: async () => undefined,
        getEpoch: () => 1,
      },
      openDatabase: async () => ({ driver: database.driver }),
      transport,
      apiOrigin: 'https://api.test/v1',
    apiV2Origin: 'https://api.test/v2',
    });

    const summary = await autoload.run(WINDOW.from, WINDOW.to);

    expect(summary).toEqual({ ...EMPTY_CALENDAR_AUTOLOAD_SUMMARY, requested: 2, applied: 2 });
    expect(requests).toHaveLength(2);
    expect(requests).toContain(
      `https://api.test/v2/notes/note-a/occurrences?from=${WINDOW.from}&to=${WINDOW.to}`,
    );

    // Даты видны не из ответа, а из проекции (AD-51).
    const entries = await listCalendarRange(database.driver, WINDOW.from, WINDOW.to);

    expect(entries.map((entry) => `${entry.noteId} ${entry.localDate}`)).toEqual([
      'note-a 2026-12-01',
      'note-b 2026-12-03',
    ]);

    autoload.dispose();

    // После dispose ответов больше нет, а в сеть никто не идёт.
    expect(await autoload.run(WINDOW.from, WINDOW.to)).toEqual(
      EMPTY_CALENDAR_AUTOLOAD_SUMMARY,
    );
    expect(requests).toHaveLength(2);
  });

  it('не спрашивает заметку, чьё расписание не пересекает окно', async () => {
    db = await openTestDatabase();
    const database = db;

    await insertNote(database, 'note-past');
    await insertNote(database, 'note-tomb', 'TOMBSTONED');
    // Одноразовое расписание в прошлом и удалённая заметка в окне.
    await insertSchedule(database, 'note-past', { startDate: '2026-09-01', recurrence: null });
    await insertSchedule(database, 'note-tomb', { startDate: '2026-12-02', recurrence: null });

    const { requests, transport } = scriptedTransport((noteId) => [occurrence(noteId, '2026-12-02')]);

    const autoload = createAppCalendarAutoload({
      auth: {
        getAccessToken: () => 'access-1',
        refreshAccess: async () => undefined,
        getEpoch: () => 1,
      },
      openDatabase: async () => ({ driver: database.driver }),
      transport,
      apiOrigin: 'https://api.test/v1',
    apiV2Origin: 'https://api.test/v2',
    });

    const summary: CalendarAutoloadSummary = await autoload.run(WINDOW.from, WINDOW.to);

    expect(summary.requested).toBe(0);
    expect(requests).toEqual([]);
  });
});

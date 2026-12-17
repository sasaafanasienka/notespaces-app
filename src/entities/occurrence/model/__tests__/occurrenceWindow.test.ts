/**
 * Окно occurrence (E7-S6, AC2, AC3; AD-24, AD-30, AD-36, AD-51).
 *
 * Окно проверяется на настоящей SQLite и настоящей транзакционной функции
 * движка: `applyOccurrenceUpsertsInTransaction` — тот же путь записи, что у
 * страницы pull. Сеть подменена портом `fetch`, поэтому тест не выходит в сеть
 * (NFR2).
 *
 * Что доказывается:
 * - `items` пишутся одной транзакцией, `version`-guard работает, повторная
 *   доставка не даёт второго эффекта;
 * - `404` — «даты недоступны», а не офлайн, и строки не стираются; сеть —
 *   `offline`; неизвестный enum — `unsupported` без записи; тело вне контракта —
 *   `invalid-page`;
 * - ответ, пришедший после смены поколения сессии, не применяется вовсе;
 * - отозванный workspace не получает строк;
 * - кеша нет: второе обновление снова идёт в `fetch`.
 *
 * В утверждениях нет содержимого: только даты-строки, версии и счётчики (AD-39).
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Occurrence } from '@/shared/api';
import { ApiError, createApiClient, type HttpTransport } from '@/shared/api';
import { fenceWorkspace, resetFenceForTests } from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';
import { applyOccurrenceUpsertsInTransaction } from '@/shared/lib/sync';
import { openTestDatabase } from '@/test/database';

import {
  createAppOccurrenceWindow,
  createOccurrenceWindow,
  IDLE_OCCURRENCE_WINDOW,
  type OccurrenceWindowOutcome,
  type OccurrenceWindowPorts,
  type OccurrenceWindowState,
} from '../occurrenceWindow';
import { createAppNoteOccurrencesController } from '../useNoteOccurrences';

const NOTE_ID = '01JNOTE-OCCURRENCE';
const OTHER_NOTE_ID = '01JNOTE-OCCURRENCE-OTHER';
const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const SCHEDULE_ID = '01JSCHEDULE00000000000000A';
const RANGE = { from: '2026-10-01', to: '2026-10-31' } as const;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
  resetFenceForTests();
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Заметка в проекции: по ней окно выводит workspace для fence. */
async function insertNote(
  database: Db,
  noteId: string = NOTE_ID,
  workspaceId: string = WORKSPACE_ID,
): Promise<void> {
  await database.driver.run(
    `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      noteId,
      workspaceId,
      null,
      'CHECKLIST',
      'READY',
      1,
      1,
      JSON.stringify({ id: noteId, type: 'CHECKLIST' }),
      '2026-11-15T00:00:00.000Z',
    ],
  );
}

/** Occurrence в форме контракта: `id` собран сервером, не клиентом (AD-14). */
function occurrence(localDate: string, options: Partial<Occurrence> = {}): Occurrence {
  return {
    id: `occ:v1:${SCHEDULE_ID}:1:${localDate}`,
    noteId: NOTE_ID,
    scheduleId: SCHEDULE_ID,
    noteType: 'CHECKLIST',
    scheduleKind: 'RECURRING',
    localDate,
    status: 'ACTIVE',
    checklistState: {},
    version: 1,
    ...options,
  };
}

async function readDates(database: Db): Promise<string[]> {
  const rows = await database.driver.getAll<{ local_date: string }>(
    'SELECT local_date FROM occurrences WHERE note_id = ? ORDER BY local_date ASC, id ASC',
    [NOTE_ID],
  );

  return rows.map((row) => row.local_date);
}

/** Окно с настоящей записью и подменённым запросом. */
function makeWindow(
  database: Db,
  fetch: () => Promise<readonly unknown[]>,
  options: {
    readonly epochs?: readonly number[];
    readonly apply?: OccurrenceWindowPorts['apply'];
  } = {},
) {
  const calls = { fetch: 0 };
  const epochs = options.epochs ?? [7];
  let epochCalls = 0;

  const window = createOccurrenceWindow({
    fetch: async () => {
      calls.fetch += 1;

      return fetch();
    },
    apply:
      options.apply ??
      ((payload) =>
        applyOccurrenceUpsertsInTransaction(database.driver, payload)),
    // Поколение читается дважды за обновление: до запроса и перед применением.
    // Второе чтение возвращает следующее значение сценария — так проверяется
    // смена `epoch`, пока ответ ехал.
    getEpoch: () => {
      const value = epochs[Math.min(epochCalls, epochs.length - 1)] ?? 7;

      epochCalls += 1;

      return value;
    },
  });

  return { window, calls };
}

function stateOf(window: { getState(): OccurrenceWindowState }): OccurrenceWindowState {
  return window.getState();
}

function countersOf(outcome: OccurrenceWindowOutcome) {
  return {
    kind: outcome.kind,
    received: outcome.received,
    applied: outcome.applied,
    ignored: outcome.ignored,
    fenced: outcome.fenced,
    failure: outcome.failure,
  };
}

describe('окно пишет проекцию той же функцией (AC2)', () => {
  it('применяет items одной транзакцией и сообщает счётчики', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const { window } = makeWindow(database, async () => [
      occurrence('2026-10-01'),
      occurrence('2026-10-08'),
    ]);

    const outcome = await window.load(NOTE_ID, RANGE);

    expect(countersOf(outcome)).toEqual({
      kind: 'applied',
      received: 2,
      applied: 2,
      ignored: 0,
      fenced: 0,
      failure: null,
    });
    expect(await readDates(database)).toEqual(['2026-10-01', '2026-10-08']);
    expect(stateOf(window)).toEqual({ phase: 'ready', failure: null });
  });

  it('не перетирает более новую версию и не даёт второго эффекта на повторе', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const stale = occurrence('2026-10-01', { version: 1 });
    const first = makeWindow(database, async () => [occurrence('2026-10-01', { version: 3 })]);

    await first.window.load(NOTE_ID, RANGE);

    const second = makeWindow(database, async () => [stale]);
    const outcome = await second.window.load(NOTE_ID, RANGE);

    expect(outcome.kind).toBe('applied');
    expect(outcome.applied).toBe(0);
    expect(outcome.ignored).toBe(1);

    const rows = await database.driver.getAll<{ version: number }>(
      'SELECT version FROM occurrences WHERE note_id = ?',
      [NOTE_ID],
    );

    expect(rows[0]?.version).toBe(3);
  });

  it('не кеширует ответ: второе обновление снова идёт в сеть', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const { window, calls } = makeWindow(database, async () => [occurrence('2026-10-01')]);

    await window.load(NOTE_ID, RANGE);
    await window.load(NOTE_ID, RANGE);

    expect(calls.fetch).toBe(2);
  });
});

describe('отказы окна (AC2)', () => {
  it('404 — «даты недоступны» и строки не стираются', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const first = makeWindow(database, async () => [occurrence('2026-10-01')]);

    await first.window.load(NOTE_ID, RANGE);

    const failing = makeWindow(database, async () => {
      throw ApiError.problem({ code: 'NOT_FOUND', status: 404, traceId: 'trace-1' });
    });
    const outcome = await failing.window.load(NOTE_ID, RANGE);

    expect(countersOf(outcome).kind).toBe('failed');
    expect(countersOf(outcome).failure).toBe('not-found');
    expect(stateOf(failing.window)).toEqual({ phase: 'error', failure: 'not-found' });
    // Окно не владелец: то, что уже лежит в проекции, остаётся.
    expect(await readDates(database)).toEqual(['2026-10-01']);
  });

  it('сеть — состояние офлайна, а не «дат нет»', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const { window } = makeWindow(database, async () => {
      throw ApiError.network();
    });

    const outcome = await window.load(NOTE_ID, RANGE);

    expect(outcome.failure).toBe('offline');
    expect(stateOf(window)).toEqual({ phase: 'error', failure: 'offline' });
  });

  it('тело вне контракта — invalid-page', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const { window } = makeWindow(database, async () => {
      throw ApiError.invalidResponse(200, 'INVALID_OCCURRENCE_PAGE: items do not match Occurrence');
    });

    expect((await window.load(NOTE_ID, RANGE)).failure).toBe('invalid-page');
  });

  it('неизвестный enum — unsupported, и не пишется ни один элемент', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const { window } = makeWindow(database, async () => [
      occurrence('2026-10-01'),
      occurrence('2026-10-08', {
        status: 'UNKNOWN_STATUS' as unknown as Occurrence['status'],
      }),
    ]);

    const outcome = await window.load(NOTE_ID, RANGE);

    expect(outcome.kind).toBe('failed');
    expect(outcome.failure).toBe('unsupported');
    // Ответ применяется целиком или никак (AD-25).
    expect(await readDates(database)).toEqual([]);
  });

  it('строка чужой заметки в ответе — unsupported без записи', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const { window } = makeWindow(database, async () => [
      occurrence('2026-10-01', { noteId: OTHER_NOTE_ID }),
    ]);

    expect((await window.load(NOTE_ID, RANGE)).failure).toBe('unsupported');
    expect(await readDates(database)).toEqual([]);
  });
});

describe('гейты: поколение сессии и fence (AC3)', () => {
  it('ответ после смены epoch не применяется и состояние не меняется', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const { window } = makeWindow(database, async () => [occurrence('2026-10-01')], {
      // Первое чтение — 7 (до запроса), второе — 8 (после ответа): сессия ушла.
      epochs: [7, 8],
    });

    const outcome = await window.load(NOTE_ID, RANGE);

    expect(countersOf(outcome)).toEqual({
      kind: 'discarded',
      received: 1,
      applied: 0,
      ignored: 0,
      fenced: 0,
      failure: null,
    });
    expect(await readDates(database)).toEqual([]);
    expect(stateOf(window)).toEqual(IDLE_OCCURRENCE_WINDOW);
  });

  it('отозванный workspace не получает строк', async () => {
    const database = await openDatabase();
    await insertNote(database);
    fenceWorkspace(WORKSPACE_ID);

    const { window } = makeWindow(database, async () => [
      occurrence('2026-10-01'),
      occurrence('2026-10-02'),
    ]);

    const outcome = await window.load(NOTE_ID, RANGE);

    expect(outcome.kind).toBe('applied');
    expect(outcome.fenced).toBe(2);
    expect(outcome.applied).toBe(0);
    expect(await readDates(database)).toEqual([]);
  });

  it('заметка другого workspace не мешает записи своей', async () => {
    const database = await openDatabase();
    await insertNote(database, NOTE_ID, WORKSPACE_ID);
    fenceWorkspace('01JWORKSPACE0000000000000B');

    const { window } = makeWindow(database, async () => [occurrence('2026-10-01')]);

    expect((await window.load(NOTE_ID, RANGE)).applied).toBe(1);
  });
});

/**
 * Транспорт, объявленный тестом.
 *
 * Свой, а не `FakeTransport` из `shared/api/__tests__`: импорт тестового
 * помощника чужого среза — обход его публичного API (`fsd/no-public-api-sidestep`,
 * проверено `npx steiger ./src`). Здесь нужен ровно один ответ и запись URL.
 */
function scriptedTransport(
  status: number,
  body: string,
): { readonly requests: Array<{ readonly method: string; readonly url: string }>; readonly transport: HttpTransport } {
  const requests: Array<{ readonly method: string; readonly url: string }> = [];

  return {
    requests,
    transport: {
      async request(request) {
        requests.push({ method: request.method, url: request.url });

        return { status, headers: {}, text: body };
      },
    },
  };
}

function apiClientFor(transport: HttpTransport) {
  return createApiClient({
    transport,
    apiOrigin: 'https://api.test/v1',
    apiV2Origin: 'https://api.test/v2',
    getAccessToken: () => 'access-1',
  });
}

describe('окно с настоящим клиентом (AC2, AC3)', () => {
  it('делает ровно один GET с from/to и пишет через движок в SQLite', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const { requests, transport } = scriptedTransport(
      200,
      JSON.stringify({ items: [occurrence('2026-10-05')] }),
    );
    const window = createAppOccurrenceWindow({
      driver: database.driver,
      client: apiClientFor(transport),
      getEpoch: () => 1,
    });

    const outcome = await window.load(NOTE_ID, RANGE);

    expect(outcome.kind).toBe('applied');
    expect(outcome.applied).toBe(1);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe('GET');
    expect(requests[0]?.url).toBe(
      `https://api.test/v2/notes/${NOTE_ID}/occurrences?from=2026-10-01&to=2026-10-31`,
    );
    expect(await readDates(database)).toEqual(['2026-10-05']);
  });

  it('экран открывается без запроса, а даты появляются после явного диапазона', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const { requests, transport } = scriptedTransport(
      200,
      JSON.stringify({ items: [occurrence('2026-10-05')] }),
    );
    const controller = createAppNoteOccurrencesController({
      noteId: NOTE_ID,
      auth: {
        getAccessToken: () => 'access-1',
        refreshAccess: async () => undefined,
        getEpoch: () => 1,
      },
      timezone: 'Europe/Warsaw',
      hasSchedule: true,
      openDatabase: async () => ({ driver: database.driver }),
      client: apiClientFor(transport),
      now: () => Date.UTC(2026, 9, 5, 12, 0, 0),
    });

    await controller.open();

    // Ни одного запроса при открытии: в проекции ещё нет дат, диапазон пуст.
    expect(requests).toHaveLength(0);
    expect(controller.getView().calendar.kind).toBe('calendar-empty');
    expect(controller.getView().calendar.rangeReady).toBe(false);

    await controller.setRange(RANGE);

    expect(requests).toHaveLength(1);
    expect(await readDates(database)).toEqual(['2026-10-05']);

    const view = controller.getView();

    expect(view.calendar.kind).toBe('calendar');
    expect(view.calendar.today).toBe('2026-10-05');
    expect(view.calendar.rows[0]?.isToday).toBe(true);
  });
});

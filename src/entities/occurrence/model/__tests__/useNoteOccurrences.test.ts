/**
 * Контроллер календаря occurrence (E7-S6, AC3, AC5, AC6; AD-24, AD-40, AD-41,
 * AD-51).
 *
 * Доказывается без React, без базы и без сети — порты подменены:
 * - при открытии читается **только** SQLite: диапазон берётся из сохранённых строк,
 *   `load` (сеть) не вызывается вовсе;
 * - окно не блокирует экран: строки опубликованы до ответа сети, состояние окна
 *   при этом `loading`;
 * - после успешной записи строки перечитываются из SQLite (ответ окна в UI не
 *   отдаётся);
 * - отказ окна не стирает строки, отказ чтения — тоже;
 * - неготовый диапазон не порождает запроса.
 */

import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';
import type { OccurrenceRecord } from '@/shared/lib/storage';
import type { EntitySyncState, OccurrenceIntent } from '@/shared/lib/sync';

import type { OccurrenceRange } from '../occurrenceRange';
import type {
  OccurrenceWindowOutcome,
  OccurrenceWindowState,
} from '../occurrenceWindow';
import {
  createNoteOccurrencesController,
  type NoteOccurrencesControllerDeps,
} from '../useNoteOccurrences';

const RANGE: OccurrenceRange = { from: '2026-10-01', to: '2026-10-31' };
const NOTE_ID = '01JNOTE-OCCURRENCE';
const SCHEDULE_ID = '01JSCHEDULE00000000000000A';

function record(localDate: string, status = 'ACTIVE'): OccurrenceRecord {
  return {
    id: `occ:v1:${SCHEDULE_ID}:1:${localDate}`,
    noteId: NOTE_ID,
    scheduleId: SCHEDULE_ID,
    noteType: 'CHECKLIST',
    scheduleKind: 'RECURRING',
    localDate,
    status,
    checklistState: {},
    version: 1,
  };
}

const APPLIED: {
  readonly state: OccurrenceWindowState;
  readonly outcome: OccurrenceWindowOutcome;
} = {
  state: { phase: 'ready', failure: null },
  outcome: { kind: 'applied', received: 1, applied: 1, ignored: 0, fenced: 0, failure: null },
};

function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve(value: T): void;
} {
  let release: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    release = resolve;
  });

  return { promise, resolve: release };
}

interface Harness {
  readonly loads: OccurrenceRange[];
  readonly reads: OccurrenceRange[];
  readonly controller: ReturnType<typeof createNoteOccurrencesController>;
}

function makeController(overrides: Partial<NoteOccurrencesControllerDeps> = {}): Harness {
  const loads: OccurrenceRange[] = [];
  const reads: OccurrenceRange[] = [];

  const controller = createNoteOccurrencesController({
    hasSchedule: () => true,
    timezone: 'Europe/Warsaw',
    read: async (range) => {
      reads.push(range);

      return [record('2026-10-07')];
    },
    readDefaultRange: async () => RANGE,
    load: async (range) => {
      loads.push(range);

      return APPLIED;
    },
    ...overrides,
  });

  return { loads, reads, controller };
}

/** Даёт отработать микрозадачам цепочки `open`/`reload`. */
async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
}

describe('открытие без сети (AC3)', () => {
  it('читает SQLite и не зовёт окно', async () => {
    const { controller, loads } = makeController();

    await controller.open();

    expect(loads).toEqual([]);
    expect(controller.getView().loading).toBe(false);
    expect(controller.getView().error).toBeNull();
    expect(controller.getView().calendar.rows.map((row) => row.localDate)).toEqual([
      '2026-10-07',
    ]);
    expect(controller.getView().calendar.range).toEqual(RANGE);
  });

  it('считает «сегодня» в зоне серии и подсвечивает совпавшую строку', async () => {
    const { controller } = makeController({
      read: async () => [record('2026-10-07')],
      // 07.10.2026 00:30 в Варшаве — это ещё 06.10 в UTC.
      now: () => Date.UTC(2026, 9, 6, 22, 30, 0),
    });

    await controller.open();

    const view = controller.getView();

    expect(view.calendar.today).toBe('2026-10-07');
    expect(view.calendar.todayAvailable).toBe(true);
    expect(view.calendar.rows[0]?.isToday).toBe(true);
  });

  it('без зоны серии подсветки нет, а строки и даты те же (AC5)', async () => {
    const { controller } = makeController({ timezone: null });

    await controller.open();

    const view = controller.getView();

    expect(view.calendar.today).toBeNull();
    expect(view.calendar.todayAvailable).toBe(false);
    expect(view.calendar.rows.map((row) => row.localDate)).toEqual(['2026-10-07']);
  });

  it('без расписания сообщает calendar-no-schedule', async () => {
    const { controller } = makeController({
      hasSchedule: () => false,
      read: async () => [record('2026-10-07')],
    });

    await controller.open();

    expect(controller.getView().calendar.kind).toBe('calendar-no-schedule');
  });
});

describe('окно не блокирует экран (AC3)', () => {
  it('публикует строки из БД до ответа сети', async () => {
    const pending = deferred<{
      readonly state: OccurrenceWindowState;
      readonly outcome: OccurrenceWindowOutcome;
    }>();
    const { controller } = makeController({
      load: () => pending.promise,
    });

    await controller.open();

    const refreshing = controller.refresh();

    await flush();

    // Ответа сети ещё нет, а экран уже показывает прочитанное.
    expect(controller.getView().calendar.rows).toHaveLength(1);
    expect(controller.getView().window.phase).toBe('loading');

    pending.resolve(APPLIED);
    await refreshing;

    expect(controller.getView().window.phase).toBe('ready');
  });

  it('после записи перечитывает SQLite, а не отдаёт ответ окна', async () => {
    let rows: readonly OccurrenceRecord[] = [];
    let readCalls = 0;

    const { controller } = makeController({
      read: async () => {
        readCalls += 1;

        return rows;
      },
      load: async () => {
        // Окно записало строку: экран увидит её только после перечитывания.
        rows = [record('2026-10-09')];

        return APPLIED;
      },
    });

    await controller.open();
    expect(controller.getView().calendar.rows).toEqual([]);

    await controller.refresh();

    // Открытие (1) + чтение перед сетью (2) + перечитывание после записи (3).
    expect(readCalls).toBe(3);
    expect(controller.getView().calendar.rows.map((row) => row.localDate)).toEqual([
      '2026-10-09',
    ]);
  });

  it('отказ окна оставляет строки видимыми', async () => {
    const { controller } = makeController({
      read: async () => [record('2026-10-07')],
      load: async () => ({
        state: { phase: 'error', failure: 'offline' as const },
        outcome: {
          kind: 'failed' as const,
          received: 0,
          applied: 0,
          ignored: 0,
          fenced: 0,
          failure: 'offline' as const,
        },
      }),
    });

    await controller.open();
    await controller.refresh();

    const view = controller.getView();

    expect(view.calendar.rows).toHaveLength(1);
    expect(view.window).toEqual({ phase: 'error', failure: 'offline' });
    expect(view.calendar.windowFailure).toBe('offline');
  });

  it('отказ чтения не стирает уже прочитанные строки', async () => {
    let fail = false;

    const { controller } = makeController({
      read: async () => {
        if (fail) throw new Error('boom');

        return [record('2026-10-07')];
      },
    });

    await controller.open();

    fail = true;
    await controller.refresh();

    const view = controller.getView();

    expect(view.error).toBe(COPY.errors.occurrenceRead);
    expect(view.calendar.rows.map((row) => row.localDate)).toEqual(['2026-10-07']);
  });

  it('неготовый диапазон не порождает запроса', async () => {
    const { controller, loads } = makeController();

    await controller.open();
    await controller.setRange({ from: '', to: '' });

    expect(loads).toEqual([]);
    expect(controller.getView().calendar.rows).toEqual([]);
    expect(controller.getView().calendar.rangeReady).toBe(false);
  });
});

describe('состояние строк (E7-S7, AC1, AC2; AD-24, AD-31)', () => {
  const ROW = record('2026-10-07');
  const INTENT: OccurrenceIntent = {
    commandId: '01JCOMMAND000000000000000A',
    state: 'PENDING',
    baseVersion: 1,
    base: { status: 'ACTIVE' },
    changes: { status: 'SKIPPED' },
  };
  const REJECTED: EntitySyncState = {
    kind: 'unsaved',
    entityId: ROW.id,
    commandId: '01JCOMMAND000000000000000B',
    type: 'PATCH_OCCURRENCE',
    code: 'VALIDATION_FAILED',
  };

  it('читает намерения и снимок синхронизации по прочитанным строкам', async () => {
    const asked: string[][] = [];

    const { controller } = makeController({
      read: async () => [ROW],
      readIntents: async (occurrenceIds) => {
        asked.push([...occurrenceIds]);

        return new Map([[ROW.id, INTENT]]);
      },
      readSyncStates: async () => new Map([[ROW.id, REJECTED]]),
    });

    await controller.open();

    expect(asked).toEqual([[ROW.id]]);

    const row = controller.getView().calendar.rows[0];

    expect(row?.status).toBe('ACTIVE');
    // Намерение видно отдельно от подтверждённого (AC1).
    expect(row?.intentStatus).toBe('SKIPPED');
    expect(row?.syncKind).toBe('unsaved');
    expect(row?.syncCode).toBe('VALIDATION_FAILED');
  });

  it('без портов состояние не выдумывается: строка остаётся нейтральной', async () => {
    const { controller } = makeController({ read: async () => [ROW] });

    await controller.open();

    const row = controller.getView().calendar.rows[0];

    expect(row?.intentStatus).toBeNull();
    expect(row?.syncKind).toBe('idle');
    expect(row?.syncCode).toBeNull();
  });

  it('отказ чтения состояния не стирает строки', async () => {
    const { controller } = makeController({
      read: async () => [ROW],
      readIntents: async () => {
        throw new Error('boom');
      },
      readSyncStates: async () => {
        throw new Error('boom');
      },
    });

    await controller.open();

    const view = controller.getView();

    expect(view.calendar.rows).toHaveLength(1);
    expect(view.error).toBeNull();
    expect(view.calendar.rows[0]?.intentStatus).toBeNull();
  });

  it('пустой диапазон не зовёт порты намерений', async () => {
    let asked = 0;

    const { controller } = makeController({
      read: async () => [],
      readIntents: async () => {
        asked += 1;

        return new Map();
      },
    });

    await controller.open();

    expect(asked).toBe(0);
  });
});

describe('перечитывание без сети (E7-S7, AC1; AD-24)', () => {
  it('reload обновляет строки и состояние, не показывая «первое чтение»', async () => {
    let rows: readonly OccurrenceRecord[] = [record('2026-10-07')];
    let intents = new Map<string, OccurrenceIntent>();
    const loads: OccurrenceRange[] = [];

    const { controller } = makeController({
      read: async () => rows,
      load: async (range) => {
        loads.push(range);

        return APPLIED;
      },
      readIntents: async () => intents,
      readSyncStates: async () => new Map(),
    });

    await controller.open();
    expect(controller.getView().loading).toBe(false);

    // Проекция не меняется (AD-24), но намерение уже есть.
    intents = new Map([[record('2026-10-07').id, {
      commandId: '01JCOMMAND000000000000000A',
      state: 'PENDING',
      baseVersion: 1,
      base: { status: 'ACTIVE' },
      changes: { status: 'SKIPPED' },
    } satisfies OccurrenceIntent]]);

    const pending = controller.reload();

    // Экран остаётся в режиме «готово»: список не исчезает на время чтения.
    expect(controller.getView().loading).toBe(false);

    await pending;

    expect(controller.getView().loading).toBe(false);
    expect(controller.getView().calendar.rows[0]?.intentStatus).toBe('SKIPPED');
    // И сети нет: reload — только проекция.
    expect(loads).toEqual([]);

    rows = [];
  });
});

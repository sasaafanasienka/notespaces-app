/**
 * Модель календаря occurrence (E7-S6, AC3, AC4, AC6; AD-14, AD-24, AD-38, AD-40).
 *
 * Чистая функция: строки из проекции, «сегодня» и состояние окна → что видит
 * экран. Доказывается без рендера и без сети: порядок `localDate`, `id`,
 * подсветка ровно совпавшей строки, честное `todayAvailable: false`, три
 * состояния календаря и неизменность дат (ни одна не пересчитана).
 */

import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';
import type { OccurrenceRecord } from '@/shared/lib/storage';
import type { EntitySyncState, OccurrenceIntent } from '@/shared/lib/sync';

import {
  buildOccurrenceListState,
  describeOccurrenceStatus,
  OCCURRENCE_CALENDAR_KINDS,
  type OccurrenceListInput,
} from '../occurrenceListState';

const NOTE_ID = '01JNOTE-OCCURRENCE';
const SCHEDULE_ID = '01JSCHEDULE00000000000000A';
const RANGE = { from: '2026-10-01', to: '2026-10-31' } as const;

function record(
  localDate: string,
  options: { readonly id?: string; readonly status?: string } = {},
): OccurrenceRecord {
  return {
    id: options.id ?? `occ:v1:${SCHEDULE_ID}:1:${localDate}`,
    noteId: NOTE_ID,
    scheduleId: SCHEDULE_ID,
    noteType: 'CHECKLIST',
    scheduleKind: 'RECURRING',
    localDate,
    status: options.status ?? 'ACTIVE',
    checklistState: {},
    version: 1,
  };
}

function input(overrides: Partial<OccurrenceListInput> = {}): OccurrenceListInput {
  return {
    hasSchedule: true,
    range: RANGE,
    rows: [],
    today: null,
    windowStatus: 'idle',
    windowFailure: null,
    ...overrides,
  };
}

describe('порядок и подсветка (AC4, AC6)', () => {
  it('сортирует по localDate, внутри дня — по id', () => {
    const state = buildOccurrenceListState(
      input({
        rows: [
          record('2026-10-15', { id: 'occ:v1:x:1:2026-10-15' }),
          record('2026-10-01', { id: 'occ:v1:x:1:2026-10-01' }),
          record('2026-10-01', { id: 'occ:v1:a:1:2026-10-01' }),
        ],
      }),
    );

    expect(state.kind).toBe(OCCURRENCE_CALENDAR_KINDS.calendar);
    expect(state.rows.map((row) => row.localDate)).toEqual([
      '2026-10-01',
      '2026-10-01',
      '2026-10-15',
    ]);
    expect(state.rows.map((row) => row.id)).toEqual([
      'occ:v1:a:1:2026-10-01',
      'occ:v1:x:1:2026-10-01',
      'occ:v1:x:1:2026-10-15',
    ]);
  });

  it('ставит «сегодня» ровно на совпавшую строку и не меняет даты', () => {
    const state = buildOccurrenceListState(
      input({
        rows: [record('2026-10-07'), record('2026-10-08')],
        today: '2026-10-08',
      }),
    );

    expect(state.today).toBe('2026-10-08');
    expect(state.todayAvailable).toBe(true);
    expect(state.rows.map((row) => row.isToday)).toEqual([false, true]);
    expect(state.rows.map((row) => row.localDate)).toEqual(['2026-10-07', '2026-10-08']);
  });

  it('без «сегодня» подсветки нет, но строки и даты те же (AC5)', () => {
    const state = buildOccurrenceListState(
      input({ rows: [record('2026-10-07')], today: null }),
    );

    expect(state.today).toBeNull();
    expect(state.todayAvailable).toBe(false);
    expect(state.rows[0]?.isToday).toBe(false);
    expect(state.rows[0]?.localDate).toBe('2026-10-07');
  });
});

describe('состояния календаря (AC6)', () => {
  it('без расписания — calendar-no-schedule, строки не показываются', () => {
    const state = buildOccurrenceListState(
      input({ hasSchedule: false, rows: [record('2026-10-07')] }),
    );

    expect(state.kind).toBe(OCCURRENCE_CALENDAR_KINDS.noSchedule);
    expect(state.rows).toEqual([]);
  });

  it('пустой диапазон — calendar-empty, а не ошибка', () => {
    const state = buildOccurrenceListState(input());

    expect(state.kind).toBe(OCCURRENCE_CALENDAR_KINDS.empty);
    expect(state.rows).toEqual([]);
  });

  it('состояние окна доезжает до модели, не меняя строк', () => {
    const state = buildOccurrenceListState(
      input({
        rows: [record('2026-10-07')],
        windowStatus: 'error',
        windowFailure: 'offline',
      }),
    );

    expect(state.kind).toBe(OCCURRENCE_CALENDAR_KINDS.calendar);
    expect(state.windowStatus).toBe('error');
    expect(state.windowFailure).toBe('offline');
    expect(state.rows).toHaveLength(1);
  });

  it('неготовый диапазон виден модели', () => {
    const state = buildOccurrenceListState(input({ range: { from: '', to: '' } }));

    expect(state.rangeReady).toBe(false);
  });

  it('статус строки остаётся в модели как есть', () => {
    const state = buildOccurrenceListState(
      input({ rows: [record('2026-10-07', { status: 'SKIPPED' })] }),
    );

    expect(state.rows[0]?.status).toBe('SKIPPED');
  });
});

describe('describeOccurrenceStatus: известное переводится, неизвестное — нет (AD-38)', () => {
  it('знает ACTIVE и SKIPPED', () => {
    expect(describeOccurrenceStatus('ACTIVE')).toBe(COPY.schedule.occurrence.status.active);
    expect(describeOccurrenceStatus('SKIPPED')).toBe(COPY.schedule.occurrence.status.skipped);
  });

  it('неизвестное значение показывает как есть', () => {
    expect(describeOccurrenceStatus('POSTPONED')).toBe('POSTPONED');
  });
});

describe('состояние строки (E7-S7, AC1, AC2; AD-24, AD-31, AD-38)', () => {
  const OCCURRENCE_ID = `occ:v1:${SCHEDULE_ID}:1:2026-10-07`;
  const COMMAND_ID = '01JCOMMAND000000000000000A';

  /** Снимок намерения: для строки важно только `changes.status`. */
  function intent(status?: string, checklistState?: Record<string, boolean>): OccurrenceIntent {
    return {
      commandId: COMMAND_ID,
      state: 'PENDING',
      baseVersion: 1,
      base: {},
      changes: {
        ...(status === undefined ? {} : { status: status as never }),
        ...(checklistState === undefined ? {} : { checklistState }),
      },
    };
  }

  function stateWithRow(
    syncStates: ReadonlyMap<string, EntitySyncState>,
    intents: ReadonlyMap<string, OccurrenceIntent> = new Map(),
  ) {
    return buildOccurrenceListState(
      input({
        rows: [record('2026-10-07')],
        syncStates,
        intents,
      }),
    );
  }

  it('без снимков строка не утверждает ничего лишнего', () => {
    const state = buildOccurrenceListState(input({ rows: [record('2026-10-07')] }));
    const row = state.rows[0];

    expect(row?.skipped).toBe(false);
    expect(row?.intentStatus).toBeNull();
    expect(row?.syncKind).toBe('idle');
    expect(row?.syncCode).toBeNull();
    expect(row?.conflictResolvable).toBe(false);
    expect(row?.conflictCurrentVersion).toBeNull();
  });

  it('SKIPPED из проекции помечает строку, но не убирает её', () => {
    const state = buildOccurrenceListState(
      input({ rows: [record('2026-10-07', { status: 'SKIPPED' })] }),
    );

    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]?.skipped).toBe(true);
    expect(state.rows[0]?.status).toBe('SKIPPED');
    expect(state.rows[0]?.intentStatus).toBeNull();
  });

  it('расходящееся намерение показывается отдельно от проекции', () => {
    const state = stateWithRow(new Map(), new Map([[OCCURRENCE_ID, intent('SKIPPED')]]));

    expect(state.rows[0]?.status).toBe('ACTIVE');
    expect(state.rows[0]?.intentStatus).toBe('SKIPPED');
    expect(state.rows[0]?.skipped).toBe(false);
  });

  it('намерение, совпавшее с проекцией, не выдаётся за неподтверждённый пропуск', () => {
    const state = stateWithRow(new Map(), new Map([[OCCURRENCE_ID, intent('ACTIVE')]]));

    expect(state.rows[0]?.intentStatus).toBeNull();
  });

  it('намерение по одному overlay не делает статус неподтверждённым', () => {
    const state = stateWithRow(
      new Map(),
      new Map([[OCCURRENCE_ID, intent(undefined, { '01K8E9J6DGNQ4X2ZH4T7W3C5YM': true })]]),
    );

    expect(state.rows[0]?.intentStatus).toBeNull();
  });

  it('конфликт даёт резолюцию и версию с сервера', () => {
    const conflict: EntitySyncState = {
      kind: 'conflict',
      entityId: OCCURRENCE_ID,
      commandId: COMMAND_ID,
      type: 'PATCH_OCCURRENCE',
      conflict: {
        entityId: OCCURRENCE_ID,
        currentVersion: 7,
        fields: [{ path: 'status', base: 'ACTIVE', local: 'SKIPPED', remote: 'ACTIVE' }],
      },
      resolution: { resolvable: true },
    };
    const state = stateWithRow(new Map([[OCCURRENCE_ID, conflict]]));

    expect(state.rows[0]?.syncKind).toBe('conflict');
    expect(state.rows[0]?.conflictResolvable).toBe(true);
    expect(state.rows[0]?.conflictCurrentVersion).toBe(7);
    // Проекция по-прежнему ACTIVE: конфликт не меняет подтверждённое.
    expect(state.rows[0]?.status).toBe('ACTIVE');
  });

  it('неразобранный конфликт не предлагает резолюцию', () => {
    const conflict: EntitySyncState = {
      kind: 'conflict',
      entityId: OCCURRENCE_ID,
      commandId: COMMAND_ID,
      type: 'PATCH_OCCURRENCE',
      conflict: null,
      resolution: { resolvable: false, reason: 'NOT_PARKED' },
    };
    const state = stateWithRow(new Map([[OCCURRENCE_ID, conflict]]));

    expect(state.rows[0]?.syncKind).toBe('conflict');
    expect(state.rows[0]?.conflictResolvable).toBe(false);
    expect(state.rows[0]?.conflictCurrentVersion).toBeNull();
  });

  it('отказ несёт problem.code как есть (AD-38)', () => {
    const rejected: EntitySyncState = {
      kind: 'unsaved',
      entityId: OCCURRENCE_ID,
      commandId: COMMAND_ID,
      type: 'PATCH_OCCURRENCE',
      code: 'VALIDATION_FAILED',
    };
    const state = stateWithRow(new Map([[OCCURRENCE_ID, rejected]]));

    expect(state.rows[0]?.syncKind).toBe('unsaved');
    expect(state.rows[0]?.syncCode).toBe('VALIDATION_FAILED');
  });

  it('команда в очереди — это ожидание, а не отказ', () => {
    const pending: EntitySyncState = {
      kind: 'pending',
      entityId: OCCURRENCE_ID,
      commandId: COMMAND_ID,
      type: 'PATCH_OCCURRENCE',
    };
    const state = stateWithRow(new Map([[OCCURRENCE_ID, pending]]));

    expect(state.rows[0]?.syncKind).toBe('pending');
    expect(state.rows[0]?.syncCode).toBeNull();
  });

  it('состояние чужой даты не попадает в свою строку', () => {
    const rejected: EntitySyncState = {
      kind: 'unsaved',
      entityId: 'occ:v1:other:1:2026-10-08',
      commandId: COMMAND_ID,
      type: 'PATCH_OCCURRENCE',
      code: 'GONE',
    };
    const state = stateWithRow(new Map([['occ:v1:other:1:2026-10-08', rejected]]));

    expect(state.rows[0]?.syncKind).toBe('idle');
    expect(state.rows[0]?.syncCode).toBeNull();
  });
});

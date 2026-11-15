/**
 * Модель календаря occurrence (E7-S6, AC3, AC4, AC6; AD-14, AD-24, AD-38, AD-40).
 *
 * Чистая функция: строки из проекции, «сегодня» и состояние окна → что видит
 * экран. Доказывается без рендера и без сети: порядок `localDate`, `id`,
 * подсветка ровно совпавшей строки, честное `todayAvailable: false`, три
 * состояния календаря и неизменность дат (ни одна не пересчитана).
 */

import { describe, expect, it } from 'vitest';

import type { OccurrenceRecord } from '@/shared/lib/storage';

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
    expect(describeOccurrenceStatus('ACTIVE')).toBe('Активна');
    expect(describeOccurrenceStatus('SKIPPED')).toBe('Пропущена');
  });

  it('неизвестное значение показывает как есть', () => {
    expect(describeOccurrenceStatus('POSTPONED')).toBe('POSTPONED');
  });
});

/**
 * Календарные состояния экрана расписания (E7-S6, AC3, AC5, AC6, AC7; AD-14,
 * AD-24, AD-40, AD-50).
 *
 * Отдельный файл, а не дополнение к `scheduleScreenState.test.ts`: тот файл
 * содержит давнюю порчу кодировки в части строк, и любая его перезапись
 * переписала бы чужие ожидания. Здесь проверяется ровно добавленное E7-S6:
 * режим, словарь девяти `testID`, выбор состояния и текстов.
 *
 * Доказывается без рендера: `calendarScreenState` — чистая функция, а модель
 * календаря уже проверена в `entities/occurrence`.
 */

import { describe, expect, it } from 'vitest';

import type { OccurrenceListState } from '@/entities/occurrence';
import type { ScheduleState } from '@/entities/schedule';

import {
  CALENDAR_SCREEN_REQUIRED_TEST_IDS,
  CALENDAR_SCREEN_TEST_IDS,
  CALENDAR_SCREEN_TEXTS,
  calendarScreenState,
  SCHEDULE_SCREEN_TEST_IDS,
  scheduleScreenState,
  type CalendarScreenInput,
  type ScheduleScreenInput,
} from '../scheduleScreenState';

const RANGE = { from: '2026-10-01', to: '2026-10-31' } as const;

function calendarState(
  overrides: Partial<OccurrenceListState> = {},
): OccurrenceListState {
  return {
    kind: 'calendar',
    rows: [
      {
        id: 'occ:v1:x:1:2026-10-01',
        localDate: '2026-10-01',
        status: 'ACTIVE',
        noteType: 'CHECKLIST',
        scheduleKind: 'RECURRING',
        isToday: false,
        // Поля состояния строки появились в E7-S7: у строки без команд и
        // конфликтов они пустые, и ожидания календаря E7-S6 не меняются.
        skipped: false,
        intentStatus: null,
        syncKind: 'idle',
        syncCode: null,
        conflictResolvable: false,
        conflictCurrentVersion: null,
      },
    ],
    today: null,
    todayAvailable: false,
    windowStatus: 'idle',
    windowFailure: null,
    range: RANGE,
    rangeReady: true,
    ...overrides,
  };
}

function calendarInput(overrides: Partial<CalendarScreenInput> = {}): CalendarScreenInput {
  return { state: calendarState(), loading: false, error: null, ...overrides };
}

const EMPTY_SCHEDULE: ScheduleState = { kind: 'empty' };

function screenInput(overrides: Partial<ScheduleScreenInput> = {}): ScheduleScreenInput {
  return {
    loading: false,
    error: null,
    state: EMPTY_SCHEDULE,
    availability: { canEdit: true, reason: null },
    editing: false,
    formValid: true,
    formError: null,
    actionError: null,
    ...overrides,
  };
}

describe('testID-контракт календаря (AC7)', () => {
  it('объявляет ровно девять идентификаторов AC7', () => {
    expect(CALENDAR_SCREEN_REQUIRED_TEST_IDS).toEqual([
      'occurrence-list',
      'occurrence-row',
      'occurrence-today',
      'occurrence-date',
      'calendar-empty',
      'calendar-no-schedule',
      'calendar-window-from',
      'calendar-window-to',
      'calendar-refresh',
    ]);
  });

  it('значения словаря не расходятся со списком', () => {
    for (const testID of CALENDAR_SCREEN_REQUIRED_TEST_IDS) {
      expect(Object.values(CALENDAR_SCREEN_TEST_IDS)).toContain(testID);
    }
  });

  it('не размывает прежний список из 14 идентификаторов E7-S5', () => {
    expect(CALENDAR_SCREEN_REQUIRED_TEST_IDS).toHaveLength(9);
    for (const testID of CALENDAR_SCREEN_REQUIRED_TEST_IDS) {
      expect(Object.values(SCHEDULE_SCREEN_TEST_IDS)).not.toContain(testID);
    }
  });
});

describe('режим экрана (AC6)', () => {
  it('по умолчанию режим расписания и календарной секции нет', () => {
    const view = scheduleScreenState(screenInput());

    expect(view.mode).toBe('schedule');
    expect(view.calendar).toBeNull();
    // Решение E7-S5 не изменилось: пустое состояние по-прежнему зовёт «Назначить».
    expect(view.kind).toBe('empty');
    expect(view.showCreate).toBe(true);
  });

  it('в режиме calendar добавляет секцию, не меняя решения расписания', () => {
    const view = scheduleScreenState(
      screenInput({ mode: 'calendar', calendar: calendarInput() }),
    );

    expect(view.mode).toBe('calendar');
    expect(view.kind).toBe('empty');
    expect(view.showCreate).toBe(true);
    expect(view.calendar?.kind).toBe('calendar');
    expect(view.calendar?.showList).toBe(true);
  });
});

describe('calendarScreenState: состояния (AC3, AC6)', () => {
  it('показывает список и не выдумывает строку состояния', () => {
    const view = calendarScreenState(calendarInput());

    expect(view.kind).toBe('calendar');
    expect(view.showList).toBe(true);
    expect(view.showEmpty).toBe(false);
    expect(view.showNoSchedule).toBe(false);
    expect(view.statusText).toBeNull();
    expect(view.rows).toHaveLength(1);
  });

  it('пустой диапазон — «в этом диапазоне дат нет», а не ошибка', () => {
    const view = calendarScreenState(
      calendarInput({ state: calendarState({ kind: 'calendar-empty', rows: [] }) }),
    );

    expect(view.kind).toBe('calendar-empty');
    expect(view.showEmpty).toBe(true);
    expect(view.showList).toBe(false);
    expect(view.statusText).toBe(CALENDAR_SCREEN_TEXTS.empty);
    expect(view.errorText).toBeNull();
  });

  it('незаполненный диапазон подсказывает формат, а не показывает «дат нет»', () => {
    const view = calendarScreenState(
      calendarInput({
        state: calendarState({
          kind: 'calendar-empty',
          rows: [],
          rangeReady: false,
          range: { from: '', to: '' },
        }),
      }),
    );

    expect(view.statusText).toBe(CALENDAR_SCREEN_TEXTS.rangeHint);
  });

  it('без расписания — calendar-no-schedule и без запроса дат', () => {
    const view = calendarScreenState(
      calendarInput({
        state: calendarState({ kind: 'calendar-no-schedule', rows: [] }),
      }),
    );

    expect(view.kind).toBe('calendar-no-schedule');
    expect(view.showNoSchedule).toBe(true);
    expect(view.showRefresh).toBe(false);
    expect(view.statusText).toBe(CALENDAR_SCREEN_TEXTS.noSchedule);
  });

  it('первое чтение скрывает список и выключает жест', () => {
    const view = calendarScreenState(calendarInput({ loading: true }));

    expect(view.kind).toBe('loading');
    expect(view.showList).toBe(false);
    expect(view.showRefresh).toBe(false);
    expect(view.statusText).toBe(CALENDAR_SCREEN_TEXTS.loading);
  });

  it('отказ чтения SQLite — error с текстом, без списка', () => {
    const view = calendarScreenState(calendarInput({ error: 'Не удалось прочитать даты' }));

    expect(view.kind).toBe('error');
    expect(view.errorText).toBe('Не удалось прочитать даты');
    expect(view.showList).toBe(false);
  });
});

describe('отказ окна не стирает строки (AC3)', () => {
  it('офлайн — строка состояния, список остаётся', () => {
    const view = calendarScreenState(
      calendarInput({ state: calendarState({ windowStatus: 'error', windowFailure: 'offline' }) }),
    );

    expect(view.kind).toBe('calendar');
    expect(view.showList).toBe(true);
    expect(view.statusText).toBe(CALENDAR_SCREEN_TEXTS.offline);
  });

  it('404 — «даты недоступны», а не «дат нет»', () => {
    const view = calendarScreenState(
      calendarInput({
        state: calendarState({ windowStatus: 'error', windowFailure: 'not-found' }),
      }),
    );

    expect(view.showList).toBe(true);
    expect(view.statusText).toBe(CALENDAR_SCREEN_TEXTS.notFound);
  });

  it('неизвестный enum — объяснение, а не пустой календарь', () => {
    const view = calendarScreenState(
      calendarInput({
        state: calendarState({
          kind: 'calendar-empty',
          rows: [],
          windowStatus: 'error',
          windowFailure: 'unsupported',
        }),
      }),
    );

    expect(view.kind).toBe('calendar-empty');
    expect(view.statusText).toBe(CALENDAR_SCREEN_TEXTS.unsupported);
  });

  it('обновление окна видно как строка состояния', () => {
    const view = calendarScreenState(
      calendarInput({ state: calendarState({ windowStatus: 'loading' }) }),
    );

    expect(view.busy).toBe(true);
    expect(view.statusText).toBe(CALENDAR_SCREEN_TEXTS.refreshing);
  });
});

describe('«сегодня» в решении экрана (AC4, AC5)', () => {
  it('доступное «сегодня» доезжает до разметки', () => {
    const view = calendarScreenState(
      calendarInput({ state: calendarState({ today: '2026-10-01', todayAvailable: true }) }),
    );

    expect(view.today).toBe('2026-10-01');
    expect(view.todayAvailable).toBe(true);
  });

  it('недоступное «сегодня» видно модели, а не только отсутствием подсветки', () => {
    const view = calendarScreenState(
      calendarInput({ state: calendarState({ today: null, todayAvailable: false }) }),
    );

    expect(view.todayAvailable).toBe(false);
    expect(view.today).toBeNull();
    // Строки не изменились: даты остаются серверными (AD-40).
    expect(view.rows.map((row) => row.localDate)).toEqual(['2026-10-01']);
  });
});

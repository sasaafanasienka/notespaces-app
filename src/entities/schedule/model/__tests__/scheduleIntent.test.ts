import { describe, expect, it } from 'vitest';

import type { Recurrence, Schedule, ScheduleValue } from '@/shared/api';
import { ULID_PATTERN } from '@/shared/lib/core';

import { buildScheduleValue, sameRecurrence, sameScheduleValue } from '../scheduleIntent';
import type { ScheduleFormValue } from '../recurrenceForm';

/**
 * Сборка значения расписания из формы (E7-S5, AC3; AD-14, AD-29, AD-40).
 *
 * Что доказывается: при создании берётся новый ULID и `recurrence` уходит ровно
 * тем, что приняла форма (`null` у одноразового, объект — у повторяющегося); при
 * замене берётся подтверждённый `id`; сравнение подтверждённого с намерением не
 * вычисляет дат и различает значения по полям.
 */

const SCHEDULE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const OTHER_SCHEDULE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';

/** Значение формы: то, что вернул валидатор. */
function value(overrides: Partial<ScheduleFormValue> = {}): ScheduleFormValue {
  return {
    startDate: '2026-10-07',
    timezone: 'Europe/Warsaw',
    timezoneStatus: 'valid',
    recurrence: null,
    ...overrides,
  };
}

/** Подтверждённое расписание из проекции. */
function confirmed(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: SCHEDULE_ID,
    noteId: '01JNOTE0000000000000000A',
    generation: 1,
    startDate: '2026-10-07',
    timezone: 'Europe/Warsaw',
    recurrence: null,
    ...overrides,
  };
}

const WEEKLY: Recurrence = {
  frequency: 'WEEKLY',
  interval: 2,
  weekdays: ['MO'],
  end: { untilDate: '2026-12-31' },
};

describe('buildScheduleValue: что уйдёт в команду (AC3)', () => {
  it('при создании ставит новый ULID и не выдумывает recurrence', () => {
    const result = buildScheduleValue({ value: value(), confirmed: null });

    expect(ULID_PATTERN.test(result.id)).toBe(true);
    expect(result).toEqual({
      id: result.id,
      startDate: '2026-10-07',
      timezone: 'Europe/Warsaw',
      recurrence: null,
    });
  });

  it('при замене берёт подтверждённый id и прежнее значение не трогает', () => {
    const existing = confirmed();

    expect(buildScheduleValue({ value: value(), confirmed: existing }).id).toBe(SCHEDULE_ID);
  });

  it('у повторяющегося уходит ровно объект формы, без достраивания', () => {
    const result = buildScheduleValue({
      value: value({ recurrence: WEEKLY }),
      confirmed: null,
    });

    expect(result.recurrence).toEqual(WEEKLY);
    // Ключей, которых не было в форме, не появляется.
    expect(Object.keys(result.recurrence ?? {}).sort()).toEqual([
      'end',
      'frequency',
      'interval',
      'weekdays',
    ]);
  });

  it('не нормализует дату и зону: байты те же, что приняла форма', () => {
    const result = buildScheduleValue({
      value: value({ startDate: '2028-02-29', timezone: 'UTC' }),
      confirmed: null,
      createId: () => SCHEDULE_ID,
    });

    expect(result).toEqual({
      id: SCHEDULE_ID,
      startDate: '2028-02-29',
      timezone: 'UTC',
      recurrence: null,
    });
  });

  it('источник id инъектируется: тест детерминирован', () => {
    const result = buildScheduleValue({
      value: value(),
      confirmed: null,
      createId: () => OTHER_SCHEDULE_ID,
    });

    expect(result.id).toBe(OTHER_SCHEDULE_ID);
  });
});

describe('sameScheduleValue: подтверждённое против намерения (AC4)', () => {
  function intent(overrides: Partial<ScheduleValue> = {}): ScheduleValue {
    return {
      id: SCHEDULE_ID,
      startDate: '2026-10-07',
      timezone: 'Europe/Warsaw',
      recurrence: null,
      ...overrides,
    };
  }

  it('совпадает поле в поле', () => {
    expect(sameScheduleValue(confirmed(), intent())).toBe(true);
    expect(sameScheduleValue(confirmed({ recurrence: WEEKLY }), intent({ recurrence: WEEKLY }))).toBe(
      true,
    );
  });

  it('расходится по id, дате, зоне и правилу', () => {
    expect(sameScheduleValue(confirmed(), intent({ id: OTHER_SCHEDULE_ID }))).toBe(false);
    expect(sameScheduleValue(confirmed(), intent({ startDate: '2026-10-08' }))).toBe(false);
    expect(sameScheduleValue(confirmed(), intent({ timezone: 'UTC' }))).toBe(false);
    expect(sameScheduleValue(confirmed(), intent({ recurrence: WEEKLY }))).toBe(false);
  });

  it('подтверждения нет — сравнивать нечего', () => {
    expect(sameScheduleValue(null, intent())).toBe(false);
  });

  it('sameRecurrence сравнивает поля, включая порядок дней и вариант end', () => {
    expect(sameRecurrence(null, null)).toBe(true);
    expect(sameRecurrence(null, WEEKLY)).toBe(false);
    expect(sameRecurrence(WEEKLY, { ...WEEKLY })).toBe(true);
    expect(sameRecurrence(WEEKLY, { ...WEEKLY, interval: 3 })).toBe(false);
    expect(sameRecurrence(WEEKLY, { ...WEEKLY, weekdays: ['TU'] })).toBe(false);
    expect(
      sameRecurrence(
        { frequency: 'WEEKLY', interval: 2, weekdays: ['MO', 'WE'] },
        { frequency: 'WEEKLY', interval: 2, weekdays: ['WE', 'MO'] },
      ),
    ).toBe(false);
    expect(
      sameRecurrence(
        { frequency: 'DAILY', interval: 1, end: null },
        { frequency: 'DAILY', interval: 1, end: { count: 1 } },
      ),
    ).toBe(false);
    expect(
      sameRecurrence(
        { frequency: 'DAILY', interval: 1, end: { count: 4 } },
        { frequency: 'DAILY', interval: 1, end: { count: 4 } },
      ),
    ).toBe(true);
    expect(
      sameRecurrence(
        { frequency: 'DAILY', interval: 1, end: { untilDate: '2026-10-30' } },
        { frequency: 'DAILY', interval: 1, end: { count: 4 } },
      ),
    ).toBe(false);
  });
});

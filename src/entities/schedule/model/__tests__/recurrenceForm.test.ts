import { describe, expect, it } from 'vitest';

import type { Recurrence } from '@/shared/api';
import { SCHEDULE_VALUE_LIMITS } from '@/shared/lib/sync';

import {
  checkTimezone,
  emptyRecurrenceForm,
  emptyScheduleForm,
  isCalendarDate,
  scheduleFormFromSchedule,
  SCHEDULE_FORM_ISSUE_CODES,
  TIMEZONE_STATUS,
  validateRecurrenceShape,
  validateScheduleForm,
  type RecurrenceForm,
  type ScheduleForm,
  type TimezoneProbe,
} from '../recurrenceForm';

/**
 * Валидатор формы расписания (E7-S5, AC1, AC2; AD-14, AD-38, AD-40).
 *
 * Что доказывается: отказы типизированы и несут путь поля; форма принимается
 * без добавлений и нормализации (`end: null`, `weekdays` не подставляется);
 * календарная дата проверяется существованием, а не `Date`; зона различает
 * «неверна» и «рантайм не умеет `timeZone`», и при `unverified` дата уходит как
 * введена. Ни один тест не сравнивает даты повторения: их клиент не вычисляет.
 */

const TZ = 'Europe/Warsaw';

/** Валидная форма повторения: то, что видит пользователь по умолчанию. */
function recurrenceForm(overrides: Partial<RecurrenceForm> = {}): RecurrenceForm {
  return { ...emptyRecurrenceForm(), ...overrides };
}

/** Одноразовая форма с валидной датой и зоной. */
function form(overrides: Partial<ScheduleForm> = {}): ScheduleForm {
  return { ...emptyScheduleForm(), startDate: '2026-10-07', timezone: TZ, ...overrides };
}

/** Проба, которая «умеет» только объявленные зоны: контроль задаётся отдельно. */
function probe(options: {
  readonly control: boolean;
  readonly zone: boolean;
}): TimezoneProbe {
  return {
    resolves: (timeZone: string) => (timeZone === 'UTC' ? options.control : options.zone),
  };
}

function codesOf(issues: readonly { readonly code: string }[]): string[] {
  return issues.map((entry) => entry.code);
}

describe('validateScheduleForm: одноразовое и повторяющееся (AC1, AC3)', () => {
  it('принимает одноразовое расписание с recurrence: null и ничего не добавляет', () => {
    const result = validateScheduleForm(form());

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    expect(result.value).toEqual({
      startDate: '2026-10-07',
      timezone: TZ,
      timezoneStatus: TIMEZONE_STATUS.valid,
      recurrence: null,
    });
  });

  it('принимает DAILY с end: null и не подставляет weekdays', () => {
    const result = validateScheduleForm(form({ recurring: true }));

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    expect(result.value.recurrence).toEqual({ frequency: 'DAILY', interval: 1, end: null });
  });

  it('сохраняет порядок weekdays и не переставляет дни', () => {
    const result = validateScheduleForm(
      form({
        recurring: true,
        recurrence: recurrenceForm({ frequency: 'WEEKLY', interval: '2', weekdays: ['WE', 'MO'] }),
      }),
    );

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    expect(result.value.recurrence).toEqual({
      frequency: 'WEEKLY',
      interval: 2,
      weekdays: ['WE', 'MO'],
      end: null,
    });
  });

  it('принимает untilDate включительно и count как есть', () => {
    const until = validateScheduleForm(
      form({
        recurring: true,
        recurrence: recurrenceForm({ endMode: 'untilDate', untilDate: '2026-10-30' }),
      }),
    );
    const counted = validateScheduleForm(
      form({
        recurring: true,
        recurrence: recurrenceForm({ frequency: 'MONTHLY', endMode: 'count', count: '4' }),
      }),
    );

    expect(until.ok).toBe(true);
    expect(counted.ok).toBe(true);

    if (until.ok) {
      expect(until.value.recurrence).toEqual({ frequency: 'DAILY', interval: 1, end: { untilDate: '2026-10-30' } });
    }

    if (counted.ok) {
      expect(counted.value.recurrence).toEqual({ frequency: 'MONTHLY', interval: 1, end: { count: 4 } });
    }
  });

  it('не проверяет правило одноразового расписания: ошибка в невидимых полях не выдаётся', () => {
    const result = validateScheduleForm(
      form({ recurring: false, recurrence: recurrenceForm({ interval: '999' }) }),
    );

    expect(result.ok).toBe(true);
  });
});

describe('validateScheduleForm: отказы правила повторения (AC1)', () => {
  it('требует дни недели для WEEKLY', () => {
    const result = validateScheduleForm(
      form({ recurring: true, recurrence: recurrenceForm({ frequency: 'WEEKLY' }) }),
    );

    expect(result.ok).toBe(false);

    if (result.ok) return;

    expect(result.issues).toEqual([
      { code: SCHEDULE_FORM_ISSUE_CODES.weekdaysRequired, path: 'recurrence.weekdays' },
    ]);
  });

  it('запрещает дни недели для DAILY и MONTHLY', () => {
    for (const frequency of ['DAILY', 'MONTHLY']) {
      const result = validateScheduleForm(
        form({ recurring: true, recurrence: recurrenceForm({ frequency, weekdays: ['MO'] }) }),
      );

      expect(result.ok).toBe(false);

      if (result.ok) continue;

      expect(result.issues).toEqual([
        { code: SCHEDULE_FORM_ISSUE_CODES.weekdaysForbidden, path: 'recurrence.weekdays' },
      ]);
    }
  });

  it('отвергает день вне enum и повтор дня', () => {
    const foreign = validateScheduleForm(
      form({
        recurring: true,
        recurrence: recurrenceForm({ frequency: 'WEEKLY', weekdays: ['XX'] }),
      }),
    );
    const duplicate = validateScheduleForm(
      form({
        recurring: true,
        recurrence: recurrenceForm({ frequency: 'WEEKLY', weekdays: ['MO', 'MO'] }),
      }),
    );

    expect(foreign.ok).toBe(false);
    expect(duplicate.ok).toBe(false);

    if (foreign.ok || duplicate.ok) return;

    expect(codesOf(foreign.issues)).toEqual([SCHEDULE_FORM_ISSUE_CODES.invalidWeekday]);
    expect(codesOf(duplicate.issues)).toEqual([SCHEDULE_FORM_ISSUE_CODES.duplicateWeekday]);
  });

  it('отвергает интервал вне 1…365 и не целое', () => {
    for (const interval of ['0', '366', '1.5', 'abc', '', '-2', '1e2']) {
      const result = validateScheduleForm(
        form({ recurring: true, recurrence: recurrenceForm({ interval }) }),
      );

      expect(result.ok, `interval=${interval}`).toBe(false);

      if (result.ok) continue;

      expect(result.issues).toEqual([
        { code: SCHEDULE_FORM_ISSUE_CODES.invalidInterval, path: 'recurrence.interval' },
      ]);
    }
  });

  it('принимает границы интервала 1 и 365', () => {
    for (const interval of ['1', '365']) {
      const result = validateScheduleForm(
        form({ recurring: true, recurrence: recurrenceForm({ interval }) }),
      );

      expect(result.ok, `interval=${interval}`).toBe(true);
    }
  });

  it('отвергает count вне 1…10000 и не целое', () => {
    for (const count of ['0', '10001', '2.5', '10 000']) {
      const result = validateScheduleForm(
        form({ recurring: true, recurrence: recurrenceForm({ endMode: 'count', count }) }),
      );

      expect(result.ok, `count=${count}`).toBe(false);

      if (result.ok) continue;

      expect(codesOf(result.issues)).toEqual([SCHEDULE_FORM_ISSUE_CODES.invalidCount]);
      expect(result.issues[0]?.path).toBe('recurrence.end.count');
    }
  });

  it('принимает границы count 1 и 10000', () => {
    for (const count of ['1', String(SCHEDULE_VALUE_LIMITS.countMax)]) {
      const result = validateScheduleForm(
        form({ recurring: true, recurrence: recurrenceForm({ endMode: 'count', count }) }),
      );

      expect(result.ok, `count=${count}`).toBe(true);
    }
  });

  it('отвергает untilDate не в форме контракта и не календарную дату', () => {
    for (const untilDate of ['2026-02-30', '2026-13-01', '31.12.2026', '', '2026-1-1']) {
      const result = validateScheduleForm(
        form({ recurring: true, recurrence: recurrenceForm({ endMode: 'untilDate', untilDate }) }),
      );

      expect(result.ok, `untilDate=${untilDate}`).toBe(false);

      if (result.ok) continue;

      expect(result.issues).toEqual([
        { code: SCHEDULE_FORM_ISSUE_CODES.invalidUntilDate, path: 'recurrence.end.untilDate' },
      ]);
    }
  });

  it('отвергает частоту вне enum', () => {
    const result = validateScheduleForm(
      form({ recurring: true, recurrence: recurrenceForm({ frequency: 'YEARLY' }) }),
    );

    expect(result.ok).toBe(false);

    if (result.ok) return;

    expect(codesOf(result.issues)).toEqual([SCHEDULE_FORM_ISSUE_CODES.invalidFrequency]);
    expect(result.issues[0]?.path).toBe('recurrence.frequency');
  });

  it('отвергает end с одновременно untilDate и count (форма контракта, не наша)', () => {
    const issues = validateRecurrenceShape({
      frequency: 'DAILY',
      interval: 1,
      end: { untilDate: '2026-10-30', count: 4 },
    });

    expect(issues).toEqual([{ code: SCHEDULE_FORM_ISSUE_CODES.invalidEnd, path: 'recurrence.end' }]);
  });
});

describe('validateScheduleForm: startDate (AC1, AD-40)', () => {
  it('отвергает не календарную дату и не форму контракта', () => {
    for (const startDate of ['2026-02-30', '2026-13-01', '20261007', '', '07.10.2026']) {
      const result = validateScheduleForm(form({ startDate }));

      expect(result.ok, `startDate=${startDate}`).toBe(false);

      if (result.ok) continue;

      expect(result.issues).toEqual([
        { code: SCHEDULE_FORM_ISSUE_CODES.invalidStartDate, path: 'startDate' },
      ]);
    }
  });

  it('принимает 29 февраля високосного года и отвергает в невисокосном', () => {
    expect(validateScheduleForm(form({ startDate: '2028-02-29' })).ok).toBe(true);
    expect(validateScheduleForm(form({ startDate: '2027-02-29' })).ok).toBe(false);
    expect(validateScheduleForm(form({ startDate: '2000-02-29' })).ok).toBe(true);
    expect(validateScheduleForm(form({ startDate: '1900-02-29' })).ok).toBe(false);
  });

  it('проверяет существование даты без Date: 31-е только в длинных месяцах', () => {
    expect(isCalendarDate('2026-01-31')).toBe(true);
    expect(isCalendarDate('2026-04-31')).toBe(false);
    expect(isCalendarDate('2026-04-30')).toBe(true);
    expect(isCalendarDate('2026-00-10')).toBe(false);
    expect(isCalendarDate('2026-12-00')).toBe(false);
    expect(isCalendarDate('2026-12-32')).toBe(false);
  });

  it('возвращает дату теми же байтами, что ввели', () => {
    const result = validateScheduleForm(form({ startDate: '2026-10-07' }));

    expect(result.ok && result.value.startDate).toBe('2026-10-07');
  });
});

describe('timezone: контроль UTC и два разных отказа (AC2)', () => {
  it('различает «зона неверна» и «рантайм не умеет timeZone»', () => {
    expect(checkTimezone(TZ, probe({ control: true, zone: true }))).toBe(TIMEZONE_STATUS.valid);
    expect(checkTimezone('Mars/Olympus', probe({ control: true, zone: false }))).toBe('invalid');
    expect(checkTimezone('Mars/Olympus', probe({ control: false, zone: false }))).toBe(
      TIMEZONE_STATUS.unverified,
    );
  });

  it('отвергает пустую зону и зону длиннее 64 символов (контракт: 1…64)', () => {
    for (const timezone of ['', 'A'.repeat(SCHEDULE_VALUE_LIMITS.timezoneMaxLength + 1)]) {
      const result = validateScheduleForm(form({ timezone }), {
        timezoneProbe: probe({ control: true, zone: true }),
      });

      expect(result.ok, `timezone.length=${timezone.length}`).toBe(false);

      if (result.ok) continue;

      expect(result.issues).toEqual([
        { code: SCHEDULE_FORM_ISSUE_CODES.invalidTimezone, path: 'timezone' },
      ]);
    }
  });

  it('отвергает зону, которую не разрешает Intl, и называет код INVALID_TIMEZONE', () => {
    const result = validateScheduleForm(form({ timezone: 'Mars/Olympus' }));

    expect(result.ok).toBe(false);

    if (result.ok) return;

    expect(codesOf(result.issues)).toEqual([SCHEDULE_FORM_ISSUE_CODES.invalidTimezone]);
  });

  it('при unverified принимает зону по форме и не меняет дату и зону', () => {
    const result = validateScheduleForm(form({ timezone: 'Custom/Zone' }), {
      timezoneProbe: probe({ control: false, zone: false }),
    });

    expect(result.ok).toBe(true);

    if (!result.ok) return;

    expect(result.value.timezone).toBe('Custom/Zone');
    expect(result.value.timezoneStatus).toBe(TIMEZONE_STATUS.unverified);
    expect(result.value.startDate).toBe('2026-10-07');
  });

  it('не подставляет зону устройства и не приводит к ней дату', () => {
    const result = validateScheduleForm(form({ timezone: 'UTC' }), {
      timezoneProbe: probe({ control: true, zone: true }),
    });

    expect(result.ok && result.value.timezone).toBe('UTC');
    expect(result.ok && result.value.startDate).toBe('2026-10-07');
  });

  it('собирает несколько отказов сразу, а не первый', () => {
    const result = validateScheduleForm(
      form({
        startDate: '2026-02-30',
        timezone: '',
        recurring: true,
        recurrence: recurrenceForm({ frequency: 'WEEKLY', interval: '0' }),
      }),
    );

    expect(result.ok).toBe(false);

    if (result.ok) return;

    expect(codesOf(result.issues)).toEqual([
      SCHEDULE_FORM_ISSUE_CODES.invalidStartDate,
      SCHEDULE_FORM_ISSUE_CODES.invalidTimezone,
      SCHEDULE_FORM_ISSUE_CODES.invalidInterval,
      SCHEDULE_FORM_ISSUE_CODES.weekdaysRequired,
    ]);
  });
});

describe('validateRecurrenceShape: форма правила из контракта (AC1)', () => {
  it('принимает три правила фикстур как валидные формы', () => {
    const rules: readonly unknown[] = [
      { frequency: 'WEEKLY', interval: 2, weekdays: ['MO'] },
      { frequency: 'MONTHLY', interval: 1, end: { count: 4 } },
      { frequency: 'DAILY', interval: 2, end: { untilDate: '2026-10-30' } },
    ];

    for (const rule of rules) {
      expect(validateRecurrenceShape(rule), JSON.stringify(rule)).toEqual([]);
    }
  });

  it('отвергает не объект и пустой end', () => {
    expect(validateRecurrenceShape(null)).toEqual([
      { code: SCHEDULE_FORM_ISSUE_CODES.invalidRecurrence, path: 'recurrence' },
    ]);
    expect(codesOf(validateRecurrenceShape({ frequency: 'DAILY', interval: 1, end: {} }))).toEqual([
      SCHEDULE_FORM_ISSUE_CODES.invalidEnd,
    ]);
  });

  it('сообщает об одной причине одного отказа: недели не массив — не «нужен день»', () => {
    const issues = validateRecurrenceShape({
      frequency: 'WEEKLY',
      interval: 1,
      weekdays: 'MO',
    });

    expect(issues).toEqual([
      { code: SCHEDULE_FORM_ISSUE_CODES.invalidWeekday, path: 'recurrence.weekdays' },
    ]);
  });
  it('отвергает не календарный untilDate в правиле', () => {
    const issues = validateRecurrenceShape({
      frequency: 'DAILY',
      interval: 2,
      end: { untilDate: '2026-02-30' },
    });

    expect(issues).toEqual([
      { code: SCHEDULE_FORM_ISSUE_CODES.invalidUntilDate, path: 'recurrence.end.untilDate' },
    ]);
  });
});

describe('scheduleFormFromSchedule: правка начинается с подтверждённого значения', () => {
  it('переносит поля как есть для повторяющегося расписания', () => {
    const recurrence: Recurrence = {
      frequency: 'WEEKLY',
      interval: 2,
      weekdays: ['MO'],
      end: { untilDate: '2026-12-31' },
    };

    const formValue = scheduleFormFromSchedule({
      startDate: '2026-10-07',
      timezone: TZ,
      recurrence,
    });

    expect(formValue).toEqual({
      startDate: '2026-10-07',
      timezone: TZ,
      recurring: true,
      recurrence: {
        frequency: 'WEEKLY',
        interval: '2',
        weekdays: ['MO'],
        endMode: 'untilDate',
        untilDate: '2026-12-31',
        count: '1',
      },
    });
  });

  it('переносит count и бессрочное завершение', () => {
    const counted = scheduleFormFromSchedule({
      startDate: '2027-01-31',
      timezone: TZ,
      recurrence: { frequency: 'MONTHLY', interval: 1, end: { count: 4 } },
    });
    const endless = scheduleFormFromSchedule({
      startDate: '2027-01-31',
      timezone: TZ,
      recurrence: { frequency: 'DAILY', interval: 3, end: null },
    });

    expect(counted.recurrence.endMode).toBe('count');
    expect(counted.recurrence.count).toBe('4');
    expect(endless.recurrence.endMode).toBe('never');
  });

  it('для одноразового даёт пустое правило и не выдумывает частоту', () => {
    const value = scheduleFormFromSchedule({
      startDate: '2026-10-07',
      timezone: TZ,
      recurrence: null,
    });

    expect(value.recurring).toBe(false);
    expect(value.recurrence).toEqual(emptyRecurrenceForm());
  });

  it('не превращает неизвестную частоту в DAILY', () => {
    const value = scheduleFormFromSchedule({
      startDate: '2026-10-07',
      timezone: TZ,
      recurrence: { frequency: 'YEARLY', interval: 1 } as unknown as Recurrence,
    });

    expect(value.recurrence.frequency).toBe('YEARLY');
    // И форма с таким значением не принимается: неизвестное не маскируется.
    expect(validateScheduleForm({ ...value, recurring: true }).ok).toBe(false);
  });
});

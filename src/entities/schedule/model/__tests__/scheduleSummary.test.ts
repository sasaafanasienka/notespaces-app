import { describe, expect, it } from 'vitest';

import type { Recurrence } from '@/shared/api';
import { COPY } from '@/shared/config';

import {
  describeRecurrence,
  describeSchedule,
  formatCalendarDate,
  pluralEn,
} from '../scheduleSummary';

/**
 * Описание расписания из полей (E7-S5, AC4; AD-14, AD-40).
 *
 * Что доказывается: текст собирается из `frequency`/`interval`/`weekdays`/`end`/
 * `startDate` и не содержит ни одной вычисленной даты; `YYYY-MM-DD` печатается
 * как `MM/DD/YYYY` перестановкой частей строки (смена TZ устройства не двигает
 * цифры); неизвестная частота не притворяется `DAILY`.
 */

describe('formatCalendarDate: строка, а не дата (AD-40)', () => {
  it('печатает месяц, день и год без Date', () => {
    expect(formatCalendarDate('2026-12-31')).toBe('12/31/2026');
    expect(formatCalendarDate('2026-10-07')).toBe('10/07/2026');
  });

  it('значение вне формы возвращает как есть, а не «date unknown»', () => {
    expect(formatCalendarDate('2026-1-1')).toBe('2026-1-1');
    expect(formatCalendarDate('')).toBe('');
  });
});

describe('pluralEn: одна форма числительного на весь экран', () => {
  it('выбирает единственное или общее число', () => {
    const cases: Array<[number, string]> = [
      [1, 'day'],
      [2, 'days'],
      [4, 'days'],
      [5, 'days'],
      [11, 'days'],
      [21, 'days'],
      [101, 'days'],
    ];

    for (const [count, expected] of cases) {
      expect(pluralEn(count, 'day', 'days'), `count=${count}`).toBe(expected);
    }
  });
});

describe('describeRecurrence: правило из полей (AC4)', () => {
  it('одноразовое расписание не называет частоту', () => {
    expect(describeRecurrence(null)).toBe(COPY.schedule.noRecurrence);
  });

  it('ежедневное с интервалом и без завершения', () => {
    expect(describeRecurrence({ frequency: 'DAILY', interval: 1, end: null })).toBe(
      COPY.schedule.everyDay,
    );
    expect(describeRecurrence({ frequency: 'DAILY', interval: 2, end: null })).toBe(
      COPY.schedule.everyNDays(2),
    );
    expect(describeRecurrence({ frequency: 'DAILY', interval: 5, end: null })).toBe(
      COPY.schedule.everyNDays(5),
    );
  });

  it('еженедельное перечисляет дни в порядке значения', () => {
    expect(
      describeRecurrence({ frequency: 'WEEKLY', interval: 2, weekdays: ['MO'], end: null }),
    ).toBe('every 2 weeks, Mon');
    expect(
      describeRecurrence({
        frequency: 'WEEKLY',
        interval: 1,
        weekdays: ['MO', 'WE'],
        end: null,
      }),
    ).toBe('every week, Mon, Wed');
  });

  it('ежемесячное с датой окончания включительно', () => {
    expect(
      describeRecurrence({
        frequency: 'MONTHLY',
        interval: 1,
        end: { untilDate: '2026-12-31' },
      }),
    ).toBe('monthly, until 12/31/2026');
  });

  it('завершение по числу повторений', () => {
    expect(
      describeRecurrence({ frequency: 'MONTHLY', interval: 3, end: { count: 4 } }),
    ).toBe('every 3 months, 4 times');
    expect(describeRecurrence({ frequency: 'DAILY', interval: 1, end: { count: 1 } })).toBe(
      'every day, 1 time',
    );
  });

  it('неизвестная частота не притворяется известной (AD-38)', () => {
    expect(
      describeRecurrence({ frequency: 'YEARLY', interval: 1, end: null } as unknown as Recurrence),
    ).toBe(COPY.schedule.unknownFrequency);
  });

  it('неизвестный день недели печатается кодом, а не выдуманной подписью', () => {
    expect(
      describeRecurrence({
        frequency: 'WEEKLY',
        interval: 1,
        weekdays: ['XX'],
        end: null,
      } as unknown as Recurrence),
    ).toBe('every week, XX');
  });

  it('не воспроизводит даты серии: в тексте только поля', () => {
    const text = describeRecurrence({
      frequency: 'WEEKLY',
      interval: 2,
      weekdays: ['MO'],
      end: { untilDate: '2026-12-31' },
    });

    // Дат, которых нет в полях, в описании быть не может: клиент их не считает.
    expect(text).not.toContain('2026-10-19');
    expect(text).not.toContain('2026-11-02');
    expect(text).toContain('12/31/2026');
  });
});

describe('describeSchedule: дата, зона и правило', () => {
  it('собирает подтверждённое описание из полей', () => {
    expect(
      describeSchedule({
        startDate: '2026-10-07',
        timezone: 'Europe/Warsaw',
        recurrence: { frequency: 'WEEKLY', interval: 2, weekdays: ['MO'], end: null },
      }),
    ).toBe('From 10/07/2026 · Europe/Warsaw · every 2 weeks, Mon');
  });

  it('для одноразового называет отсутствие повторения', () => {
    expect(
      describeSchedule({ startDate: '2026-10-07', timezone: 'UTC', recurrence: null }),
    ).toBe('From 10/07/2026 · UTC · no recurrence');
  });
});

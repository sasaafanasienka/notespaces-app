import { describe, expect, it } from 'vitest';

import type { Recurrence } from '@/shared/api';

import {
  describeRecurrence,
  describeSchedule,
  formatCalendarDate,
  pluralRu,
} from '../scheduleSummary';

/**
 * Описание расписания из полей (E7-S5, AC4; AD-14, AD-40).
 *
 * Что доказывается: текст собирается из `frequency`/`interval`/`weekdays`/`end`/
 * `startDate` и не содержит ни одной вычисленной даты; `YYYY-MM-DD` печатается
 * как `дд.мм.гггг` перестановкой частей строки (смена TZ устройства не двигает
 * цифры); неизвестная частота не притворяется `DAILY`.
 */

describe('formatCalendarDate: строка, а не дата (AD-40)', () => {
  it('печатает день, месяц и год без Date', () => {
    expect(formatCalendarDate('2026-12-31')).toBe('31.12.2026');
    expect(formatCalendarDate('2026-10-07')).toBe('07.10.2026');
  });

  it('значение вне формы возвращает как есть, а не «дата неизвестна»', () => {
    expect(formatCalendarDate('2026-1-1')).toBe('2026-1-1');
    expect(formatCalendarDate('')).toBe('');
  });
});

describe('pluralRu: одна форма числительного на весь экран', () => {
  it('выбирает день/дня/дней', () => {
    const forms: Array<[number, string]> = [
      [1, 'день'],
      [2, 'дня'],
      [4, 'дня'],
      [5, 'дней'],
      [11, 'дней'],
      [12, 'дней'],
      [21, 'день'],
      [22, 'дня'],
      [25, 'дней'],
      [101, 'день'],
      [111, 'дней'],
    ];

    for (const [count, expected] of forms) {
      expect(pluralRu(count, 'день', 'дня', 'дней'), `count=${count}`).toBe(expected);
    }
  });
});

describe('describeRecurrence: правило из полей (AC4)', () => {
  it('одноразовое расписание не называет частоту', () => {
    expect(describeRecurrence(null)).toBe('без повторения');
  });

  it('ежедневное с интервалом и без завершения', () => {
    expect(describeRecurrence({ frequency: 'DAILY', interval: 1, end: null })).toBe('каждый день');
    expect(describeRecurrence({ frequency: 'DAILY', interval: 2, end: null })).toBe(
      'каждые 2 дня',
    );
    expect(describeRecurrence({ frequency: 'DAILY', interval: 5, end: null })).toBe(
      'каждые 5 дней',
    );
  });

  it('еженедельное перечисляет дни в порядке значения', () => {
    expect(
      describeRecurrence({ frequency: 'WEEKLY', interval: 2, weekdays: ['MO'], end: null }),
    ).toBe('каждые 2 недели, пн');
    expect(
      describeRecurrence({
        frequency: 'WEEKLY',
        interval: 1,
        weekdays: ['MO', 'WE'],
        end: null,
      }),
    ).toBe('каждую неделю, пн, ср');
  });

  it('ежемесячное с датой окончания включительно', () => {
    expect(
      describeRecurrence({
        frequency: 'MONTHLY',
        interval: 1,
        end: { untilDate: '2026-12-31' },
      }),
    ).toBe('ежемесячно, до 31.12.2026');
  });

  it('завершение по числу повторений', () => {
    expect(
      describeRecurrence({ frequency: 'MONTHLY', interval: 3, end: { count: 4 } }),
    ).toBe('каждые 3 месяца, 4 раза');
    expect(describeRecurrence({ frequency: 'DAILY', interval: 1, end: { count: 1 } })).toBe(
      'каждый день, 1 раз',
    );
  });

  it('неизвестная частота не притворяется известной (AD-38)', () => {
    expect(
      describeRecurrence({ frequency: 'YEARLY', interval: 1, end: null } as unknown as Recurrence),
    ).toBe('повторение (частота не распознана)');
  });

  it('неизвестный день недели печатается кодом, а не выдуманной подписью', () => {
    expect(
      describeRecurrence({
        frequency: 'WEEKLY',
        interval: 1,
        weekdays: ['XX'],
        end: null,
      } as unknown as Recurrence),
    ).toBe('каждую неделю, XX');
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
    expect(text).toContain('31.12.2026');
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
    ).toBe('С 07.10.2026 · Europe/Warsaw · каждые 2 недели, пн');
  });

  it('для одноразового называет отсутствие повторения', () => {
    expect(
      describeSchedule({ startDate: '2026-10-07', timezone: 'UTC', recurrence: null }),
    ).toBe('С 07.10.2026 · UTC · без повторения');
  });
});

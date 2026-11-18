/**
 * Conformance фикстур `recurrence` контракта (E7-S5, AC1; AD-14, AD-44).
 *
 * Что доказывается: три трассы `contracts/fixtures.yaml` — это **формы**
 * `Recurrence`, и клиентский валидатор принимает их все три. Даты из фикстур
 * (`firstDates`, `dates`) не воспроизводятся и не сравниваются: календарная
 * семантика серии (`WEEKLY` с нулевой неделей, `MONTHLY` без 31-го, `untilDate`
 * включительно) принадлежит серверу, и клиент, посчитав её, разошёлся бы с
 * контрактом на первом же коротком месяце (AD-14).
 *
 * Поэтому тест утверждает «форма принята», а не «даты совпали»: ожидания вида
 * `firstDates` здесь отсутствуют намеренно, а присутствие дат в выводе
 * валидатора проверяется отрицанием.
 *
 * YAML-парсера в стеке нет и не появляется (инвариант «новых зависимостей нет»),
 * поэтому файл читается как текст: пропавшая или переписанная строка фикстуры
 * валит `npm run ci`, а транскрипция правил ниже обязана остаться ей верной.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { describeRecurrence } from '@/entities/schedule/model/scheduleSummary';
import { validateRecurrenceShape } from '@/entities/schedule/model/recurrenceForm';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const FIXTURES = join(PROJECT_ROOT, 'contracts', 'fixtures.yaml');

const YAML = readFileSync(FIXTURES, 'utf8');

/** Три правила `recurrence` фикстур: только форма, без дат. */
const CONTRACT_RULES: ReadonlyArray<{
  readonly name: string;
  readonly rule: unknown;
}> = [
  {
    name: 'weekly interval anchor after partial week',
    rule: { frequency: 'WEEKLY', interval: 2, weekdays: ['MO'] },
  },
  {
    name: 'monthly skips missing month-day',
    rule: { frequency: 'MONTHLY', interval: 1, end: { count: 4 } },
  },
  {
    name: 'inclusive until date',
    rule: { frequency: 'DAILY', interval: 2, end: { untilDate: '2026-10-30' } },
  },
];

/** Даты фикстур: они серверные и клиентом не воспроизводятся. */
const SERVER_SIDE_DATES = [
  '2026-10-19',
  '2026-11-02',
  '2026-11-16',
  '2027-01-31',
  '2027-03-31',
  '2027-05-31',
  '2027-07-31',
  '2026-10-26',
  '2026-10-28',
  '2026-10-30',
];

describe('фикстуры recurrence: транскрипция верна контракту', () => {
  it('находит все три трассы и их поля в файле контракта', () => {
    for (const trace of [
      'name: weekly interval anchor after partial week',
      'name: monthly skips missing month-day',
      'name: inclusive until date',
    ]) {
      expect(YAML, trace).toContain(trace);
    }

    // Даты тоже транскрибированы — значит, файл прочитан, а не «примерно тот».
    for (const date of SERVER_SIDE_DATES) {
      expect(YAML, date).toContain(date);
    }

    // Идентификатор occurrence называет сервер: клиент его не синтезирует.
    expect(YAML).toContain('firstOccurrenceId:');
  });

  it('правила в фикстуре — ровно те формы, что транскрибированы', () => {
    expect(YAML).toContain('      frequency: WEEKLY\n      interval: 2\n      weekdays: [MO]');
    expect(YAML).toContain('      frequency: MONTHLY\n      interval: 1\n      end:\n        count: 4');
    expect(YAML).toContain(
      '      frequency: DAILY\n      interval: 2\n      end:\n        untilDate: 2026-10-30',
    );
  });
});

describe('валидатор принимает три формы фикстур (AC1)', () => {
  it('WEEKLY с weekdays — валидная форма', () => {
    expect(validateRecurrenceShape(CONTRACT_RULES[0]?.rule)).toEqual([]);
  });

  it('MONTHLY с count — валидная форма', () => {
    expect(validateRecurrenceShape(CONTRACT_RULES[1]?.rule)).toEqual([]);
  });

  it('DAILY с untilDate — валидная форма', () => {
    expect(validateRecurrenceShape(CONTRACT_RULES[2]?.rule)).toEqual([]);
  });

  it('проверяется форма, а не календарь: несуществующая дата отвергается', () => {
    // Та же форма, но 31 февраля: контракт (`format: date`) такого дня не знает.
    // Это проверка существования даты, а не расчёт серии.
    const issues = validateRecurrenceShape({
      frequency: 'DAILY',
      interval: 2,
      end: { untilDate: '2026-02-30' },
    });

    expect(issues.map((entry) => entry.code)).toEqual(['INVALID_UNTIL_DATE']);
  });
});

describe('даты фикстур не воспроизводятся (AD-14)', () => {
  it('описание правила не содержит ни одной даты серии', () => {
    for (const { name, rule } of CONTRACT_RULES) {
      const text = describeRecurrence(rule as never);

      for (const date of SERVER_SIDE_DATES) {
        expect(text, `${name}: ${date}`).not.toContain(date);
      }
    }
  });

  it('валидатор возвращает только отказы и ничего не добавляет', () => {
    const issues = validateRecurrenceShape(CONTRACT_RULES[0]?.rule);
    const serialized = JSON.stringify(issues);

    for (const date of SERVER_SIDE_DATES) {
      expect(serialized).not.toContain(date);
    }
  });

  it('описание собирается из полей правила, а не из дат', () => {
    expect(describeRecurrence(CONTRACT_RULES[0]?.rule as never)).toBe(
      'every 2 weeks, Mon',
    );
    expect(describeRecurrence(CONTRACT_RULES[1]?.rule as never)).toBe(
      'monthly, 4 times',
    );
    expect(describeRecurrence(CONTRACT_RULES[2]?.rule as never)).toBe(
      'every 2 days, until 10/30/2026',
    );
  });
});

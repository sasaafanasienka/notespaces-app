/**
 * Бюджет сессии prefetch (E2-S5, AC3; AD-54).
 *
 * Проверяется главное свойство бюджета: он останавливает **следующий** запрос, а
 * не тот, который уже уложился в предел. Отсюда «последний запрос, уложившийся в
 * бюджет, выполняется, следующий — нет» — граница проверяется точно, на равном
 * остатке и на остатке «чуть меньше нужного».
 *
 * Учёт — байты `update` (тело), а не длина base64: значение приходит аргументом,
 * поэтому тест выражает именно то, что считает движок.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_SESSION_BUDGET_BYTES } from '@/shared/config';

import {
  createSessionBudget,
  getSessionBudget,
  setSessionBudget,
} from '../sessionBudget';

afterEach(() => {
  // Счётчик процесса общий: тест обязан вернуть его в исходное состояние.
  setSessionBudget(null);
});

describe('session budget: boundary (AC3)', () => {
  it('uses 12 MiB by default', () => {
    const budget = createSessionBudget();

    expect(budget.getSnapshot().budgetBytes).toBe(CONTENT_SESSION_BUDGET_BYTES);
    expect(budget.canStart()).toBe(true);
    expect(budget.getSnapshot().spentBytes).toBe(0);
  });

  it('runs the last request that fits and stops the next one', () => {
    const budget = createSessionBudget({ budgetBytes: 1_000 });

    expect(budget.canStart()).toBe(true);
    budget.record(500);
    expect(budget.canStart()).toBe(true);

    budget.record(500);
    // Ровно на границе: этот запрос выполнился, следующий — нет.
    expect(budget.canStart()).toBe(false);
    expect(budget.getSnapshot()).toMatchObject({
      spentBytes: 1_000,
      remainingBytes: 0,
      exhausted: true,
      requests: 2,
    });
  });

  it('stops after a request that overshot the budget', () => {
    const budget = createSessionBudget({ budgetBytes: 1_000 });

    budget.record(900);
    expect(budget.canStart()).toBe(true);

    budget.record(900);
    expect(budget.canStart()).toBe(false);
    expect(budget.getSnapshot().spentBytes).toBe(1_800);
    expect(budget.getSnapshot().remainingBytes).toBe(0);
  });

  it('counts a 304 as a request without spending bytes', () => {
    const budget = createSessionBudget({ budgetBytes: 1_000 });

    budget.record(0);

    expect(budget.getSnapshot()).toMatchObject({ spentBytes: 0, requests: 1 });
    expect(budget.canStart()).toBe(true);
  });
});

describe('session budget: reset and garbage (AC3)', () => {
  it('resets the counter on request', () => {
    const budget = createSessionBudget({ budgetBytes: 100 });
    budget.record(100);
    expect(budget.canStart()).toBe(false);

    budget.reset();

    expect(budget.canStart()).toBe(true);
    expect(budget.getSnapshot()).toMatchObject({ spentBytes: 0, requests: 0 });
  });

  it('ignores non-finite and negative byte counts', () => {
    const budget = createSessionBudget({ budgetBytes: 100 });

    budget.record(Number.NaN);
    budget.record(-50);
    budget.record(Number.POSITIVE_INFINITY);

    expect(budget.getSnapshot().spentBytes).toBe(0);
    // Запросы при этом учтены: счётчик запросов не зависит от размера тела.
    expect(budget.getSnapshot().requests).toBe(3);
  });

  it('notifies the caller with the new counters', () => {
    const seen: number[] = [];
    const budget = createSessionBudget({
      budgetBytes: 100,
      onChange: (snapshot) => seen.push(snapshot.spentBytes),
    });

    budget.record(10);
    budget.record(20);
    budget.reset();

    expect(seen).toEqual([10, 30, 0]);
  });
});

describe('session budget: process singleton (AC3)', () => {
  it('shares one counter across screen lifetimes', () => {
    const first = getSessionBudget();

    first.record(100);

    // Уход с экрана и возврат не должны обнулять израсходованное: иначе лимит
    // 12 MiB обходился бы прокруткой туда и обратно.
    expect(getSessionBudget()).toBe(first);
    expect(getSessionBudget().getSnapshot().spentBytes).toBe(100);
  });

  it('starts from zero again after the counter is replaced', () => {
    getSessionBudget().record(50);
    setSessionBudget(null);

    expect(getSessionBudget().getSnapshot().spentBytes).toBe(0);
  });

  it('keeps the default budget on the process counter', () => {
    expect(getSessionBudget().getSnapshot().budgetBytes).toBe(
      CONTENT_SESSION_BUDGET_BYTES,
    );
  });
});

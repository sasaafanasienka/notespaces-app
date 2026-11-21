/**
 * Жизненный цикл области: один предикат на все вопросы «можно ли» (AD-38).
 *
 * Покрывается ровно то, ради чего предикат вынесен: известные значения контракта
 * и незнакомое (`'ARCHIVED'`), которое обязано отвечать «нет», а не падать и не
 * угадываться. Опечатка в литерале теперь возможна только здесь, и падает она
 * этим тестом, а не тишиной во всех бейджах сразу.
 */

import { describe, expect, it } from 'vitest';

import { isRestorableLifecycle, RESTORABLE_LIFECYCLE } from '@/shared/api';

describe('isRestorableLifecycle: единственное значение «можно вернуться»', () => {
  it('READY — восстановимая папка', () => {
    expect(RESTORABLE_LIFECYCLE).toBe('READY');
    expect(isRestorableLifecycle('READY')).toBe(true);
  });

  it('DELETING и TOMBSTONED — не восстановимые', () => {
    expect(isRestorableLifecycle('DELETING')).toBe(false);
    expect(isRestorableLifecycle('TOMBSTONED')).toBe(false);
  });

  it('незнакомое значение — «нет», а не исключение (AD-38)', () => {
    expect(isRestorableLifecycle('ARCHIVED')).toBe(false);
    expect(isRestorableLifecycle('')).toBe(false);
  });
});

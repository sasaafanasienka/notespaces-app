/**
 * Хранилище выбора активного workspace (E8-S6, AC1, AC4; AD-24, AD-37, AD-41).
 *
 * Доказывается без React и без БД:
 * - выбор один на процесс и виден всем подписчикам;
 * - повторный выбор той же области не уведомляет (лишний рендер двух экранов не
 *   появляется), а смена имени той же области — уведомляет: список областей
 *   перечитывается запросом и может принести новое имя (AD-51);
 * - `reset` забывает выбор, а `getSnapshot` возвращает ту же ссылку, пока выбор не
 *   изменился (требование `useSyncExternalStore`);
 * - в модуле нет ни базы, ни сети, ни сессии — переключению нечем сбросить
 *   состояние (AC2).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  getWorkspaceSelection,
  resetWorkspaceSelection,
  selectWorkspace,
  subscribeWorkspaceSelection,
} from '../activeWorkspaceSelection';

/** Пара областей, между которыми переключается пользователь (AC1). */
const PERSONAL = { workspaceId: '01JPERSONAL000000000000001', name: 'Личная', kind: 'PERSONAL' } as const;
const SHARED = { workspaceId: '01JSHARED00000000000000001', name: 'Дача', kind: 'SHARED' } as const;

afterEach(() => {
  // Хранилище живёт на процесс: без сброса следующий тест увидел бы чужой выбор.
  resetWorkspaceSelection();
  vi.restoreAllMocks();
});

describe('выбор активного workspace (AC1, AC4)', () => {
  it('до выбора состояние пустое: активна PERSONAL по умолчанию', () => {
    expect(getWorkspaceSelection()).toBeNull();
  });

  it('выбор виден подписчику сразу и один раз', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkspaceSelection(listener);

    selectWorkspace(SHARED);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(getWorkspaceSelection()).toEqual(SHARED);

    unsubscribe();
  });

  it('повторный выбор той же области не уведомляет', () => {
    selectWorkspace(SHARED);

    const listener = vi.fn();
    subscribeWorkspaceSelection(listener);

    selectWorkspace({ ...SHARED });

    expect(listener).not.toHaveBeenCalled();
  });

  it('новое имя той же области применяется: список читается заново (AD-51)', () => {
    selectWorkspace(SHARED);
    const listener = vi.fn();
    subscribeWorkspaceSelection(listener);

    selectWorkspace({ ...SHARED, name: 'Дача у озера' });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(getWorkspaceSelection()?.name).toBe('Дача у озера');
  });

  it('переключение меняет выбор и не требует сброса (AC2)', () => {
    selectWorkspace(SHARED);
    selectWorkspace(PERSONAL);

    expect(getWorkspaceSelection()).toEqual(PERSONAL);
  });

  it('снимок стабилен, пока выбор не изменился (useSyncExternalStore)', () => {
    selectWorkspace(SHARED);

    const first = getWorkspaceSelection();
    const second = getWorkspaceSelection();

    expect(first).toBe(second);
    // И после «того же» выбора ссылка не пересоздаётся.
    selectWorkspace({ ...SHARED });
    expect(getWorkspaceSelection()).toBe(first);
  });

  it('отписка прекращает уведомления', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeWorkspaceSelection(listener);
    unsubscribe();

    selectWorkspace(SHARED);

    expect(listener).not.toHaveBeenCalled();
  });
});

describe('забывание выбора (AC4)', () => {
  it('reset забывает выбор и уведомляет один раз', () => {
    selectWorkspace(SHARED);
    const listener = vi.fn();
    subscribeWorkspaceSelection(listener);

    resetWorkspaceSelection();

    expect(getWorkspaceSelection()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('reset без выбора ничего не уведомляет', () => {
    const listener = vi.fn();
    subscribeWorkspaceSelection(listener);

    resetWorkspaceSelection();

    expect(listener).not.toHaveBeenCalled();
  });
});

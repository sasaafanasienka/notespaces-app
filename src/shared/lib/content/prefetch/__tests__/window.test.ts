/**
 * Окно prefetch — чистая функция (E2-S5, AC1).
 *
 * Проверяются ровно те свойства, которые AC1 называет поимённо: пустой вход,
 * всё уже скачано, окно у конца списка, меньше восьми видимых строк, повторный
 * вызов с тем же входом. Плюс два свойства, без которых окно ломается на
 * реальных данных: дубли (видимый id повторно в «впереди») и потолок 64 id.
 *
 * Ни базы, ни сети, ни таймеров: функция детерминирована и не имеет права их
 * требовать (AC10).
 */

import { describe, expect, it } from 'vitest';

import {
  CONTENT_PREFETCH_AHEAD_SCREENS,
  CONTENT_PREFETCH_MAX_IDS,
  CONTENT_PREFETCH_MIN_SCREEN_ROWS,
} from '@/shared/config';

import { computePrefetchWindow, type PrefetchWindowRow } from '../window';

/** Строки списка: `count` штук, все `READY`. */
function rows(count: number, prefix = 'note'): PrefetchWindowRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index + 1}`,
    ready: true,
  }));
}

function ids(list: readonly PrefetchWindowRow[]): string[] {
  return list.map((row) => row.id);
}

describe('computePrefetchWindow: boundaries (AC1)', () => {
  it('returns an empty window for an empty list', () => {
    expect(computePrefetchWindow({ rows: [], visibleIds: ['note-1'] })).toEqual([]);
  });

  it('returns an empty window when nothing is visible', () => {
    expect(computePrefetchWindow({ rows: rows(25), visibleIds: [] })).toEqual([]);
  });

  it('returns an empty window when the visible ids are not in the list', () => {
    // Кадр сразу после смены проекции: id пришли из прошлой выборки. Начинать
    // качать с начала списка здесь нельзя — это не то, что видит пользователь.
    expect(
      computePrefetchWindow({ rows: rows(5), visibleIds: ['ghost-1', 'ghost-2'] }),
    ).toEqual([]);
  });

  it('returns an empty window when every visible id is already downloaded', () => {
    const list = rows(25);
    const visibleIds = ids(list.slice(0, 10));

    expect(
      computePrefetchWindow({
        rows: list,
        visibleIds,
        downloadedIds: ids(list),
      }),
    ).toEqual([]);
  });

  it('keeps the window at the end of the list', () => {
    const list = rows(25);
    // Видимы последние пять строк: впереди ничего нет, окно — только они.
    const visibleIds = ids(list.slice(20));

    expect(computePrefetchWindow({ rows: list, visibleIds })).toEqual(visibleIds);
  });
});

describe('computePrefetchWindow: screen arithmetic (AC1)', () => {
  it('uses the visible count as the screen size when it exceeds the minimum', () => {
    const list = rows(100);
    const visibleIds = ids(list.slice(0, 10));

    const window = computePrefetchWindow({ rows: list, visibleIds });

    // 10 видимых + 2 экрана по 10 = 30.
    expect(window).toHaveLength(10 + 2 * 10);
    expect(window.slice(0, 10)).toEqual(visibleIds);
    expect(window[10]).toBe('note-11');
  });

  it('never uses a screen smaller than the configured minimum', () => {
    const list = rows(100);
    // Видимы три строки: экран всё равно восемь, иначе окно в 3 строки не
    // опережало бы скролл.
    const visibleIds = ids(list.slice(0, 3));

    const window = computePrefetchWindow({ rows: list, visibleIds });

    expect(CONTENT_PREFETCH_MIN_SCREEN_ROWS).toBe(8);
    expect(window).toHaveLength(3 + CONTENT_PREFETCH_AHEAD_SCREENS * 8);
    expect(window.slice(3)).toEqual(ids(list.slice(3, 3 + 16)));
  });

  it('does not exceed the window cap', () => {
    const list = rows(500);
    const visibleIds = ids(list.slice(0, 40));

    const window = computePrefetchWindow({ rows: list, visibleIds });

    expect(window).toHaveLength(CONTENT_PREFETCH_MAX_IDS);
    expect(window[0]).toBe('note-1');
    expect(window[CONTENT_PREFETCH_MAX_IDS - 1]).toBe(
      `note-${CONTENT_PREFETCH_MAX_IDS}`,
    );
  });

  it('honours explicit options instead of the config defaults', () => {
    const list = rows(30);
    const visibleIds = ids(list.slice(0, 2));

    const window = computePrefetchWindow({
      rows: list,
      visibleIds,
      aheadScreens: 1,
      minScreenRows: 4,
      maxIds: 8,
    });

    expect(window).toEqual(['note-1', 'note-2', 'note-3', 'note-4', 'note-5', 'note-6']);
  });
});

describe('computePrefetchWindow: filters and duplicates (AC1)', () => {
  it('skips rows that are not READY', () => {
    const list = rows(12).map((row, index) =>
      index % 2 === 0 ? { ...row, ready: false } : row,
    );
    const visibleIds = ['note-1', 'note-2'];

    const window = computePrefetchWindow({ rows: list, visibleIds });

    // Чётные строки (note-2, note-4, ...) — единственные `READY`; нечётные
    // (`note-1`, `note-3`, ...) в окно попадать не должны.
    expect(window.every((id) => Number(id.slice('note-'.length)) % 2 === 0)).toBe(true);
    expect(window[0]).toBe('note-2');
  });

  it('skips downloaded rows without losing the window depth', () => {
    const list = rows(30);
    const visibleIds = ids(list.slice(0, 8));
    // Первые два «впереди» уже скачаны: окно обязано добрать следующие, а не
    // укоротиться.
    const window = computePrefetchWindow({
      rows: list,
      visibleIds,
      downloadedIds: ['note-9', 'note-10'],
    });

    expect(window).toHaveLength(8 + 16);
    expect(window).not.toContain('note-9');
    expect(window).not.toContain('note-10');
    expect(window).toContain('note-25');
  });

  it('has no duplicates when visible ids repeat or overlap the lookahead', () => {
    const list = rows(50);
    const visibleIds = ['note-1', 'note-2', 'note-2', 'note-3'];

    const window = computePrefetchWindow({ rows: list, visibleIds });

    expect(new Set(window).size).toBe(window.length);
    expect(window.slice(0, 3)).toEqual(['note-1', 'note-2', 'note-3']);
  });

  it('keeps list order even when visible ids arrive shuffled', () => {
    const list = rows(20);
    const visibleIds = ['note-3', 'note-1', 'note-2'];

    const window = computePrefetchWindow({ rows: list, visibleIds });

    expect(window.slice(0, 3)).toEqual(['note-1', 'note-2', 'note-3']);
  });
});

describe('computePrefetchWindow: determinism (AC1)', () => {
  it('returns the same window for the same input', () => {
    const list = rows(64);
    const visibleIds = ids(list.slice(12, 20));

    const first = computePrefetchWindow({ rows: list, visibleIds });
    const second = computePrefetchWindow({ rows: list, visibleIds });

    expect(second).toEqual(first);
  });

  it('does not mutate its input', () => {
    const list = rows(10);
    const visibleIds = ids(list.slice(0, 2));
    const snapshot = JSON.stringify({ list, visibleIds });

    computePrefetchWindow({ rows: list, visibleIds });

    expect(JSON.stringify({ list, visibleIds })).toBe(snapshot);
  });
});

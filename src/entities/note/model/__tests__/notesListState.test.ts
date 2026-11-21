import { describe, expect, it } from 'vitest';

import { SchemaNewerThanAppError, type NoteProjection } from '@/shared/lib/storage';
import {
  appendUniqueRows,
  createInitialNotesListState,
  describeLoadError,
  notesListReducer,
  readFailureKind,
  resolveNotesListScope,
} from '../notesListState';

function makeNote(id: string, overrides: Partial<NoteProjection> = {}): NoteProjection {
  return {
    id,
    workspaceId: 'ws-test',
    type: 'TEXT',
    lifecycle: 'READY',
    noteGeneration: 1,
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    title: null,
    rawJson: '{}',
    ...overrides,
  };
}

describe('notesListReducer', () => {
  it('starts in loading with no rows, no cursor and no data to load more', () => {
    const state = createInitialNotesListState();

    // Переписано в E6-S8: у состояния появились черновики outbox (`drafts`), и
    // начальное значение — пустой набор, а не отсутствие поля (AC1).
    expect(state).toEqual({
      status: 'loading',
      rows: [],
      drafts: [],
      cursor: null,
      hasMore: false,
      loadingMore: false,
      error: null,
      failureKind: null,
      total: null,
    });
  });

  it('keeps the first page and announces more pages by cursor', () => {
    const first = notesListReducer(createInitialNotesListState(), {
      type: 'firstRequested',
    });
    const loaded = notesListReducer(first, {
      type: 'pageLoaded',
      rows: [makeNote('a'), makeNote('b')],
      nextCursor: 'cursor-2',
    });

    expect(loaded.status).toBe('ready');
    expect(loaded.rows.map((row) => row.id)).toEqual(['a', 'b']);
    expect(loaded.cursor).toBe('cursor-2');
    expect(loaded.hasMore).toBe(true);
    expect(loaded.loadingMore).toBe(false);
    expect(loaded.error).toBeNull();
  });

  it('stores the total of rows separately from the first page', () => {
    const loaded = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [makeNote('a')],
      nextCursor: null,
    });
    // Подпись «Всего» приходит вторым запросом и не задерживает страницу.
    expect(loaded.total).toBeNull();

    const counted = notesListReducer(loaded, { type: 'totalLoaded', total: 1000 });

    expect(counted.total).toBe(1000);
    expect(counted.rows).toBe(loaded.rows);
    expect(counted.status).toBe('ready');
  });

  it('keeps the same state when the total does not change', () => {
    const counted = notesListReducer(createInitialNotesListState(), {
      type: 'totalLoaded',
      total: 1000,
    });

    expect(notesListReducer(counted, { type: 'totalLoaded', total: 1000 })).toBe(counted);
  });

  it('goes to empty (not "no notes" over skeletons) when the first page is empty', () => {
    const loaded = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [],
      nextCursor: null,
    });

    expect(loaded.status).toBe('empty');
    expect(loaded.rows).toEqual([]);
    expect(loaded.hasMore).toBe(false);
  });

  it('keeps the shown rows when a refresh is requested', () => {
    const ready = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [makeNote('a'), makeNote('b')],
      nextCursor: null,
    });

    const refreshing = notesListReducer(ready, { type: 'refreshRequested' });

    expect(refreshing.status).toBe('ready');
    expect(refreshing.rows).toBe(ready.rows);
    expect(refreshing.error).toBeNull();
  });

  it('replaces rows when the refreshed first page arrives', () => {
    const ready = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [makeNote('a'), makeNote('b')],
      nextCursor: 'cursor-2',
    });

    const refreshed = notesListReducer(ready, {
      type: 'pageLoaded',
      rows: [makeNote('c')],
      nextCursor: null,
      replace: true,
    });

    expect(refreshed.rows.map((row) => row.id)).toEqual(['c']);
    expect(refreshed.hasMore).toBe(false);
  });

  it('never flickers back to loading or clears rows while loading more', () => {    const ready = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [makeNote('a')],
      nextCursor: 'cursor-2',
    });

    const loadingMore = notesListReducer(ready, { type: 'moreRequested' });

    expect(loadingMore.status).toBe('ready');
    expect(loadingMore.rows).toBe(ready.rows);
    expect(loadingMore.loadingMore).toBe(true);
  });

  it('ignores a duplicate loadMore request instead of returning a new state', () => {
    const ready = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [makeNote('a')],
      nextCursor: 'cursor-2',
    });
    const loadingMore = notesListReducer(ready, { type: 'moreRequested' });

    expect(notesListReducer(loadingMore, { type: 'moreRequested' })).toBe(loadingMore);
  });

  it('refuses to load more when the page list is exhausted', () => {
    const ready = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [makeNote('a')],
      nextCursor: null,
    });

    expect(ready.hasMore).toBe(false);
    expect(notesListReducer(ready, { type: 'moreRequested' })).toBe(ready);
  });

  it('refuses to load more from empty and error states', () => {
    const empty = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [],
      nextCursor: null,
    });
    const failed = notesListReducer(createInitialNotesListState(), {
      type: 'failed',
      message: 'boom',
    });

    expect(notesListReducer(empty, { type: 'moreRequested' })).toBe(empty);
    expect(notesListReducer(failed, { type: 'moreRequested' })).toBe(failed);
  });

  it('appends the next page without duplicates and keeps the existing order', () => {
    const ready = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [makeNote('a'), makeNote('b')],
      nextCursor: 'cursor-2',
    });
    const loadingMore = notesListReducer(ready, { type: 'moreRequested' });
    const appended = notesListReducer(loadingMore, {
      type: 'pageLoaded',
      rows: [makeNote('b'), makeNote('c')],
      nextCursor: null,
    });

    expect(appended.rows.map((row) => row.id)).toEqual(['a', 'b', 'c']);
    expect(appended.hasMore).toBe(false);
    expect(appended.loadingMore).toBe(false);
  });

  it('goes to error and keeps the message when the first page fails', () => {
    const failed = notesListReducer(createInitialNotesListState(), {
      type: 'failed',
      message: 'disk is on fire',
    });

    expect(failed.status).toBe('error');
    expect(failed.error).toBe('disk is on fire');
    expect(failed.rows).toEqual([]);
    expect(failed.loadingMore).toBe(false);
  });

  it('keeps rows and status ready when only the next page fails', () => {
    const ready = notesListReducer(createInitialNotesListState(), {
      type: 'pageLoaded',
      rows: [makeNote('a')],
      nextCursor: 'cursor-2',
    });
    const loadingMore = notesListReducer(ready, { type: 'moreRequested' });
    const failed = notesListReducer(loadingMore, { type: 'failed', message: 'timeout' });

    expect(failed.status).toBe('ready');
    expect(failed.rows).toBe(ready.rows);
    expect(failed.error).toBe('timeout');
    expect(failed.loadingMore).toBe(false);
    expect(failed.hasMore).toBe(true);
  });

  it('starts the retry from a clean slate and clears the previous error', () => {
    const failed = notesListReducer(createInitialNotesListState(), {
      type: 'failed',
      message: 'boom',
    });
    const retried = notesListReducer(failed, { type: 'firstRequested' });

    expect(retried.status).toBe('loading');
    expect(retried.rows).toEqual([]);
    expect(retried.cursor).toBeNull();
    expect(retried.error).toBeNull();
    expect(retried.failureKind).toBeNull();
  });

  it('marks a failure as retryable unless the cause says otherwise (E3H-S4, AC1)', () => {
    const retryable = notesListReducer(createInitialNotesListState(), {
      type: 'failed',
      message: 'disk I/O error',
    });
    const terminal = notesListReducer(createInitialNotesListState(), {
      type: 'failed',
      message: 'schema is newer',
      failureKind: 'restart-required',
    });

    expect(retryable.failureKind).toBe('retry');
    expect(terminal.failureKind).toBe('restart-required');
    // Текст отказа остаётся в состоянии: страница решает, показывать ли его.
    expect(terminal.error).toBe('schema is newer');
  });

  it('clears the failure kind when a page finally loads (E3H-S4, AC1)', () => {
    const failed = notesListReducer(createInitialNotesListState(), {
      type: 'failed',
      message: 'disk I/O error',
    });
    const loaded = notesListReducer(failed, {
      type: 'pageLoaded',
      rows: [makeNote('a')],
      nextCursor: null,
    });

    expect(loaded.status).toBe('ready');
    expect(loaded.error).toBeNull();
    expect(loaded.failureKind).toBeNull();
  });
});

describe('appendUniqueRows', () => {
  it('returns the same array when nothing new arrives', () => {
    const rows = [makeNote('a')];

    expect(appendUniqueRows(rows, [makeNote('a')])).toBe(rows);
    expect(appendUniqueRows(rows, [])).toBe(rows);
  });

  it('drops duplicates inside the incoming page too', () => {
    const merged = appendUniqueRows([], [makeNote('a'), makeNote('a'), makeNote('b')]);

    expect(merged.map((row) => row.id)).toEqual(['a', 'b']);
  });
});

describe('describeLoadError', () => {
  it('uses the message of a real error', () => {
    expect(describeLoadError(new Error('database is locked'))).toBe('database is locked');
  });

  it('falls back to a non-empty text for unknown rejections', () => {
    expect(describeLoadError(undefined)).not.toBe('');
    expect(describeLoadError('   ')).not.toBe('');
    expect(describeLoadError(new Error('  '))).not.toBe('');
  });
});

describe('readFailureKind (E3H-S4, AC2)', () => {
  it('treats a database newer than the app as terminal', () => {
    expect(readFailureKind(new SchemaNewerThanAppError(4, 3))).toBe('restart-required');

    // Тот же класс из другого экземпляра модуля: проверка по имени, а не только
    // по прототипу, иначе отказ стал бы «повторяемым» и кнопка звала бы открытие.
    const byName = Object.assign(new Error('schema is newer'), {
      name: 'SchemaNewerThanAppError',
    });

    expect(readFailureKind(byName)).toBe('restart-required');
  });

  it('keeps every other failure retryable', () => {
    expect(readFailureKind(new Error('disk I/O error'))).toBe('retry');
    expect(readFailureKind(undefined)).toBe('retry');
    expect(readFailureKind('boom')).toBe('retry');
  });
});

describe('resolveNotesListScope (E6-S8, AC6)', () => {
  it('корзина читается без области', () => {
    expect(resolveNotesListScope({ mode: 'trash' })).toEqual({ mode: 'trash' });
  });

  it('корзина не тащит область, даже если её передали', () => {
    // Иначе смена папки пересоздавала бы контроллер и перечитывала общую корзину.
    expect(resolveNotesListScope({ mode: 'trash', workspaceId: 'ws-1' })).toEqual({ mode: 'trash' });
  });

  it('список без области не читается вовсе', () => {
    expect(resolveNotesListScope({})).toBeNull();
    expect(resolveNotesListScope({ mode: 'list' })).toBeNull();
    expect(resolveNotesListScope({ mode: 'list', workspaceId: null })).toBeNull();
    expect(resolveNotesListScope({ mode: 'list', workspaceId: '   ' })).toBeNull();
  });

  it('список с областью читает ровно её', () => {
    expect(resolveNotesListScope({ workspaceId: 'ws-1' })).toEqual({
      mode: 'list',
      workspaceId: 'ws-1',
    });
    expect(resolveNotesListScope({ mode: 'list', workspaceId: 'ws-2' })).toEqual({
      mode: 'list',
      workspaceId: 'ws-2',
    });
  });
});

import { describe, expect, it, vi } from 'vitest';

import { SchemaNewerThanAppError, type NoteProjection, type NotesPage } from '@/shared/lib/storage';
import { createNotesListController } from '../notesListState';
import { NOTES_PAGE_SIZE, type NotesPageRequest } from '../types';

/**
 * Логика хука `useNotesList` без React-рендера (AC8).
 *
 * В закреплённом стеке нет `react-test-renderer` и
 * `@testing-library/react-native`, поэтому хук — только привязка к React, а вся
 * логика живёт в чистом контроллере `createNotesListController`. Здесь она и
 * проверяется: страницы, дубли, конец данных, отказы, повтор и параллельные
 * загрузки — с фейковым репозиторием вместо SQLite.
 *
 * С E2-S3 workspace у контроллера не имеет значения по умолчанию: он приходит
 * сверху (`entities/workspace`), поэтому здесь это просто тестовое значение.
 */

const WORKSPACE_ID = 'ws-test';

function makeNote(id: string, overrides: Partial<NoteProjection> = {}): NoteProjection {
  return {
    id,
    workspaceId: WORKSPACE_ID,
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

function makePage(ids: readonly string[], nextCursor: string | null): NotesPage {
  return { rows: ids.map((id) => makeNote(id)), nextCursor };
}

function pageIds(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`);
}

interface FakeRepositoryOptions {
  /** Страницы по курсору; ключ `first` — запрос без курсора. */
  readonly pages: Readonly<Record<string, NotesPage>>;
  readonly total?: number | null;
  /** Номера вызовов `loadPage` (с нуля), которые завершаются отказом. */
  readonly failures?: Readonly<Record<number, unknown>>;
}

/**
 * Фейковый репозиторий: страницы по курсору, запись запросов, отказы по номеру вызова.
 *
 * Ключ по курсору, а не по номеру вызова, нужен ради повтора: `retry` просит ту
 * же страницу тем же курсором, и фейк обязан ответить так же.
 */
function createFakeRepository(options: FakeRepositoryOptions) {
  const calls: NotesPageRequest[] = [];
  // Копия: тест меняет содержимое базы между чтениями (проекция записала строки).
  const pages: Record<string, NotesPage> = { ...options.pages };
  let total = options.total;

  const loadPage = vi.fn(async (request: NotesPageRequest): Promise<NotesPage> => {
    const callIndex = calls.length;
    calls.push(request);

    const failure = options.failures?.[callIndex];
    if (failure !== undefined) {
      throw typeof failure === 'string' ? new Error(failure) : failure;
    }

    const page = pages[request.cursor ?? 'first'];
    if (page === undefined) {
      throw new Error(`unexpected cursor ${String(request.cursor)}`);
    }

    return page;
  });

  const loadTotal = vi.fn(async (): Promise<number> => {
    if (total === null) {
      throw new Error('count failed');
    }

    return total ?? 0;
  });

  return {
    calls,
    loadPage,
    loadTotal,
    /** Меняет содержимое базы под курсором: так выглядит запись проекции. */
    setPage(cursor: string, page: NotesPage): void {
      pages[cursor] = page;
    },
    /** Меняет подпись «Всего»: `count` читает ту же базу, что и страницы. */
    setTotal(next: number | null): void {
      total = next;
    },
  };
}

function createController(
  repository: ReturnType<typeof createFakeRepository>,
  forgetRejectedDatabase?: () => void,
) {
  return createNotesListController({
    workspaceId: WORKSPACE_ID,
    loadPage: repository.loadPage,
    loadTotal: repository.loadTotal,
    pageSize: NOTES_PAGE_SIZE,
    forgetRejectedDatabase,
  });
}

describe('useNotesList core (controller)', () => {
  it('reads the first page of 50 rows and keeps the cursor for the next one', async () => {
    const repository = createFakeRepository({
      pages: {
        first: makePage(pageIds(50, 'note'), 'cursor-2'),
        'cursor-2': makePage(pageIds(50, 'note-2'), null),
      },
      total: 1000,
    });
    const controller = createController(repository);

    await controller.loadFirst();

    const state = controller.getState();
    expect(state.status).toBe('ready');
    expect(state.rows).toHaveLength(50);
    expect(state.rows.map((row) => row.id)).toEqual(pageIds(50, 'note'));
    expect(state.cursor).toBe('cursor-2');
    expect(state.hasMore).toBe(true);
    expect(state.total).toBe(1000);
    expect(repository.calls).toHaveLength(1);
    expect(repository.calls[0]).toEqual({
      workspaceId: WORKSPACE_ID,
      cursor: null,
      limit: 50,
      // Переписано в E6-S8: запрос несёт режим выборки, чтобы корзина и список
      // не могли молча прочитать не тот жизненный цикл (AC6).
      mode: 'list',
    });
  });

  it('appends the second page without duplicates and asks for it by the previous cursor', async () => {
    const firstIds = pageIds(50, 'note');
    const secondIds = ['note-50', ...pageIds(10, 'note-2')]; // пересечение по id
    const repository = createFakeRepository({
      pages: {
        first: makePage(firstIds, 'cursor-2'),
        'cursor-2': makePage(secondIds, null),
      },
      total: 60,
    });
    const controller = createController(repository);

    await controller.loadFirst();
    await controller.loadMore();

    const state = controller.getState();
    expect(repository.calls[1]?.cursor).toBe('cursor-2');
    expect(state.rows).toHaveLength(60);
    expect(new Set(state.rows.map((row) => row.id)).size).toBe(60);
    expect(state.hasMore).toBe(false);
  });

  it('stops loading at the end of the data', async () => {
    const repository = createFakeRepository({
      pages: { first: makePage(['a'], null) },
      total: 1,
    });
    const controller = createController(repository);

    await controller.loadFirst();
    await controller.loadMore();

    expect(repository.calls).toHaveLength(1);
    expect(controller.getState().hasMore).toBe(false);
  });

  it('ignores a second loadMore while the first one is in flight', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const repository = createFakeRepository({
      pages: { first: makePage(['a'], 'cursor-2'), 'cursor-2': makePage(['b'], null) },
      total: 2,
    });
    const controller = createController(repository);

    await controller.loadFirst();

    const original = repository.loadPage.getMockImplementation()!;
    // Запрос регистрируется сразу, а страница приходит только после `release`.
    repository.loadPage.mockImplementation((request) => {
      const page = original(request);
      return gate.then(() => page);
    });

    const firstCall = controller.loadMore();
    const secondCall = controller.loadMore();

    expect(repository.calls).toHaveLength(2);
    expect(controller.getState().loadingMore).toBe(true);

    release();
    await Promise.all([firstCall, secondCall]);

    expect(repository.calls).toHaveLength(2);
    expect(controller.getState().rows.map((row) => row.id)).toEqual(['a', 'b']);
  });

  it('reports an error for a failed first page and retries it', async () => {
    const repository = createFakeRepository({
      pages: { first: makePage(['a'], null) },
      total: 1,
      failures: { 0: 'database is locked' },
    });
    const controller = createController(repository);

    await controller.loadFirst();

    expect(controller.getState().status).toBe('error');
    expect(controller.getState().error).toBe('database is locked');

    await controller.retry();

    const state = controller.getState();
    expect(state.status).toBe('ready');
    expect(state.error).toBeNull();
    expect(state.rows.map((row) => row.id)).toEqual(['a']);
    expect(repository.calls).toHaveLength(2);
  });

  it('keeps the loaded rows and retries only the failed next page', async () => {
    const repository = createFakeRepository({
      pages: {
        first: makePage(['a', 'b'], 'cursor-2'),
        'cursor-2': makePage(['c'], null),
      },
      total: 3,
      failures: { 1: 'timeout' },
    });
    const controller = createController(repository);

    await controller.loadFirst();
    await controller.loadMore();

    const failed = controller.getState();
    expect(failed.status).toBe('ready');
    expect(failed.rows).toHaveLength(2);
    expect(failed.error).toBe('timeout');
    expect(failed.loadingMore).toBe(false);
    expect(failed.hasMore).toBe(true);

    await controller.retry();

    const recovered = controller.getState();
    expect(recovered.error).toBeNull();
    expect(recovered.rows.map((row) => row.id)).toEqual(['a', 'b', 'c']);
    expect(recovered.hasMore).toBe(false);
  });

  it('goes to empty for an empty database and never loads more', async () => {
    const repository = createFakeRepository({
      pages: { first: makePage([], null) },
      total: 0,
    });
    const controller = createController(repository);

    await controller.loadFirst();
    await controller.loadMore();

    const state = controller.getState();
    expect(state.status).toBe('empty');
    expect(state.rows).toEqual([]);
    expect(state.hasMore).toBe(false);
    expect(repository.calls).toHaveLength(1);
  });

  it('keeps the list ready when only the count of rows fails', async () => {
    const repository = createFakeRepository({
      pages: { first: makePage(['a'], null) },
      total: null,
    });
    const controller = createController(repository);

    await controller.loadFirst();

    const state = controller.getState();
    expect(state.status).toBe('ready');
    expect(state.total).toBeNull();
  });

  it('shows the first page before the total of rows resolves', async () => {
    let releaseTotal = (): void => undefined;
    const totalGate = new Promise<void>((resolve) => {
      releaseTotal = resolve;
    });
    const repository = createFakeRepository({
      pages: { first: makePage(['a', 'b'], null) },
      total: 2,
    });
    const controller = createController(repository);
    const originalTotal = repository.loadTotal.getMockImplementation()!;
    repository.loadTotal.mockImplementation(async () => {
      await totalGate;
      return originalTotal();
    });

    const pending = controller.loadFirst();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Строки уже на экране, «Всего» ещё нет: подпись не задерживает первый кадр.
    expect(controller.getState().status).toBe('ready');
    expect(controller.getState().rows).toHaveLength(2);
    expect(controller.getState().total).toBeNull();

    releaseTotal();
    await pending;

    expect(controller.getState().total).toBe(2);
  });

  it('loads the list again when the same controller is mounted after dispose', async () => {
    const repository = createFakeRepository({
      pages: { first: makePage(['a'], null) },
      total: 1,
    });
    const controller = createController(repository);

    await controller.loadFirst();
    controller.dispose();
    await controller.loadFirst();

    expect(controller.getState().status).toBe('ready');
    expect(controller.getState().rows.map((row) => row.id)).toEqual(['a']);
    expect(repository.calls).toHaveLength(2);
  });

  it('notifies subscribers and keeps the same snapshot when nothing changes', async () => {
    const repository = createFakeRepository({
      pages: { first: makePage(['a'], null) },
      total: 1,
    });
    const controller = createController(repository);
    const listener = vi.fn();
    controller.subscribe(listener);

    const before = controller.getState();
    expect(controller.getState()).toBe(before);

    await controller.loadFirst();

    expect(listener).toHaveBeenCalled();
    expect(controller.getState()).not.toBe(before);
  });

  it('ignores responses that arrive after dispose', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const repository = createFakeRepository({
      pages: { first: makePage(['a'], 'cursor-2'), 'cursor-2': makePage(['b'], null) },
      total: 2,
    });
    const controller = createController(repository);

    await controller.loadFirst();

    const original = repository.loadPage.getMockImplementation()!;
    // Запрос регистрируется сразу, а страница приходит только после `release`.
    repository.loadPage.mockImplementation((request) => {
      const page = original(request);
      return gate.then(() => page);
    });

    const pending = controller.loadMore();
    controller.dispose();
    release();
    await pending;

    expect(controller.getState().rows.map((row) => row.id)).toEqual(['a']);
    expect(controller.getState().loadingMore).toBe(false);
  });
});

describe('revision bump re-reads the list (E2-S3, AC6; дефект E2-S5)', () => {
  it('shows rows written after the first read when the projection version grows', async () => {
    // Так выглядит вход на пустой базе: список прочитал базу до того, как
    // проекция записала строки, и увидел пусто.
    const repository = createFakeRepository({
      pages: { first: makePage([], null) },
      total: 0,
    });
    const controller = createController(repository);

    await controller.loadFirst();
    expect(controller.getState().status).toBe('empty');

    // Проекция выгрузила 25 строк и подняла версию — эффект версии перечитывает.
    repository.setPage('first', makePage(pageIds(25, 'note'), null));
    repository.setTotal(25);

    await controller.reload();

    const state = controller.getState();
    expect(state.status).toBe('ready');
    expect(state.rows).toHaveLength(25);
    expect(state.total).toBe(25);
    expect(repository.calls).toHaveLength(2);
  });

  it('lets the newer read win over a first read that is still in flight', async () => {
    let releaseFirst = (): void => undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const repository = createFakeRepository({
      pages: { first: makePage([], null) },
      total: 0,
    });
    const controller = createController(repository);

    const original = repository.loadPage.getMockImplementation()!;
    let reads = 0;
    repository.loadPage.mockImplementation(async (request) => {
      const page = await original(request);
      reads += 1;

      // Первое чтение «зависает»: страница уже прочитана, но ответ ещё не пришёл.
      if (reads === 1) {
        await firstGate;
      }

      return page;
    });

    const stale = controller.loadFirst();
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Версия выросла, строки уже в базе: новое чтение обязано вытеснить старое,
    // а не быть отброшенным флагом «в полёте».
    repository.setPage('first', makePage(pageIds(25, 'note'), null));
    repository.setTotal(25);

    const reloaded = controller.reload();
    await reloaded;

    expect(controller.getState().rows).toHaveLength(25);

    // Поздний ответ первого чтения не затирает 25 строк пустой страницей.
    releaseFirst();
    await stale;

    const state = controller.getState();
    expect(state.status).toBe('ready');
    expect(state.rows).toHaveLength(25);
    expect(state.total).toBe(25);
  });
});

describe('retry after a database open failure (E3H-S4, AC1, AC2)', () => {
  it('forgets the remembered rejection before reading the first page again (AC1)', async () => {
    const repository = createFakeRepository({
      pages: { first: makePage(['a'], null) },
      total: 1,
      failures: { 0: 'disk I/O error' },
    });
    const forget = vi.fn();
    const controller = createController(repository, forget);

    await controller.loadFirst();

    expect(controller.getState().status).toBe('error');
    expect(controller.getState().failureKind).toBe('retry');
    // Сброс не делается на первой попытке: запоминать ещё нечего.
    expect(forget).not.toHaveBeenCalled();

    await controller.retry();

    const state = controller.getState();
    expect(state.status).toBe('ready');
    expect(state.error).toBeNull();
    expect(state.rows.map((row) => row.id)).toEqual(['a']);
    expect(forget).toHaveBeenCalledTimes(1);
    expect(repository.calls).toHaveLength(2);
  });

  it('does not forget anything when only the next page failed (AC1)', async () => {
    const repository = createFakeRepository({
      pages: {
        first: makePage(['a'], 'cursor-2'),
        'cursor-2': makePage(['b'], null),
      },
      total: 2,
      failures: { 1: 'timeout' },
    });
    const forget = vi.fn();
    const controller = createController(repository, forget);

    await controller.loadFirst();
    await controller.loadMore();
    await controller.retry();

    expect(controller.getState().rows.map((row) => row.id)).toEqual(['a', 'b']);
    // Соединение уже живое: сбрасывать нечего, и повтор догрузки его не трогает.
    expect(forget).not.toHaveBeenCalled();
  });

  it('refuses to retry "database is newer than the app" (AC2)', async () => {
    const repository = createFakeRepository({
      pages: { first: makePage(['a'], null) },
      total: 1,
      failures: { 0: new SchemaNewerThanAppError(4, 3) },
    });
    const forget = vi.fn();
    const controller = createController(repository, forget);

    await controller.loadFirst();

    expect(controller.getState().status).toBe('error');
    expect(controller.getState().failureKind).toBe('restart-required');

    await controller.retry();

    // Повтор терминального отказа не притворяется повтором: ни чтения, ни сброса.
    expect(forget).not.toHaveBeenCalled();
    expect(repository.calls).toHaveLength(1);
    expect(controller.getState().status).toBe('error');
    expect(controller.getState().failureKind).toBe('restart-required');
  });
});

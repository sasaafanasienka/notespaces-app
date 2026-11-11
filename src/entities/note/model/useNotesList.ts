/**
 * `useNotesList` — единственная точка, где экран получает данные списка (AD-41).
 *
 * Хук — тонкая привязка к чистому ядру `notesListState.ts`: вся логика
 * (страницы, дедупликация, защита от параллельных загрузок, повтор) живёт там и
 * покрыта тестами без рендера (AC8). Здесь остаётся только React: один
 * контроллер на workspace, подписка через `useSyncExternalStore` и запуск первой
 * страницы при монтировании.
 *
 * Чтение идёт только из локальной базы (`shared/lib/storage`): ни одного
 * сетевого вызова в этом срезе нет (NFR5, AC7). Это единственный модуль среза,
 * которому разрешено обращаться к движку хранилища напрямую (AD-41, AD-50).
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import { count, listByWorkspace, openAppDatabase } from '@/shared/lib/storage';
import { createNotesListController } from './notesListState';
import {
  DEFAULT_WORKSPACE_ID,
  NOTES_PAGE_SIZE,
  type NotesListResult,
  type NotesPageRequest,
  type NoteProjection,
  type UseNotesListOptions,
} from './types';

/** Параметры хука: workspace по умолчанию — тот, в который пишет dev-сид эпика. */
/**
 * Страница списка из локальной базы (Story 1.5: `listByWorkspace`).
 *
 * `null`-курсор означает первую страницу; курсор — непрозрачная строка, список
 * её только передаёт обратно, не разбирая (AD-25).
 */
async function loadNotesPage(request: NotesPageRequest): Promise<{
  rows: readonly NoteProjection[];
  nextCursor: string | null;
}> {
  const db = await openAppDatabase();

  return listByWorkspace(db.driver, request.workspaceId, {
    limit: request.limit,
    cursor: request.cursor,
  });
}

/** Число строк workspace для подписи «Всего» (AC3 из Story 1.5). */
async function loadNotesTotal(workspaceId: string): Promise<number> {
  const db = await openAppDatabase();

  return count(db.driver, workspaceId);
}

/**
 * Читает список заметок страницами по 50 (AC5).
 *
 * Возвращает состояние целиком (`status`, `rows`, `hasMore`, `loadingMore`,
 * `error`, `total`) и два действия: `loadMore` — на `onEndReached`, `retry` —
 * на кнопку повтора. Состояния: `loading` (скелетоны), `ready`, `empty`,
 * `error` (AC6, AC8).
 */
export function useNotesList(options: UseNotesListOptions = {}): NotesListResult {
  const workspaceId = options.workspaceId ?? DEFAULT_WORKSPACE_ID;

  const controller = useMemo(
    () =>
      createNotesListController({
        workspaceId,
        loadPage: loadNotesPage,
        loadTotal: loadNotesTotal,
        pageSize: NOTES_PAGE_SIZE,
      }),
    [workspaceId],
  );

  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );

  useEffect(() => {
    // Первая страница читается при монтировании; повторный заход на экран
    // идёт с новым контроллером, поэтому данные из прошлого показа не липнут.
    void controller.loadFirst();

    return () => {
      controller.dispose();
    };
  }, [controller]);

  const loadMore = useCallback(() => {
    void controller.loadMore();
  }, [controller]);

  const retry = useCallback(() => {
    void controller.retry();
  }, [controller]);

  return { ...state, loadMore, retry };
}

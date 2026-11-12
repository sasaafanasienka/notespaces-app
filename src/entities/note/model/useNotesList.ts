/**
 * `useNotesList` — единственная точка, где экран получает данные списка (AD-41).
 *
 * Хук — тонкая привязка к чистому ядру `notesListState.ts`: вся логика
 * (страницы, дедупликация, защита от параллельных загрузок, повтор) живёт там и
 * покрыта тестами без рендера (AC8). Здесь остаётся только React: один
 * контроллер на пару `workspaceId`/`revision`, подписка через
 * `useSyncExternalStore` и запуск первой страницы при монтировании.
 *
 * Чтение идёт только из локальной базы (`shared/lib/storage`): ни одного
 * сетевого вызова в этом срезе нет (NFR5, AC7, AC10). Это единственный модуль
 * среза, которому разрешено обращаться к движку хранилища напрямую (AD-41,
 * AD-50).
 *
 * `workspaceId: null` (E2-S3, AC5) — workspace ещё не найден: хука контроллера
 * нет, к базе не уходит ни одного запроса, состояние — пустое.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import { count, listByWorkspace, openAppDatabase } from '@/shared/lib/storage';

import { createNotesListController } from './notesListState';
import {
  EMPTY_NOTES_LIST_STATE,
  NOTES_PAGE_SIZE,
  type NotesListResult,
  type NotesListState,
  type NotesPageRequest,
  type NoteProjection,
  type UseNotesListOptions,
} from './types';

/** Страница списка из локальной базы (Story 1.5: `listByWorkspace`). */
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

/** Подписка-заглушка для состояния «workspace неизвестен» (AC5). */
const noSubscription = (): void => undefined;
const subscribeNothing = (): (() => void) => noSubscription;
const getEmptyState = (): NotesListState => EMPTY_NOTES_LIST_STATE;
const noop = (): void => undefined;

/** Стабильный результат для `workspaceId: null`: ссылка не меняется между рендерами. */
const EMPTY_NOTES_LIST_RESULT: NotesListResult = {
  ...EMPTY_NOTES_LIST_STATE,
  loadMore: noop,
  retry: noop,
};

/**
 * Читает список заметок страницами по 50 (AC5).
 *
 * Возвращает состояние целиком (`status`, `rows`, `hasMore`, `loadingMore`,
 * `error`, `total`) и два действия: `loadMore` — на `onEndReached`, `retry` —
 * на кнопку повтора. Состояния: `loading` (скелетоны), `ready`, `empty`,
 * `error` (AC6, AC8).
 */
export function useNotesList(options: UseNotesListOptions): NotesListResult {
  const { workspaceId, revision } = options;

  const controller = useMemo(
    () =>
      workspaceId === null
        ? null
        : createNotesListController({
            workspaceId,
            loadPage: loadNotesPage,
            loadTotal: loadNotesTotal,
            pageSize: NOTES_PAGE_SIZE,
          }),
    [workspaceId, revision],
  );

  const state = useSyncExternalStore(
    controller?.subscribe ?? subscribeNothing,
    controller?.getState ?? getEmptyState,
    controller?.getState ?? getEmptyState,
  );

  useEffect(() => {
    if (controller === null) {
      return;
    }

    // Первая страница читается при монтировании; смена workspace или версии
    // проекции даёт новый контроллер, поэтому данные прошлого показа не липнут.
    void controller.loadFirst();

    return () => {
      controller.dispose();
    };
  }, [controller]);

  const loadMore = useCallback(() => {
    void controller?.loadMore();
  }, [controller]);

  const retry = useCallback(() => {
    void controller?.retry();
  }, [controller]);

  if (controller === null) {
    return EMPTY_NOTES_LIST_RESULT;
  }

  return { ...state, loadMore, retry };
}

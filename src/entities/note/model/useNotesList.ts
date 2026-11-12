/**
 * `useNotesList` — единственная точка, где экран получает данные списка (AD-41).
 *
 * Хук — тонкая привязка к чистому ядру `notesListState.ts`: вся логика
 * (страницы, дедупликация, защита от параллельных загрузок, повтор) живёт там и
 * покрыта тестами без рендера (AC8). Здесь остаётся только React: один
 * контроллер на `workspaceId`, подписка через `useSyncExternalStore` и чтение
 * первой страницы при монтировании и при росте версии проекции.
 *
 * Чтение идёт только из локальной базы (`shared/lib/storage`): ни одного
 * сетевого вызова в этом срезе нет (NFR5, AC7, AC10). Это единственный модуль
 * среза, которому разрешено обращаться к движку хранилища напрямую (AD-41,
 * AD-50).
 *
 * `workspaceId: null` (E2-S3, AC5) — workspace ещё не найден: хука контроллера
 * нет, к базе не уходит ни одного запроса, состояние — пустое.
 *
 * **Почему версия проекции — зависимость эффекта, а не ключ `useMemo`.**
 * В сборке включён React Compiler (`app.json` → `experiments.reactCompiler`), и
 * он **пересчитывает ключи `useMemo` по потоку данных**: рукописный массив
 * зависимостей он игнорирует (правило компилятора — «зависимости выводятся из
 * значения, а не из списка»). `revision` не участвует в создании контроллера,
 * поэтому компилятор выкидывал её из ключей, контроллер создавался один раз на
 * workspace, а эффект чтения с зависимостями `[controller]` не перезапускался:
 * после входа строки не перечитывались и список оставался пустым до перезапуска
 * приложения. Массив зависимостей эффекта компилятор сохраняет как написан, и
 * именно на нём держится перечитывание.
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
  const { workspaceId, revision = 0 } = options;

  // Контроллер живёт столько же, сколько workspace: чтение — не его свойство, а
  // отдельный эффект ниже. `revision` здесь ключом быть не может: React
  // Compiler выводит ключи `useMemo` из значения и выбрасывает всё, что в него
  // не входит (см. комментарий в шапке файла).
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
    [workspaceId],
  );

  const state = useSyncExternalStore(
    controller?.subscribe ?? subscribeNothing,
    controller?.getState ?? getEmptyState,
    controller?.getState ?? getEmptyState,
  );

  // Чтение первой страницы: при монтировании и на каждый рост версии проекции
  // (E2-S3, AC6). `revision` — примитив в массиве зависимостей эффекта, поэтому
  // он переживает компилятор и не может быть «оптимизирован» вместе с `useMemo`.
  useEffect(() => {
    if (controller === null) {
      return;
    }

    void controller.reload();
  }, [controller, revision]);

  // Жизненный цикл контроллера: смена workspace и размонтирование. Отдельный
  // эффект, потому что `dispose` не должен срабатывать на рост версии: он
  // отписывает подписчиков, и список перестал бы перерисовываться.
  useEffect(() => {
    if (controller === null) {
      return;
    }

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

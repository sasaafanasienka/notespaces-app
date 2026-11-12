/**
 * Чистое ядро списка заметок: state-машина и её асинхронный контроллер (AD-41).
 *
 * Зачем отдельный модуль, а не логика внутри хука: в закреплённом стеке нет
 * `react-test-renderer`/`@testing-library/react-native`, поэтому логику списка
 * (страницы, дедупликация, защита от параллельных загрузок, повтор) нельзя
 * проверить через рендер. Здесь нет ни React, ни React Native: редьюсер и
 * контроллер — обычные функции и объекты, тесты гоняют их напрямую с фейковым
 * репозиторием (AC8). Хук `useNotesList` — тонкая привязка к React.
 *
 * Инварианты, которые держит ядро:
 * - `status` меняется только вперёд: `loading → ready | empty | error`; из
 *   `ready` догрузка идёт флагом `loadingMore`, поэтому «пусто → данные →
 *   пусто» и мигания скелетонов поверх готовых строк не бывает (AC6);
 * - строки дедуплицируются по `id`: повторная страница (или пересечение
 *   страниц) не даёт дублей и не ломает ключ FlashList (AC5);
 * - в полёте не больше одного запроса: `loadMore` во время догрузки и
 *   `loadFirst` во время первой загрузки возвращаются, не трогая состояние;
 * - ответ устаревшего запроса не применяется: у контроллера есть `generation`,
 *   который растёт на `dispose`/повторной загрузке.
 */

import type { NoteProjection } from '@/shared/lib/storage';
import {
  NOTES_PAGE_SIZE,
  type NotesListState,
  type NotesPageLoader,
  type NotesPageRequest,
  type NotesTotalLoader,
} from './types';

/**
 * Сообщение об отказе по умолчанию: у произвольного значения без `message`
 * (не-`Error`) нет текста, а пустая строка в состоянии ошибки запрещена.
 */
const UNKNOWN_ERROR = 'Не удалось прочитать заметки';

/** Начальное состояние: первая страница ещё не прочитана (AC6 — скелетоны). */
export function createInitialNotesListState(): NotesListState {
  return {
    status: 'loading',
    rows: [],
    cursor: null,
    hasMore: false,
    loadingMore: false,
    error: null,
    total: null,
  };
}

/** Действия над состоянием списка; асинхронную часть держит контроллер. */
export type NotesListAction =
  | { readonly type: 'firstRequested' }
  | { readonly type: 'moreRequested' }
  | {
      readonly type: 'pageLoaded';
      readonly rows: readonly NoteProjection[];
      readonly nextCursor: string | null;
    }
  | { readonly type: 'totalLoaded'; readonly total: number | null }
  | { readonly type: 'failed'; readonly message: string };

/**
 * Дополняет список страницей без дублей по `id` (AC5).
 *
 * Проверка в обе стороны: и уже прочитанные строки, и сама страница могут
 * повторить `id` (keyset-курсор не должен, но фейковый репозиторий и будущий
 * сдвиг данных могут). Дубли в `data` списка — это и повторный ключ FlashList,
 * и «прыжок» содержимого при скролле.
 */
export function appendUniqueRows(
  current: readonly NoteProjection[],
  incoming: readonly NoteProjection[],
): readonly NoteProjection[] {
  const seen = new Set(current.map((row) => row.id));
  const appended: NoteProjection[] = [];

  for (const row of incoming) {
    if (seen.has(row.id)) {
      continue;
    }

    seen.add(row.id);
    appended.push(row);
  }

  return appended.length === 0 ? current : [...current, ...appended];
}

/** Приводит произвольный отказ к непустому тексту для состояния ошибки. */
export function describeLoadError(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message;
  }

  if (typeof error === 'string' && error.trim() !== '') {
    return error;
  }

  return UNKNOWN_ERROR;
}

/**
 * Редьюсер состояния списка (AC5, AC6, AC8).
 *
 * Возвращает тот же объект, если действие ничего не меняет: так тесты
 * проверяют «повторный `loadMore` проигнорирован» сравнением ссылок, а
 * `useSyncExternalStore` не перерисовывает список зря.
 */
export function notesListReducer(
  state: NotesListState,
  action: NotesListAction,
): NotesListState {
  switch (action.type) {
    case 'firstRequested':
      // Повторная первая загрузка (retry) начинается с чистого листа: старые
      // строки и курсор к новой попытке отношения не имеют.
      return {
        ...state,
        status: 'loading',
        rows: [],
        cursor: null,
        hasMore: false,
        loadingMore: false,
        error: null,
      };

    case 'moreRequested':
      // Догружать нечего или некуда: состояние не меняется, запрос не уходит.
      if (state.status !== 'ready' || !state.hasMore || state.loadingMore) {
        return state;
      }

      return { ...state, loadingMore: true, error: null };

    case 'pageLoaded': {
      const rows = appendUniqueRows(state.rows, action.rows);

      return {
        status: rows.length === 0 ? 'empty' : 'ready',
        rows,
        cursor: action.nextCursor,
        hasMore: action.nextCursor !== null,
        loadingMore: false,
        error: null,
        total: state.total,
      };
    }

    case 'totalLoaded':
      // Число строк приходит вторым запросом уже после первой страницы: оно
      // не должно задерживать первый кадр со списком (AC9 — холодный старт).
      return action.total === state.total ? state : { ...state, total: action.total };

    case 'failed':
      // Отказ догрузки не стирает прочитанное: строки остаются, а ошибка и
      // повтор живут в флаге и в хвостовом сообщении (AC5, AC8).
      return {
        ...state,
        status: state.rows.length === 0 ? 'error' : 'ready',
        loadingMore: false,
        error: action.message,
      };
  }
}

/** Контроллер списка: состояние, подписка и три действия (AC5, AC8). */
export interface NotesListController {
  getState: () => NotesListState;
  subscribe: (listener: () => void) => () => void;
  /** Читает первую страницу; во время уже идущей загрузки ничего не делает. */
  loadFirst: () => Promise<void>;
  /**
   * Перечитывает первую страницу, отменяя незавершённую загрузку.
   *
   * Нужен триггеру «версия проекции выросла» (E2-S3, AC6): страница, которую
   * список читает прямо сейчас, могла быть прочитана до того, как проекция
   * записала строки, и её ответ обязан проиграть новому чтению, а не
   * заблокировать его флагом `inFlight`.
   */
  reload: () => Promise<void>;
  /** Читает следующую страницу; во время уже идущей загрузки ничего не делает. */
  loadMore: () => Promise<void>;
  /** Повторяет отказ: первую страницу, если строк нет, иначе догрузку. */
  retry: () => Promise<void>;
  /** Отписывает всех и запрещает применять ответы запросов в полёте. */
  dispose: () => void;
}

/** Параметры контроллера: workspace и две подменяемые точки чтения. */
export interface NotesListControllerOptions {
  readonly workspaceId: string;
  readonly loadPage: NotesPageLoader;
  readonly loadTotal: NotesTotalLoader;
  readonly pageSize?: number;
}

/**
 * Создаёт контроллер чтения списка (AC5, AC8).
 *
 * Контроллер не привязан к React: он хранит состояние, уведомляет подписчиков
 * и сериализует запросы. Хук только подписывается на него через
 * `useSyncExternalStore`.
 */
export function createNotesListController(
  options: NotesListControllerOptions,
): NotesListController {
  const pageSize = options.pageSize ?? NOTES_PAGE_SIZE;
  const listeners = new Set<() => void>();

  let state = createInitialNotesListState();
  let inFlight = false;
  let disposed = false;
  let generation = 0;

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const dispatch = (action: NotesListAction, ticket: number): void => {
    // Ответ запроса, пережившего `dispose`/перезапуск, в состояние не попадает.
    if (disposed || ticket !== generation) {
      return;
    }

    const next = notesListReducer(state, action);
    if (next === state) {
      return;
    }

    state = next;
    notify();
  };

  const loadTotal = async (): Promise<number | null> => {
    try {
      const total = await options.loadTotal(options.workspaceId);
      return Number.isFinite(total) ? total : null;
    } catch {
      // «Всего» — подпись экрана, а не данные списка: её отказ не должен
      // превращать список в состояние ошибки (AC8).
      return null;
    }
  };

  const readPage = async (cursor: string | null, ticket: number): Promise<void> => {
    try {
      const page = await options.loadPage({
        workspaceId: options.workspaceId,
        cursor,
        limit: pageSize,
      } satisfies NotesPageRequest);

      // Страница уходит в состояние сразу, до `count`: подпись «Всего» не
      // должна задерживать первый кадр со списком (AC9 — холодный старт).
      dispatch(
        { type: 'pageLoaded', rows: page.rows, nextCursor: page.nextCursor },
        ticket,
      );

      if (cursor === null) {
        const total = await loadTotal();
        dispatch({ type: 'totalLoaded', total }, ticket);
      }
    } catch (error) {
      dispatch({ type: 'failed', message: describeLoadError(error) }, ticket);
    } finally {
      // Устаревший ответ не снимает флаг у новой загрузки: `dispose` и
      // повторный вход на экран начинают новую генерацию, и её `inFlight`
      // принадлежит ей, а не этому запросу.
      if (ticket === generation) {
        inFlight = false;
      }
    }
  };

  const loadFirst = async (): Promise<void> => {
    if (inFlight) {
      return;
    }

    // Повторный вход на экран с тем же контроллером (StrictMode в dev,
    // offscreen-размонтирование) снова включает его: `dispose` — это не
    // терминальное состояние объекта, а «экран сейчас не подписан».
    disposed = false;

    inFlight = true;
    generation += 1;
    dispatch({ type: 'firstRequested' }, generation);
    await readPage(null, generation);
  };

  /**
   * Перечитывает список после роста версии проекции (E2-S3, AC6).
   *
   * Отличие от `loadFirst` — в судьбе уже идущего запроса. Чтение, начатое до
   * записи строк, вернёт пустую страницу, и если просто вызвать `loadFirst`,
   * флаг `inFlight` отбросил бы новый запрос: список остался бы пустым до
   * следующего триггера. Поэтому поколение растёт до запуска — ответ в полёте
   * становится устаревшим и в состояние не попадает.
   */
  const reload = async (): Promise<void> => {
    generation += 1;
    inFlight = false;
    await loadFirst();
  };

  const loadMore = async (): Promise<void> => {
    if (disposed || inFlight || state.status !== 'ready' || !state.hasMore) {
      return;
    }

    const cursor = state.cursor;
    if (cursor === null) {
      return;
    }

    inFlight = true;
    dispatch({ type: 'moreRequested' }, generation);
    await readPage(cursor, generation);
  };

  const retry = async (): Promise<void> => {
    if (state.rows.length === 0) {
      await loadFirst();
      return;
    }

    await loadMore();
  };

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    loadFirst,
    reload,
    loadMore,
    retry,
    dispose: () => {
      disposed = true;
      generation += 1;
      inFlight = false;
      listeners.clear();

      // Экран уже размонтирован, поэтому уведомлять некого, но флаг «идёт
      // догрузка» не должен пережить контроллер: с ним состояние выглядело бы
      // как вечно загружающееся.
      if (state.loadingMore) {
        state = { ...state, loadingMore: false };
      }
    },
  };
}

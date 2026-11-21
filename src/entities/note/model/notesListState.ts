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

import {
  count,
  countTrash,
  forgetRejectedAppDatabase,
  isSchemaNewerThanAppError,
  listByWorkspace,
  listTrash,
  openAppDatabase,
  UNSUPPORTED,
  type Db,
  type NoteProjection,
} from '@/shared/lib/storage';
import { listDrafts, listPendingDeleteIds, type NoteDraft } from '@/shared/lib/sync';
import { COPY } from '@/shared/config';

import {
  NOTES_PAGE_SIZE,
  type NotesListFailureKind,
  type NotesListMode,
  type NotesListState,
  type NotesPageLoader,
  type NotesPageRequest,
  type NotesTotalLoader,
} from './types';

/**
 * Сообщение об отказе по умолчанию: у произвольного значения без `message`
 * (не-`Error`) нет текста, а пустая строка в состоянии ошибки запрещена.
 */
const UNKNOWN_ERROR = COPY.errors.notesRead;

/** Начальное состояние: первая страница ещё не прочитана (AC6 — скелетоны). */
export function createInitialNotesListState(): NotesListState {
  return {
    status: 'loading',
    rows: [],
    drafts: [],
    cursor: null,
    hasMore: false,
    loadingMore: false,
    error: null,
    failureKind: null,
    total: null,
  };
}

/** Действия над состоянием списка; асинхронную часть держит контроллер. */
export type NotesListAction =
  | { readonly type: 'firstRequested' }
  /** Перечитывание поверх уже показанного списка: строки не стираются. */
  | { readonly type: 'refreshRequested' }
  | { readonly type: 'moreRequested' }
  | {
      readonly type: 'pageLoaded';
      readonly rows: readonly NoteProjection[];
      readonly nextCursor: string | null;
      /**
       * Черновики outbox с первой страницей (E6-S8, AC1).
       *
       * `undefined` — «страница их не приносила»: догрузка не переписывает уже
       * показанные черновики, а новая первая страница приходит со своим набором.
       */
      readonly drafts?: readonly NoteProjection[];
      /** Первая страница перечитывания заменяет строки, а не дополняет их. */
      readonly replace?: boolean;
    }
  | { readonly type: 'totalLoaded'; readonly total: number | null }
  | {
      readonly type: 'failed';
      readonly message: string;
      /** По умолчанию `retry`: отказ без явного вида считается повторяемым. */
      readonly failureKind?: NotesListFailureKind;
    };

/**
 * Вид отказа по его причине (E3H-S4, AC1, AC2).
 *
 * Схема новее приложения — единственный отказ, который повтор не лечит: база не
 * откатится назад, и открывать её снова бессмысленно. Всё остальное (временный
 * сбой файла, гонка с миграцией) остаётся повторяемым.
 */
export function readFailureKind(error: unknown): NotesListFailureKind {
  return isSchemaNewerThanAppError(error) ? 'restart-required' : 'retry';
}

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
      // строки и курсор к новой попытке отношения не имеют. Вид отказа тоже
      // снимается: новая попытка ещё не провалилась (E3H-S4, AC1).
      return {
        ...state,
        status: 'loading',
        rows: [],
        drafts: [],
        cursor: null,
        hasMore: false,
        loadingMore: false,
        error: null,
        failureKind: null,
      };

    case 'refreshRequested':
      // Перечитывание не должно подменять готовый список скелетонами: строки
      // остаются на экране до pageLoaded, который заменит их одной пачкой.
      return state.status === 'ready' || state.status === 'empty'
        ? { ...state, loadingMore: false, error: null, failureKind: null }
        : state;

    case 'moreRequested':
      // Догружать нечего или некуда: состояние не меняется, запрос не уходит.
      if (state.status !== 'ready' || !state.hasMore || state.loadingMore) {
        return state;
      }

      return { ...state, loadingMore: true, error: null };

    case 'pageLoaded': {
      const rows =
        action.replace === true ? action.rows : appendUniqueRows(state.rows, action.rows);

      return {
        status: rows.length === 0 && (action.drafts ?? state.drafts).length === 0 ? 'empty' : 'ready',
        rows,
        drafts: action.drafts ?? state.drafts,
        cursor: action.nextCursor,
        hasMore: action.nextCursor !== null,
        loadingMore: false,
        error: null,
        failureKind: null,
        total: state.total,
      };
    }

    case 'totalLoaded':
      // Число строк приходит вторым запросом уже после первой страницы: оно
      // не должно задерживать первый кадр со списком (AC9 — холодный старт).
      return action.total === state.total ? state : { ...state, total: action.total };

    case 'failed':
      // Отказ догрузки не стирает прочитанное: строки остаются, а ошибка и
      // повтор живут в флаге и в хвостовом сообщении (AC5, AC8). Вид отказа
      // говорит странице, есть ли у неё повтор (E3H-S4, AC2).
      return {
        ...state,
        status: state.rows.length === 0 ? 'error' : 'ready',
        loadingMore: false,
        error: action.message,
        failureKind: action.failureKind ?? 'retry',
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
  /** Повторяет отказ (кроме терминального «нужен перезапуск»): страницу или догрузку. */
  retry: () => Promise<void>;
  /** Отписывает всех и запрещает применять ответы запросов в полёте. */
  dispose: () => void;
}

/** Параметры контроллера: область (или её отсутствие в корзине) и две подменяемые точки чтения. */
export interface NotesListControllerOptions {
  /**
   * Область списка; `null` — корзина, которой область не нужна (E6-S8, AC6).
   *
   * `null` допустим только вместе с `mode: 'trash'`: список без области не
   * читается, и такой контроллер создаёт не хук, а ошибка вызывающего.
   */
  readonly workspaceId: string | null;
  readonly loadPage: NotesPageLoader;
  readonly loadTotal: NotesTotalLoader;
  readonly pageSize?: number;
  /** Режим выборки; по умолчанию `list` (E6-S8, AC6). */
  readonly mode?: NotesListMode;
  /**
   * Забыть запомненный отказ открытия базы (E3H-S4, AC1).
   *
   * Необязательный порт: ядро списка не знает про хранилище, а `useNotesList`
   * подставляет операцию среза `shared/lib/storage`. Живое соединение она не
   * трогает, поэтому повтор не создаёт вторую базу (AD-25).
   */
  readonly forgetRejectedDatabase?: () => void;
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

  const readPage = async (
    cursor: string | null,
    ticket: number,
    replace: boolean = false,
  ): Promise<void> => {
    try {
      const page = await options.loadPage({
        workspaceId: options.workspaceId,
        cursor,
        limit: pageSize,
        mode: options.mode ?? 'list',
      } satisfies NotesPageRequest);

      // Страница уходит в состояние сразу, до `count`: подпись «Всего» не
      // должна задерживать первый кадр со списком (AC9 — холодный старт).
      dispatch(
        {
          type: 'pageLoaded',
          rows: page.rows,
          nextCursor: page.nextCursor,
          drafts: page.drafts,
          replace: replace && cursor === null,
        },
        ticket,
      );

      if (cursor === null) {
        const total = await loadTotal();
        dispatch({ type: 'totalLoaded', total }, ticket);
      }
    } catch (error) {
      dispatch(
        {
          type: 'failed',
          message: describeLoadError(error),
          failureKind: readFailureKind(error),
        },
        ticket,
      );
    } finally {
      // Устаревший ответ не снимает флаг у новой загрузки: `dispose` и
      // повторный вход на экран начинают новую генерацию, и её `inFlight`
      // принадлежит ей, а не этому запросу.
      if (ticket === generation) {
        inFlight = false;
      }
    }
  };

  const loadFirst = async (kind: 'initial' | 'refresh' = 'initial'): Promise<void> => {
    if (inFlight) {
      return;
    }

    // Повторный вход на экран с тем же контроллером (StrictMode в dev,
    // offscreen-размонтирование) снова включает его: `dispose` — это не
    // терминальное состояние объекта, а «экран сейчас не подписан».
    disposed = false;

    inFlight = true;
    generation += 1;

    // `refresh` сохраняет готовые строки: скелетон — только для первой загрузки.
    const keepRows =
      kind === 'refresh' && (state.status === 'ready' || state.status === 'empty');

    dispatch({ type: keepRows ? 'refreshRequested' : 'firstRequested' }, generation);
    await readPage(null, generation, keepRows);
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
    await loadFirst('refresh');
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

  /**
   * Повторяет отказ: первую страницу, если строк нет, иначе догрузку.
   *
   * Два ограничения — часть контракта, а не оптимизация (E3H-S4, AC1, AC2):
   * терминальный отказ «схема новее приложения» не повторяется вовсе (иначе
   * кнопка притворялась бы повтором и звала открытие снова), а повтор первой
   * страницы сначала забывает запомненный отказ открытия базы — без этого
   * второй вызов вернул бы тот же rejected-промис и тот же текст.
   */
  const retry = async (): Promise<void> => {
    if (state.failureKind === 'restart-required') {
      return;
    }

    if (state.rows.length === 0) {
      options.forgetRejectedDatabase?.();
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

/**
 * Что читает контроллер: одна область или корзина всех областей (E6-S8, AC6).
 *
 * Режим — параметр одного контроллера, а не второй контроллер: состояния,
 * курсор и защита от параллельных чтений у списка и корзины одинаковы, и
 * разойтись они не должны. `workspaceId` у корзины отсутствует: в ней лежат
 * `TOMBSTONED` всех папок, а не одной.
 */
export interface NotesListScope {
  /** Режим выборки; по умолчанию `list` (E6-S8, AC6). */
  readonly mode?: NotesListMode;
  /**
   * Область списка; корзине не нужна и не передаётся (E6-S8, AC6).
   *
   * `null`/отсутствие вместе с `mode: 'list'` — ошибка вызывающего: список без
   * области не читается, и подставлять «первую попавшуюся» нельзя.
   */
  readonly workspaceId?: string | null;
}

/** Сообщение о списке без области: это ошибка вызова, а не пустой список. */
const LIST_WITHOUT_WORKSPACE = 'Notes list requires a workspace';

/** Идентификатор области списка; `null` — ошибка вызывающего (E2-S3, AC5). */
function requireWorkspaceId(workspaceId: string | null): string {
  if (workspaceId === null) {
    throw new Error(LIST_WITHOUT_WORKSPACE);
  }

  return workspaceId;
}

/**
 * Решает, что читает контроллер: корзину, одну область или ничего (E6-S8, AC6).
 *
 * Зачем отдельная функция, а не условие в хуке. Рендерера в закреплённом стеке
 * нет, а это решение — правило, от которого зависит, покажет ли корзина хоть
 * что-нибудь: корзина читается без области, список без области не читается
 * вовсе. Проверить такое условие исходным текстом хука нельзя
 * (`src/test/__tests__/projectionTriggerDeps.test.ts` доказывает только
 * зависимости эффекта), поэтому оно живёт здесь и проверяется вызовом.
 *
 * `null` — читать нечего: область для списка не передана. Это не пустой список
 * и не отказ чтения, а отсутствие запроса (E2-S3, AC5).
 */
export function resolveNotesListScope(input: {
  readonly mode?: NotesListMode;
  readonly workspaceId?: string | null;
}): NotesListScope | null {
  const mode = input.mode ?? 'list';

  if (mode === 'trash') {
    // Область корзине не нужна и не передаётся: с ней смена папки
    // пересоздавала бы контроллер и перечитывала общую корзину.
    return { mode };
  }

  const workspaceId = input.workspaceId ?? null;

  if (workspaceId === null || workspaceId.trim() === '') {
    return null;
  }

  return { mode, workspaceId };
}

/**
 * Список заметок или корзина: контроллер с настоящими точками чтения (E3H-S4, AC1).
 *
 * Зачем отдельная сборка, а не создание контроллера в хуке. Проводку «повтор
 * снимает запомненный отказ открытия базы» нужно чем-то проверять, а рендерера в
 * закреплённом стеке нет. Здесь собраны все обращения к хранилищу, и хук, и тест
 * зовут одну и ту же функцию: тест, который прошёл через неё, доказывает именно
 * то, что делает приложение, а не его копию. Страница сюда не обращается (AD-50),
 * её дверь — хук `useNotesList`.
 *
 * Один контроллер на оба режима: `trash` читает `listTrash`/`countTrash` без
 * области, `list` — прежние `listByWorkspace`, `listDrafts` и
 * `listPendingDeleteIds` по своей области.
 */
export function createNotesList(
  scope: NotesListScope,
  openDatabase: () => Promise<Pick<Db, 'driver'>> = openAppDatabase,
): NotesListController {
  const mode = scope.mode ?? 'list';
  const workspaceId = scope.workspaceId ?? null;

  return createNotesListController({
    workspaceId,
    mode,
    loadPage: async (request) => {
      const db = await openDatabase();

      if (request.mode === 'trash') {
        return listTrash(db.driver, {
          limit: request.limit,
          cursor: request.cursor,
        });
      }

      const listWorkspaceId = requireWorkspaceId(request.workspaceId);
      const page = await listByWorkspace(db.driver, listWorkspaceId, {
        limit: request.limit,
        cursor: request.cursor,
      });

      // Черновики и скрытие — только на первой странице: это свойства списка, а
      // не страницы, и при догрузке они уже показаны (E6-S8, AC1, AC3).
      if (request.cursor !== null) {
        return page;
      }

      const [drafts, hiddenIds] = await Promise.all([
        listDrafts(db.driver, listWorkspaceId),
        listPendingDeleteIds(db.driver, listWorkspaceId),
      ]);

      const hidden = new Set(hiddenIds);
      const rows = page.rows.filter((row) => !hidden.has(row.id));
      const rowIds = new Set(rows.map((row) => row.id));

      return {
        ...page,
        rows,
        drafts: drafts
          .filter((draft) => !rowIds.has(draft.noteId))
          .map(toDraftProjection),
      };
    },
    loadTotal: async (totalWorkspaceId) => {
      const db = await openDatabase();

      if (mode === 'trash') {
        return countTrash(db.driver);
      }

      const listWorkspaceId = requireWorkspaceId(totalWorkspaceId);
      const [total, hiddenIds] = await Promise.all([
        count(db.driver, listWorkspaceId),
        listPendingDeleteIds(db.driver, listWorkspaceId),
      ]);

      // Скрытая строка всё ещё `READY` в базе, но в списке её нет: подпись
      // «Всего» обязана совпадать с тем, что видно (AC6).
      return Math.max(0, total - hiddenIds.length);
    },
    // Только запомненный отказ: живое соединение операция не трогает (AD-25).
    forgetRejectedDatabase: forgetRejectedAppDatabase,
    pageSize: NOTES_PAGE_SIZE,
  });
}

/**
 * Черновик outbox в форме строки списка (E6-S8, AC1).
 *
 * `title: null` — контент ещё не подтверждён, поэтому строка показывает
 * плейсхолдер «тип и дата» (AD-47), а не пустой заголовок. `updatedAt` — момент
 * создания из `yjs_snapshot.last_used_at`: колонки времени в outbox нет (AR1).
 * `version: 0` — намерение не имеет серверной версии; `noteGeneration` — 1, как у
 * созданного документа.
 */
function toDraftProjection(draft: NoteDraft): NoteProjection {
  return {
    id: draft.noteId,
    workspaceId: draft.workspaceId,
    type: draft.noteType === 'TEXT' || draft.noteType === 'CHECKLIST' ? draft.noteType : UNSUPPORTED,
    lifecycle: 'READY',
    noteGeneration: draft.generation,
    version: 0,
    updatedAt: new Date(draft.createdAtMs).toISOString(),
    title: null,
    rawJson: '{}',
  };
}

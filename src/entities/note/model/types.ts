/**
 * Типы среза `entities/note` — форма данных строки списка и состояния его
 * чтения (AD-41, AD-50).
 *
 * `NoteProjection` не переопределяется здесь, а реэкспортируется из
 * `shared/lib/storage`: проекция — контракт хранилища (Story 1.5), и второй её
 * копии в UI быть не должно, иначе строки начнут расходиться с базой.
 *
 * Состояние списка описано одним плоским объектом, потому что у него ровно один
 * владелец — query-хук среза (AD-41): производные данные читаются из SQLite,
 * эфемерный UI (флаг догрузки, текст ошибки) живёт рядом с ними, но не в
 * глобальном сторе.
 */

import type { NoteProjection, NotesPage } from '@/shared/lib/storage';

export type { NoteProjection, NoteTypeValue } from '@/shared/lib/storage';

/** Размер страницы списка: первая страница и каждая догрузка — по 50 строк (AC5). */
export const NOTES_PAGE_SIZE = 50;

/**
 * Режим экрана: обычный список или корзина (E6-S8, AC6).
 *
 * Режим — часть запроса к локальной базе, а не фильтр в JSX: список показывает
 * `READY` и черновики, корзина — `TOMBSTONED`. `PURGING`/`PURGED` не показывает
 * ни один из них (AD-46).
 */
export type NotesListMode = 'list' | 'trash';

/**
 * Пустое состояние списка, когда workspace ещё не известен (E2-S3, AC5).
 *
 * `workspaceId: null` означает «список не может читаться»: запроса к базе нет
 * вовсе, а на экране — пустое состояние. Так экран не показывает чужие или
 * синтетические строки, пока `entities/workspace` не нашёл личный workspace.
 *
 * К корзине это не относится (E6-S8, AC6): ей область не нужна, поэтому
 * `workspaceId: null` в режиме `trash` — не «нечего читать», а обычный вход, и
 * пустое состояние там своё (`trash-empty`).
 */
export const EMPTY_NOTES_LIST_STATE: NotesListState = {
  status: 'empty',
  rows: [],
  drafts: [],
  cursor: null,
  hasMore: false,
  loadingMore: false,
  error: null,
  failureKind: null,
  total: null,
};

/**
 * Состояние чтения списка: ровно четыре состояния из AC6/AC8.
 *
 * `loading` — первая страница ещё не прочитана (на экране скелетоны);
 * `ready` — строки есть, можно догружать; `empty` — чтение завершилось, строк
 * нет; `error` — первая страница не прочиталась, нужен повтор.
 */
export type NotesListStatus = 'loading' | 'ready' | 'empty' | 'error';

/**
 * Вид отказа чтения списка (E3H-S4, AC1, AC2).
 *
 * `retry` — временный отказ: повтор снимает запомненный отказ открытия базы и
 * читает снова. `restart-required` — база новее приложения: повторять нечего,
 * нужен перезапуск процесса, и действие повтора не должно звать открытие.
 * Отдельное поле, а не пятое состояние списка: четыре состояния закреплены
 * E1-S6, а вид отказа — свойство ошибки, а не этап чтения.
 */
export type NotesListFailureKind = 'retry' | 'restart-required';

/** Состояние списка заметок: данные, курсор и эфемерные флаги (AD-41). */
export interface NotesListState {
  /** Состояние чтения; при догрузке остаётся `ready`, а не `loading` (AC6). */
  readonly status: NotesListStatus;
  /** Уже прочитанные строки в порядке `updated_at DESC, id DESC` (AC5). */
  readonly rows: readonly NoteProjection[];
  /**
   * Черновики из outbox, которых ещё нет в `notes` (E6-S8, AC1).
   *
   * Отдельное поле, а не строки внутри `rows`: проекция — подтверждённое, а
   * черновик — намерение (AD-24). Список показывает и то, и другое, но `total`
   * и курсор относятся только к проекции.
   */
  readonly drafts: readonly NoteProjection[];
  /** Курсор следующей страницы; `null` — страниц больше нет или она не прочитана. */
  readonly cursor: string | null;
  /** Есть ли ещё страницы: `true`, пока `cursor !== null` (AC5). */
  readonly hasMore: boolean;
  /** Догрузка в процессе: защита от параллельных `loadMore` и повторных `onEndReached`. */
  readonly loadingMore: boolean;
  /** Сообщение последнего отказа; `null`, если отказов не было. */
  readonly error: string | null;
  /**
   * Вид последнего отказа (E3H-S4, AC1, AC2); `null` — отказов не было.
   *
   * `restart-required` означает терминальный отказ «схема новее приложения»:
   * экран говорит про перезапуск, а повтор не зовёт открытие базы. Успешное
   * чтение и начало новой попытки вид отказа снимают.
   */
  readonly failureKind: NotesListFailureKind | null;
  /**
   * Всего строк в workspace по `count` (AC3 из Story 1.5).
   *
   * Отдельное поле, а не `rows.length`: список читает страницы, и «всего» нужно
   * пользователю и проверке замеров до того, как прочитаны все страницы. Отказ
   * `count` не роняет список — тогда здесь `null`.
   */
  readonly total: number | null;
}

/** Запрос одной страницы у репозитория: курсор и размер (AC5). */
export interface NotesPageRequest {
  /**
   * Область списка; `null` — корзина, которой область не нужна (E6-S8, AC6).
   *
   * В режиме `list` значение обязательно: список без области не читается.
   */
  readonly workspaceId: string | null;
  readonly cursor: string | null;
  readonly limit: number;
  /** Режим выборки: `list` — `READY`, `trash` — `TOMBSTONED` (E6-S8, AC6). */
  readonly mode?: NotesListMode;
}

/** Страница вместе с черновиками первой страницы (E6-S8, AC1). */
export type NotesPageResult = NotesPage & {
  /** Черновики outbox; приходят только с первой страницей (`cursor === null`). */
  readonly drafts?: readonly NoteProjection[];
};

/** Загрузчик страницы: узкая точка подмены репозитория в тестах (AC8). */
export type NotesPageLoader = (request: NotesPageRequest) => Promise<NotesPageResult>;

/** Загрузчик общего числа строк; отказ не роняет список (AC8). */
export type NotesTotalLoader = (workspaceId: string | null) => Promise<number>;

/** Публичный результат хука: состояние плюс два действия (AC5, AC8). */
export interface NotesListResult extends NotesListState {
  /** Догружает следующую страницу; повторный вызов во время догрузки игнорируется. */
  loadMore: () => void;
  /** Повторяет то, что не удалось: первую страницу или догрузку (AC8). */
  retry: () => void;
}

/**
 * Параметры хука `useNotesList` (E2-S3, AC5).
 *
 * `workspaceId` обязателен и приходит только от `entities/workspace`: подставки
 * «workspace по умолчанию» больше нет — именно она делала список зависимым от
 * dev-сида. `null` — «workspace ещё не найден»: список отдаёт пустое состояние
 * и не обращается к базе.
 */
export interface UseNotesListOptions {
  /**
   * Workspace, чьи строки читаются; `null` — читать нечего (AC5).
   *
   * Исключение — режим `trash` (E6-S8, AC6): корзина читает `TOMBSTONED` всех
   * папок, поэтому область ей не нужна и `null` здесь значит «весь срез».
   */
  readonly workspaceId: string | null;
  /**
   * Режим: обычный список или корзина (E6-S8, AC6).
   *
   * Смена режима — новый контроллер и новое чтение с первой страницы: курсор
   * одной выборки недействителен для другой.
   */
  readonly mode?: NotesListMode;
  /**
   * Версия локальной проекции (E2-S3, AC6, AC7).
   *
   * Растёт, когда движок применил страницы с сервера; смена значения
   * перезапускает чтение с первой страницы. Без этого список остался бы
   * пустым после входа: первую страницу он прочитал до того, как проекция
   * получила строки.
   */
  readonly revision?: number;
}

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
 * Workspace, который показывает список в эпике 1.
 *
 * Ни авторизации, ни селектора workspace, ни сессии в эпике нет (AD-46, AD-50:
 * срезы создаются под первого потребителя), а dev-сид Story 1.5 пишет 1000
 * заметок именно в этот workspace. Значение сверяется с `SEED_WORKSPACE_ID`
 * тестом, чтобы константы не разъехались; с появлением сессии (Story 7) его
 * заменит реальный `workspaceId` — см. «Открытые вопросы» отчёта по E1-S6.
 */
export const DEFAULT_WORKSPACE_ID = 'seed-workspace-a';

/**
 * Состояние чтения списка: ровно четыре состояния из AC6/AC8.
 *
 * `loading` — первая страница ещё не прочитана (на экране скелетоны);
 * `ready` — строки есть, можно догружать; `empty` — чтение завершилось, строк
 * нет; `error` — первая страница не прочиталась, нужен повтор.
 */
export type NotesListStatus = 'loading' | 'ready' | 'empty' | 'error';

/** Состояние списка заметок: данные, курсор и эфемерные флаги (AD-41). */
export interface NotesListState {
  /** Состояние чтения; при догрузке остаётся `ready`, а не `loading` (AC6). */
  readonly status: NotesListStatus;
  /** Уже прочитанные строки в порядке `updated_at DESC, id DESC` (AC5). */
  readonly rows: readonly NoteProjection[];
  /** Курсор следующей страницы; `null` — страниц больше нет или она не прочитана. */
  readonly cursor: string | null;
  /** Есть ли ещё страницы: `true`, пока `cursor !== null` (AC5). */
  readonly hasMore: boolean;
  /** Догрузка в процессе: защита от параллельных `loadMore` и повторных `onEndReached`. */
  readonly loadingMore: boolean;
  /** Сообщение последнего отказа; `null`, если отказов не было. */
  readonly error: string | null;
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
  readonly workspaceId: string;
  readonly cursor: string | null;
  readonly limit: number;
}

/** Загрузчик страницы: узкая точка подмены репозитория в тестах (AC8). */
export type NotesPageLoader = (request: NotesPageRequest) => Promise<NotesPage>;

/** Загрузчик общего числа строк; отказ не роняет список (AC8). */
export type NotesTotalLoader = (workspaceId: string) => Promise<number>;

/** Публичный результат хука: состояние плюс два действия (AC5, AC8). */
export interface NotesListResult extends NotesListState {
  /** Догружает следующую страницу; повторный вызов во время догрузки игнорируется. */
  loadMore: () => void;
  /** Повторяет то, что не удалось: первую страницу или догрузку (AC8). */
  retry: () => void;
}

/**
 * Параметры хука `useNotesList`.
 *
 * `workspaceId` по умолчанию — workspace dev-сида: выбора workspace в эпике 1
 * нет, а подставлять его в каждом вызове экрана значило бы протащить решение о
 * сессии в страницу.
 */
export interface UseNotesListOptions {
  readonly workspaceId?: string;
}

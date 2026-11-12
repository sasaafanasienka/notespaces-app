/**
 * `useNoteContent` — единственная дверь экрана к контенту заметки (AC7, AD-50).
 *
 * Хук отдаёт состояние контента строки для текущей generation и два действия:
 * `refresh` — перечитать состояние из локальной базы (сети не касается) и
 * `load` — скачать и применить контент через контентный слой. Логика — в
 * `noteContentState.ts`, здесь только React: подписка, мемоизация зависимостей
 * и создание HTTP-клиента из сессии, переданной страницей.
 *
 * Почему сессия приходит аргументом. `entities/note` не импортирует
 * `entities/session`: кросс-импорт между срезами одного слоя запрещён, а
 * композиция живёт на странице (AD-50). Совместимость обеспечивает форма
 * объекта: `sessionAuth` из `entities/session` подходит сюда без приведения.
 *
 * Почему сеть не в `refresh`. Состояние контента определяется наличием строки
 * `yjs_snapshot` и реестром недоступности (AC7). Если бы чтение состояния ходило
 * в сеть, список из 25 строк делал бы 25 запросов при каждом рендере — ровно то,
 * что AD-54 запрещает (префетч ограничен окном и живёт в E2-S5).
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import { createApiClient, createFetchTransport, type HttpTransport } from '@/shared/api';
import {
  loadNoteContent,
  readContentUnavailableReason,
  readNoteContentState,
  setOpenNoteId,
  type NoteContentClient,
} from '@/shared/lib/content';
import { openAppDatabase, type Db } from '@/shared/lib/storage';

import {
  createNoteContentController,
  type NoteContentView,
} from './noteContentState';

/**
 * Доступ к сессии, нужный загрузке контента.
 *
 * Структурный тип, а не импорт `entities/session`: срез остаётся независимым, а
 * `sessionAuth` подходит по форме.
 */
export interface NoteContentAuth {
  /** Access-токен для `Authorization`; наружу не сохраняется. */
  getAccessToken(): string | null;
  /** Single-flight refresh по `401` (AD-36). */
  refreshAccess(): Promise<void>;
}

/** Параметры хука (AC7). */
export interface UseNoteContentOptions {
  readonly noteId: string;
  /** `notes.note_generation` — контент читается и пишется только для неё (AD-35). */
  readonly noteGeneration: number;
  /** `notes.type` — сверяется с `meta.noteType` документа (AD-4). */
  readonly noteType: string;
  /** Доступ к сессии; в приложении — `sessionAuth` из `entities/session`. */
  readonly auth: NoteContentAuth;
  /**
   * Разрешена ли загрузка (по умолчанию — да).
   *
   * `false` оставляет только чтение состояния: в `DEGRADED`/`LOGGED_OUT`
   * сетевых запросов быть не должно (AD-36).
   */
  readonly enabled?: boolean;
  /**
   * Транспорт для тестов и подмены; по умолчанию — `fetch` (AD-45).
   *
   * Игнорируется, если передан готовый `client`.
   */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
  /**
   * Готовый HTTP-клиент контентного слоя.
   *
   * Нужен, когда состояний контента читается много (список из 25 строк,
   * E2-S7): один клиент на экран вместо клиента на строку. Клиент по-прежнему
   * создаётся из сессии, просто это делает вызывающий.
   */
  readonly client?: NoteContentClient;
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Db>;
  /** Версия локальных данных: смена перечитывает состояние контента (AC7). */
  readonly revision?: number;
}

/** Результат хука: состояние контента плюс явные действия (AC7). */
export interface NoteContentResult extends NoteContentView {
  /** Скачивает и применяет контент (сеть — только здесь). */
  load: () => void;
  /** Перечитывает состояние без сети. */
  refresh: () => void;
}

/**
 * Состояние контента заметки для текущей generation (AC7).
 *
 * Возвращает `contentState: 'loaded' | 'missing' | 'unavailable'` — ровно то,
 * что нужно подписи строки: скачано, ещё не скачано или недоступно.
 */
export function useNoteContent(options: UseNoteContentOptions): NoteContentResult {
  const { noteId, noteGeneration, noteType, auth, enabled = true, revision } = options;
  const openDatabase = options.openDatabase ?? openAppDatabase;

  const transport = useMemo(
    () => options.transport ?? createFetchTransport(),
    [options.transport],
  );

  // Клиент тот же `shared/api`, что и у сессии: заголовок `Authorization` и
  // один вход в single-flight refresh на `401` (AD-36). Готовый клиент важнее
  // транспорта: так экран с многими строками создаёт один клиент, а не N.
  const client = useMemo(
    () =>
      options.client ??
      createApiClient({
        transport,
        apiOrigin: options.apiOrigin,
        getAccessToken: () => auth.getAccessToken(),
        onUnauthorized: () => auth.refreshAccess(),
      }),
    [options.client, transport, options.apiOrigin, auth],
  );

  const controller = useMemo(
    () =>
      createNoteContentController({
        readState: async () => {
          const db = await openDatabase();

          return readNoteContentState(db.driver, noteId, noteGeneration);
        },
        readUnavailableReason: () => readContentUnavailableReason(noteId, noteGeneration),
        load: enabled
          ? async () =>
              loadNoteContent({ client }, { noteId, noteType, noteGeneration })
          : undefined,
      }),
    // `revision` — вход для перечитывания: смена значения пересоздаёт ядро так
    // же, как это делает список (E2-S3, AC5).
    [client, enabled, noteId, noteGeneration, noteType, openDatabase, revision],
  );

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    void controller.refresh();

    return () => {
      controller.dispose();
    };
  }, [controller]);

  // Открытая заметка защищена от вытеснения (E2-S6, AC2; AD-55). Метка живёт
  // ровно столько, сколько открыт документ: пока пользователь смотрит заметку,
  // её контент не удаляется, даже если бюджет превышен. Снимается на уходе с
  // экрана — тогда следующий проход по бюджету сможет её вытеснить.
  useEffect(() => {
    setOpenNoteId(noteId);

    return () => {
      setOpenNoteId(null);
    };
  }, [noteId]);

  const load = useCallback(() => {
    void controller.load();
  }, [controller]);

  const refresh = useCallback(() => {
    void controller.refresh();
  }, [controller]);

  return { ...view, load, refresh };
}

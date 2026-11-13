/**
 * `useOpenNote` — React-связка открытой заметки (E3-S6, AC6, AC7, AC8).
 *
 * Вся логика жизненного цикла живёт в чистом контроллере `noteSession.ts`
 * (AC8): React Compiler выводит зависимости эффектов из потока данных, поэтому
 * «открыть/закрыть сокет и загрузить контент» нельзя держать на рукописных
 * массивах. Здесь — только привязка: `useMemo` собирает контроллер из зависимостей
 * среза, `useSyncExternalStore` отдаёт снимок, два эффекта вызывают
 * `activate`/`deactivate`.
 *
 * Почему сессия приходит аргументом. `entities/note` не импортирует
 * `entities/session` (кросс-импорт срезов запрещён, AD-50), поэтому страница
 * передаёт `userId`, `epoch`, `sessionState` и объект доступа к токену. Форма
 * `sessionAuth` подходит сюда без приведения.
 *
 * Почему сеть здесь, а не в странице. Страница не импортирует `shared/lib`
 * (Steiger `local/pages-no-shared-lib`): HTTP-клиент, контентный слой и движок
 * соединений живут за публичным API `entities/note` (AD-50, AD-41).
 *
 * Почему `activate` и `deactivate` в разных эффектах. `deactivate` в
 * зависимостях эффекта активации означал бы «закрыть сокет при каждой смене
 * `noteId` или состояния сессии» — то есть лишний разрыв и потерянный backoff.
 * Смена ключа — дело контроллера (одно закрытие и одно открытие, AC8), а
 * размонтирование — единственный повод снять защиту и закрыть соединение.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import { createApiClient, createFetchTransport, type ApiClient, type HttpTransport } from '@/shared/api';
import {
  compactWithDurableStateVector,
  loadNoteContent,
  openNoteDocument,
  readContentUnavailableReason,
  readNoteContentState,
  receiveRemoteUpdate,
  setOpenNoteId,
  type NoteContentClient,
} from '@/shared/lib/content';
import {
  closeRealtime,
  createApiTicketProvider,
  openRealtime,
  type AppStateLike,
} from '@/shared/lib/realtime';
import { listByIds, openAppDatabase, type Db } from '@/shared/lib/storage';

import { deviceAppState } from './deviceAppState';
import {
  createNoteSession,
  type NoteSessionAvailability,
  type NoteSessionNote,
  type NoteSessionState,
  type NoteSessionView,
} from './noteSession';
import { withTicketDiagnostics } from './ticketDiagnostics';

/**
 * Доступ к сессии, нужный открытию заметки.
 *
 * Структурный тип, а не импорт `entities/session`: срез остаётся независимым, а
 * `sessionAuth` подходит по форме (AD-50).
 */
export interface OpenNoteAuth {
  /** Access-токен для `Authorization`; наружу не сохраняется. */
  getAccessToken(): string | null;
  /** Single-flight refresh по `401` (AD-36). */
  refreshAccess(): Promise<void>;
  /** Поколение сессии: его смена закрывает прошлый сокет (AD-36). */
  getEpoch(): number;
  /**
   * Повтор сессии, пока `userId` пуст.
   *
   * Необязателен: тесты и старые вызывающие открывают заметку без него.
   * Своего интервала хук не заводит.
   */
  ensurePrincipal?(): Promise<void>;
}

/** Параметры хука (AC6, AC7). */
export interface UseOpenNoteOptions {
  /** Заметка из маршрута: экран открывает её по id, а не по позиции в списке (AC1). */
  readonly noteId: string;
  /** Пользователь; `null` — сессии нет, сокет не открывается. */
  readonly userId: string | null;
  /** Поколение сессии из снимка: смена закрывает прошлое соединение. */
  readonly epoch: number;
  /** Состояние сессии: сокет — только в `AUTHENTICATED` (AC6). */
  readonly sessionState: NoteSessionState;
  /** Доступ к сессии; в приложении — `sessionAuth` из `entities/session`. */
  readonly auth: OpenNoteAuth;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch` (AD-45). */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
  /** Готовый клиент; по умолчанию создаётся из сессии. */
  readonly client?: ApiClient;
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Db>;
  /** Адаптер `AppState`; по умолчанию — настоящий (AC6). */
  readonly appState?: AppStateLike;
}

/** Результат хука: состояние экрана плюс повтор загрузки (AC2). */
export interface OpenNoteResult extends NoteSessionView {
  /** Повторяет загрузку, не теряя показанный контент (AC2). */
  retry: () => void;
}

/**
 * Открывает заметку по id и держит её, пока смонтирован экран (AC6, AC7).
 *
 * Возвращает ровно то, что нужно странице: заголовок и блоки тела из документа,
 * состояние загрузки, состояние соединения и повтор. Ни документа, ни сокета
 * наружу не отдаёт: экран не имеет права писать в `Y.Doc` или в сокет (AD-27).
 */
export function useOpenNote(options: UseOpenNoteOptions): OpenNoteResult {
  const { noteId, userId, epoch, sessionState, auth } = options;
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const appState = options.appState ?? deviceAppState;

  const transport = useMemo(
    () => options.transport ?? createFetchTransport(),
    [options.transport],
  );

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
      createNoteSession({
        readNote: async (id): Promise<NoteSessionNote | null> => {
          const db = await openDatabase();
          const rows = await listByIds(db.driver, [id]);
          const row = rows[0];

          if (row === undefined) return null;

          return { noteId: row.id, noteType: row.type, generation: row.noteGeneration };
        },

        readAvailability: async (note): Promise<NoteSessionAvailability> => {
          const db = await openDatabase();
          const state = await readNoteContentState(db.driver, note.noteId, note.generation);
          const reason = readContentUnavailableReason(note.noteId, note.generation);

          if (state === 'unavailable') {
            return { state, reason: reason ?? 'SCHEMA_UNSUPPORTED' };
          }

          return state === 'loaded' ? { state, reason: null } : { state: 'missing', reason: null };
        },

        openDocument: async (note) => {
          const result = await openNoteDocument({
            noteId: note.noteId,
            generation: note.generation,
            noteType: note.noteType,
          });

          return result.doc;
        },

        downloadContent: async (note) => {
          const contentClient: NoteContentClient = client;

          return loadNoteContent(
            { client: contentClient },
            { noteId: note.noteId, noteType: note.noteType, noteGeneration: note.generation },
          );
        },

        receiveUpdate: async (input) =>
          receiveRemoteUpdate({
            noteId: input.noteId,
            generation: input.generation,
            update: input.update,
            doc: input.doc,
          }),

        compact: async (input) =>
          compactWithDurableStateVector({
            noteId: input.noteId,
            generation: input.generation,
            durableStateVector: input.durableStateVector,
          }),

        realtime: { open: openRealtime, close: closeRealtime },
        ticketProvider: withTicketDiagnostics(createApiTicketProvider(client)),
        appState,
        getEpoch: () => auth.getEpoch(),
        setOpenNoteId,
        recoverPrincipal:
          auth.ensurePrincipal === undefined
            ? undefined
            : () => auth.ensurePrincipal?.() ?? Promise.resolve(),
      }),
    [client, auth, openDatabase, appState],
  );

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  // Активация на монтирование и на каждую смену ключа. Чистки здесь нет
  // намеренно: закрытие прошлой сессии делает `activate` (AC8), а
  // размонтирование обрабатывает следующий эффект.
  useEffect(() => {
    void controller.activate({ userId, noteId, epoch, sessionState });
  }, [controller, userId, noteId, epoch, sessionState]);

  // Размонтирование: сокет закрыт, документ уничтожен, защита от вытеснения
  // снята (AC7). Отдельный эффект — чтобы смена `sessionState` не закрывала
  // соединение, которое движок сам разбудит (AC10).
  useEffect(
    () => () => {
      controller.deactivate();
    },
    [controller],
  );

  const retry = useCallback(() => {
    void controller.retry();
  }, [controller]);

  return { ...view, retry };
}

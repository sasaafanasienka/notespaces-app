/**
 * `useNoteContentPrefetch` — единственная дверь экрана к prefetch (E2-S5, AC9).
 *
 * Хук отдаёт ровно то, что нужно списку: счётчик `revision`, который растёт после
 * записи заголовков, и размер окна для диагностики. Страница передаёт только
 * видимые id — ни окна, ни очереди, ни `shared/lib` она не видит (AD-50, AC9).
 *
 * Почему заголовок перечитывается по подписке, а не сразу после загрузки.
 * Контентный слой пишет `notes.title` с дебаунсом 300 мс (AD-26). Если бы список
 * перечитывался в момент применения контента, он прочитал бы ещё `NULL` и больше
 * не узнал бы об изменении: заголовок появился бы только после следующего
 * события. Подписка на состоявшуюся запись даёт сигнал в правильный момент.
 *
 * Почему бюджет сессии обнуляется по переходу `enabled` в `true`. Единственный
 * путь, которым prefetch включается на смонтированном экране, — возврат сессии из
 * `DEGRADED` в `AUTHENTICATED` (AD-36); AC3 требует обнулить счётчик именно
 * тогда. Состояние сессии приходит аргументом, потому что `entities/note` не
 * импортирует `entities/session` (AD-50).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { createApiClient, createFetchTransport, type HttpTransport } from '@/shared/api';
import {
  getContentDiagnostics,
  readContentUnavailableReason,
  resetContentAvailability,
  resetContentDiagnostics,
  subscribeTitleWrites,
  type AppStateLike,
  type NoteContentClient,
} from '@/shared/lib/content';
import { openAppDatabase, type Db, type NoteProjection } from '@/shared/lib/storage';

import {
  createContentPrefetchEngine,
  type ContentPrefetchEngine,
} from './contentPrefetch';
import { deviceAppState } from './deviceAppState';
import { resolveNoteRowContentState, type NoteRowContentState } from './noteRowFormat';
import type { NoteContentAuth } from './useNoteContent';

/** Параметры хука (AC9). */
export interface UseNoteContentPrefetchOptions {
  /** Workspace списка; `null` — окно не собирается (AC1). */
  readonly workspaceId: string | null;
  /** Доступ к сессии; в приложении — `sessionAuth` из `entities/session`. */
  readonly auth: NoteContentAuth;
  /**
   * Разрешён ли prefetch (по умолчанию — да).
   *
   * `false` в `DEGRADED`/`LOGGED_OUT`: без валидного access-токена запрос всё
   * равно вернёт `401`, а пауза по сессии — требование AD-36 (AC7).
   */
  readonly enabled?: boolean;
  /**
   * Версия локальной проекции: смена пересобирает окно.
   *
   * Нужна, потому что строки могли смениться (обновление проекции, смена
   * generation) без изменения видимых id.
   */
  readonly revision?: number;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch` (AD-45). */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
  /** Готовый клиент контентного слоя (один на экран). */
  readonly client?: NoteContentClient;
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Db>;
  /** Адаптер `AppState`; по умолчанию — настоящий (AC7). */
  readonly appState?: AppStateLike;
  /** Параллельность; по умолчанию из конфига (2), потолок 4 (AC2). */
  readonly concurrency?: number;
}

/** Результат хука: заголовки скачанного окна и размер окна (AC5, AC8). */
export interface NoteContentPrefetchResult {
  /**
   * Заголовки, записанные контентным слоем для заметок окна.
   *
   * Значение приходит из подписки на состоявшуюся запись `notes.title`
   * (AD-26): список показывает его сразу, не дожидаясь перечитывания базы.
   * Отсутствие ключа означает «контент ещё не скачан» — строка показывает
   * плейсхолдер (AD-47).
   */
  readonly titles: ReadonlyMap<string, string | null>;
  /** Размер текущего окна, id (AC1). */
  readonly windowSize: number;
  /** Запросов в очереди прямо сейчас (диагностика, AC8). */
  readonly pending: number;
  /**
   * Растёт, когда меняется реестр недоступности контента (AC2).
   *
   * Отметки `unavailable` живут в памяти контентного слоя и меняются по ходу
   * пачки prefetch, не меняя ни `titles`, ни размер окна. Без этого счётчика
   * строка осталась бы «ещё не скачано» после того, как сервер уже ответил
   * отказом, и подпись была бы неверной.
   */
  readonly availabilityEpoch: number;
  /**
   * Состояние контента строки: `loaded` | `missing` | `unavailable` (AC2).
   *
   * Читает только локальное состояние (проекция и реестр недоступности) — в
   * сеть не ходит (AC1). Функция, а не карта: строку состояния нужно считать
   * для того, что экран уже прочитал, и не держать второй список id.
   */
  contentStateFor(note: NoteProjection): NoteRowContentState;
}

const EMPTY_VISIBLE: readonly string[] = [];

function joinKey(ids: readonly string[]): string {
  return ids.join('\u0000');
}

/**
 * Префетчит контент видимого окна списка (AC1–AC9).
 *
 * Один вызов на экран: хук создаёт область (AbortController) на монтирование,
 * собирает окно по видимым id, ставит его в очередь и отменяет всё при
 * размонтировании (AC6).
 */
export function useNoteContentPrefetch(
  visibleIds: readonly string[] = EMPTY_VISIBLE,
  options: UseNoteContentPrefetchOptions,
): NoteContentPrefetchResult {
  const { workspaceId, auth, enabled = true, revision } = options;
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
        apiOrigin: options.apiOrigin ?? undefined,
        getAccessToken: () => auth.getAccessToken(),
        onUnauthorized: () => auth.refreshAccess(),
      }),
    [options.client, transport, options.apiOrigin, auth],
  );

  const engine = useMemo<ContentPrefetchEngine | null>(() => {
    if (workspaceId === null) {
      return null;
    }

    return createContentPrefetchEngine({
      workspaceId,
      client,
      openDatabase,
      appState,
      concurrency: options.concurrency,
    });
  }, [workspaceId, client, openDatabase, appState, options.concurrency]);

  // Уход с экрана: ин-flight запросы прерываются, окно очищается (AC6).
  useEffect(
    () => () => {
      engine?.dispose();
    },
    [engine],
  );

  const [titles, setTitles] = useState<ReadonlyMap<string, string | null>>(
    () => new Map(),
  );
  const [pending, setPending] = useState(0);
  const [windowSize, setWindowSize] = useState(0);
  // Счётчик состояния контента (AC2): отметки недоступности меняются вне
  // `titles` и вне размера окна, поэтому нужен явный повод перерисовать строки.
  const [availabilityEpoch, setAvailabilityEpoch] = useState(0);
  const windowIds = useRef<ReadonlySet<string>>(new Set());

  // Заголовки пишет только контентный слой (AD-26); подписка — единственный
  // сигнал «в базе новое значение» для списка, который читает SQLite (AD-41).
  //
  // Почему список получает значение заголовка, а не только «перечитай». Запись
  // идёт отдельным соединением (`withExclusiveTransaction`, AD-25), и читатель
  // видит её не мгновенно: перечитывание сразу после записи возвращает прежний
  // `NULL`, а следующего сигнала уже не будет — строка навсегда осталась бы с
  // плейсхолдером (проверено на устройстве). Поэтому записанное значение
  // отдаётся списку напрямую, а база остаётся долговечным источником: при
  // следующем чтении (скролл, перезапуск) значение придёт из `notes.title`.
  useEffect(() => {
    if (engine === null) {
      return;
    }

    return subscribeTitleWrites((noteId, title) => {
      // Показываем только заметки текущего окна: чужая запись (например, с
      // другого экрана) не должна подменять строку этого списка.
      if (!windowIds.current.has(noteId)) {
        return;
      }

      setTitles((previous) => {
        if (previous.get(noteId) === title) {
          return previous;
        }

        const next = new Map(previous);
        next.set(noteId, title);

        return next;
      });
    });
  }, [engine]);

  // Бюджет сессии: новый процесс начинает с нуля, а возврат `DEGRADED →
  // AUTHENTICATED` обнуляет счётчик явно (AC3). Там же забываются отметки
  // недоступности и счётчики: они живут в памяти процесса, а не в базе, поэтому
  // полный wipe их не чистит (AD-37), и новая авторизованная сессия обязана
  // начать с чистого состояния — иначе заметка, недоступная прошлому
  // пользователю, осталась бы «недоступной» новому в той же generation.
  const wasEnabled = useRef(enabled);

  useEffect(() => {
    if (enabled && !wasEnabled.current) {
      engine?.resetSessionBudget();
      resetContentAvailability();
      resetContentDiagnostics();
    }

    wasEnabled.current = enabled;
  }, [enabled, engine]);

  const visibleKey = joinKey(visibleIds);

  useEffect(() => {
    if (engine === null) {
      return;
    }

    if (!enabled) {
      windowIds.current = new Set();
      setWindowSize(0);
      setAvailabilityEpoch((epoch) => epoch + 1);
      void engine.update([]);

      return;
    }

    let cancelled = false;

    void engine.update(visibleIds).then((ids) => {
      if (cancelled) {
        return;
      }

      windowIds.current = new Set(ids);
      setWindowSize(ids.length);
      setPending(engine.getSnapshot().pending);
      // Окно сменилось: у новых id могла уже стоять отметка недоступности из
      // прошлых проходов (AC2), поэтому состояние контента пересчитывается.
      setAvailabilityEpoch((epoch) => epoch + 1);

      if (ids.length === 0) {
        return;
      }

      // Диагностика на устройстве: одна структурная строка на проход окна.
      // Ни контента, ни заголовков, ни id — только счётчики (AD-39, AC8).
      const before = getContentDiagnostics().getSnapshot();

      void engine.drain().then(() => {
        if (cancelled) {
          return;
        }

        const after = getContentDiagnostics().getSnapshot();

        if (after.requests > before.requests) {
          // Числа бюджета устройства дописываются в ту же строку (E2-S6, AC9):
          // на release-сборке debug-маршрут закрыт, а logcat даёт те же байты,
          // число снапшотов и результат последнего вытеснения.
          console.info(
            `[content] prefetch window=${ids.length} requests=${after.requests - before.requests} ` +
              `notModified=${after.notModified - before.notModified} ` +
              `applied=${after.applied - before.applied} ` +
              `bytes=${after.downloadedBytes - before.downloadedBytes} ` +
              `sessionBytes=${after.sessionBytes} maxInFlight=${after.maxInFlight} ` +
              `storedBytes=${after.contentBytes} snapshots=${after.snapshotRows} ` +
              `budget=${after.contentBudgetBytes} ` +
              `evicted=${after.lastEvictedNotes ?? 'none'} exhausted=${after.budgetExhausted}`,
          );
        }

        setPending(engine.getSnapshot().pending);
        // Пачка закончилась: за время неё контентный слой мог пометить заметку
        // недоступной (`404`, guard схемы, слишком крупный ответ, вытеснение).
        // Подписи строк обязаны это увидеть (AC2).
        setAvailabilityEpoch((epoch) => epoch + 1);
      });
    });

    return () => {
      cancelled = true;
    };
    // `visibleKey` — тот же вход, что `visibleIds`, но стабильный между рендерами:
    // массив приходит новым объектом на каждый кадр прокрутки.
  }, [engine, enabled, visibleKey, revision]);

  /**
   * Состояние контента строки для списка (AC2).
   *
   * Только чтение: проекция (`notes.title`), реестр недоступности контентного
   * слоя и заголовки, записанные в этой сессии. Ни базы, ни сети — поэтому
   * список из 25 строк не стоит ни одного запроса (AC1).
   *
   * `availabilityEpoch` в зависимостях — не «лишняя»: он и есть повод
   * пересоздать функцию, когда отметки недоступности изменились, не тронув ни
   * `titles`, ни размер окна. Список реагирует на идентичность функции, поэтому
   * без счётчика подпись строки осталась бы прежней.
   */
  const resolveContentStateFor = useCallback(
    (note: NoteProjection): NoteRowContentState => {
      void availabilityEpoch;

      return resolveNoteRowContentState({
        unavailable: readContentUnavailableReason(note.id, note.noteGeneration) !== null,
        sessionTitle: titles.get(note.id),
        projectedTitle: note.title,
      });
    },
    [titles, availabilityEpoch],
  );

  return { titles, windowSize, pending, availabilityEpoch, contentStateFor: resolveContentStateFor };
}

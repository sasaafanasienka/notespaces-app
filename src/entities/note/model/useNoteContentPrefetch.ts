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
  readWorkspaceSnapshotKeys,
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
import {
  clearLocalHydrateSession,
  hydrateLocalNotePreviews,
  joinHydrateTargetsKey,
  mergeLocalHydratePreviews,
  resolveLocalHydrateReady,
  type ContentLocalHydrateTarget,
} from './contentLocalHydrate';
import { deviceAppState } from './deviceAppState';
import { resolveNoteListContentState, type NoteRowContentState } from './noteRowFormat';
import type { NoteContentAuth } from './useNoteContent';

const EMPTY_HYDRATE_TARGETS: readonly ContentLocalHydrateTarget[] = [];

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
  /**
   * Цели локального hydrate первой страницы (`list`).
   *
   * Читаются из SQLite до paint строк; сеть не нужна. Пустой/опущенный список —
   * `localHydrateReady` сразу `true` (trash, пустой seed).
   */
  readonly hydrateTargets?: readonly ContentLocalHydrateTarget[];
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
   * Отсутствие ключа означает «в этой сессии заголовок ещё не записан» —
   * строка берёт `notes.title` или плейсхолдер (AD-47). Скачан ли снимок,
   * эта карта не решает.
   */
  readonly titles: ReadonlyMap<string, string | null>;
  /**
   * Начало текста заметки, скачанного в этой сессии.
   *
   * Ключа нет, пока контент не прочитан: строка списка показывает либо превью,
   * либо пометку «контент не загружен». Превью приходит и при `304`, из
   * локального снапшота, поэтому после рестарта оно не пропадает.
   */
  readonly previews: ReadonlyMap<string, string>;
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
  /**
   * Локальный hydrate первой страницы завершён.
   *
   * Пока `false` в режиме `list`, страница держит скелетоны — без title-only
   * flash. Не зависит от `enabled`/сети: читает только SQLite.
   */
  readonly localHydrateReady: boolean;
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
  const hydrateTargets = options.hydrateTargets ?? EMPTY_HYDRATE_TARGETS;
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

  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  /**
   * Ключ последней завершённой hydrate-пачки.
   *
   * Сравнение с текущим `hydrateKey` синхронно: иначе один кадр с непустыми
   * targets и ещё `true` из прошлого empty-seed дал бы title-only flash.
   * `null` — пачка этого workspace ещё не завершалась (или область сменилась).
   */
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);
  const hydrateKey = joinHydrateTargetsKey(hydrateTargets);
  const localHydrateReady = resolveLocalHydrateReady({
    workspaceId,
    hydrateTargets,
    hydratedKey,
  });

  const onPreview = useCallback((noteId: string, preview: string) => {
    setPreviews((previous) => {
      if (previous.get(noteId) === preview) {
        return previous;
      }

      const next = new Map(previous);
      next.set(noteId, preview);

      return next;
    });
  }, []);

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
      onPreview,
    });
  }, [workspaceId, client, openDatabase, appState, options.concurrency, onPreview]);

  // Смена области — чужие превью: карта и ключ hydrate сбрасываются.
  useEffect(() => {
    const cleared = clearLocalHydrateSession();
    setPreviews(cleared.previews);
    setHydratedKey(cleared.hydratedKey);
  }, [workspaceId]);

  // Локальный hydrate первой страницы: до ready страница держит скелетоны.
  // Не зависит от `enabled` — DEGRADED тоже читает снапшоты (AD-36).
  useEffect(() => {
    if (workspaceId === null || hydrateTargets.length === 0) {
      return;
    }

    let cancelled = false;
    const key = hydrateKey;

    void hydrateLocalNotePreviews(openDatabase, hydrateTargets).then((seeded) => {
      if (cancelled) {
        return;
      }

      setPreviews((previous) => mergeLocalHydratePreviews(previous, seeded));
      setHydratedKey(key);
    });

    return () => {
      cancelled = true;
    };
  }, [workspaceId, openDatabase, hydrateKey, revision]);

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
  // Пакет и workspace, для которого он прочитан, меняются одним setState.
  // Пока id не совпал с текущим, это тот же «пакет не готов», что `null`:
  // первый кадр после смены workspace не режет строки чужим Set.
  const [snapshotPack, setSnapshotPack] = useState<{
    readonly workspaceId: string;
    readonly keys: ReadonlySet<string>;
  } | null>(null);
  // Запись заголовка значит «снимок уже закоммичен», но пакет ещё старый.
  // Id здесь не доказывает `loaded`: он только запрещает `missing`, пока
  // чтение, начатое после записи, не вернётся. Само значение title — текст строки.
  const pendingSnapshotReads = useRef(new Map<string, number>());
  const [pendingSnapshotEpoch, setPendingSnapshotEpoch] = useState(0);
  const snapshotReadId = useRef(0);
  const [snapshotRefresh, setSnapshotRefresh] = useState(0);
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

      // Снимок уже на диске, пакет ключей ещё может быть старым. Пока чтение
      // после этой записи не вернулось, строку нельзя пометить `missing`.
      // Значение `title` в решение «скачано / нет» не входит.
      pendingSnapshotReads.current.set(noteId, snapshotReadId.current);
      setPendingSnapshotEpoch((epoch) => epoch + 1);
      setSnapshotRefresh((epoch) => epoch + 1);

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

  // Пакет ключей `(note_id, generation)` вместе с workspace, который читали.
  // Несовпадение с текущим workspace видно на том же кадре, без ожидания эффекта.
  useEffect(() => {
    if (workspaceId === null) {
      return;
    }

    const readWorkspaceId = workspaceId;
    const readId = snapshotReadId.current + 1;
    snapshotReadId.current = readId;
    let cancelled = false;

    void openDatabase()
      .then((db) => readWorkspaceSnapshotKeys(db.driver, readWorkspaceId))
      .then((rows) => {
        if (cancelled || readId !== snapshotReadId.current) {
          return;
        }

        setSnapshotPack({
          workspaceId: readWorkspaceId,
          keys: new Set(rows.map((key) => `${key.noteId}\u0000${key.generation}`)),
        });

        let dropped = false;

        for (const [noteId, markedAt] of pendingSnapshotReads.current) {
          if (markedAt < readId) {
            pendingSnapshotReads.current.delete(noteId);
            dropped = true;
          }
        }

        if (dropped) {
          setPendingSnapshotEpoch((epoch) => epoch + 1);
        }
      })
      .catch(() => {
        // Пустой набор здесь был бы ложным `missing` на все строки, если
        // снимки на диске есть, а чтение споткнулось. Оставляем прежние ключи.
      });

    return () => {
      cancelled = true;
    };
  }, [workspaceId, openDatabase, revision, availabilityEpoch, snapshotRefresh]);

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
   * Состояние контента строки для списка (E3H-S2, AC2).
   *
   * Факт снимка — пакет ключей, не `notes.title` и не карта `titles`. `titles`
   * остаётся текстом строки. Отметка недоступности сильнее и до чтения пакета.
   * Пока пакет не вернулся (или запись снимка ещё не попала в последний
   * ответ), `missing` не ставится: иначе строка со снимком на диске вспыхнет
   * ложной пометкой.
   *
   * `availabilityEpoch` пересоздаёт функцию, когда отметки недоступности
   * изменились, не тронув ни `titles`, ни размер окна.
   */
  const resolveContentStateFor = useCallback(
    (note: NoteProjection): NoteRowContentState => {
      void availabilityEpoch;
      void pendingSnapshotEpoch;

      const pack =
        snapshotPack !== null && snapshotPack.workspaceId === workspaceId ? snapshotPack : null;

      return resolveNoteListContentState({
        unavailable: readContentUnavailableReason(note.id, note.noteGeneration) !== null,
        packReady: pack !== null,
        pending: pendingSnapshotReads.current.has(note.id),
        hasKey: pack !== null && pack.keys.has(`${note.id}\u0000${note.noteGeneration}`),
      });
    },
    [snapshotPack, workspaceId, availabilityEpoch, pendingSnapshotEpoch],
  );

  return {
    titles,
    previews,
    windowSize,
    pending,
    availabilityEpoch,
    contentStateFor: resolveContentStateFor,
    localHydrateReady,
  };
}

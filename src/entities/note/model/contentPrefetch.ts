/**
 * Сборка окна prefetch для экрана списка (E2-S5, AC1, AC5, AC6, AC9).
 *
 * Зачем отдельный модуль, а не всё в хуке. Рендерера в тестовом стеке нет
 * (инвариант 3 эпика 2), поэтому сборка окна — чтение строк по видимым id, чтение
 * следующих строк списка, состояния контента, вызов чистой функции окна и
 * постановка окна в очередь — живёт здесь и проверяется без React. Хук
 * (`useNoteContentPrefetch`) остаётся тонкой привязкой: мемоизация и отписка.
 *
 * Что здесь важно:
 * - страница передаёт **только видимые id** (AC9). Метаданные строки
 *   (`note_generation`, `type`, `lifecycle`, `updated_at`) читаются из локальной
 *   проекции: без них нельзя ни скачать контент, ни отличить `READY` от
 *   tombstone;
 * - «впереди» читается keyset-страницей после последней видимой строки, а не
 *   листанием с начала: экран может стоять в середине списка из тысячи строк;
 * - строки с терминальным отказом (реестр недоступности) исключаются до
 *   очереди; строки со снапшотом — нет: повторный запрос по ним дешёвый (`304`
 *   без тела). Внутри одной области повторы отсекает очередь (AC5);
 * - каждая сборка окна — это один проход: `update` отменяет предыдущий сбор, если
 *   скролл успел измениться, иначе два прохода поставили бы в очередь разные окна.
 */

import {
  CONTENT_PREFETCH_AHEAD_SCREENS,
  CONTENT_PREFETCH_MAX_IDS,
  CONTENT_PREFETCH_MIN_SCREEN_ROWS,
} from '@/shared/config';
import {
  computePrefetchWindow,
  createPrefetchQueue,
  createRateLimiter,
  createSessionBudget,
  getContentDiagnostics,
  getSessionBudget,
  loadNoteContent,
  readContentUnavailableReason,
  type AppStateLike,
  type NoteContentClient,
  type PrefetchDiagnostics,
  type PrefetchLoader,
  type PrefetchQueue,
  type PrefetchTarget,
  type RateLimiter,
  type SessionBudget,
  type TitleWriter,
} from '@/shared/lib/content';
import { listAfter, listByIds, type Db, type NoteProjection } from '@/shared/lib/storage';

/** Зависимости сборки окна и очереди. */
export interface ContentPrefetchDeps {
  readonly workspaceId: string;
  readonly client: NoteContentClient;
  readonly openDatabase: () => Promise<Pick<Db, 'driver'>>;
  /** Адаптер `AppState`; без него очередь работает до отмены (AC7). */
  readonly appState?: AppStateLike;
  /** Параллельность; по умолчанию `CONTENT_MAX_CONCURRENT` (2), потолок 4. */
  readonly concurrency?: number;
  /** Счётчики; по умолчанию процессные (AC8). */
  readonly diagnostics?: PrefetchDiagnostics;
  /**
   * Писатель заголовка; по умолчанию — общий на процесс (AD-26).
   *
   * Вход нужен тестам: настоящий писатель держит дебаунс 300 мс на реальном
   * `setTimeout`, а тесты обязаны обходиться без реальных таймеров.
   */
  readonly titleWriter?: TitleWriter;
  /**
   * Предел бюджета сессии, байт.
   *
   * Отдельный вход нужен тестам и замерам: 12 MiB модельного трафика гонять
   * бессмысленно, а «остановка ровно на границе» проверяется на малом пределе.
   */
  readonly sessionBudgetBytes?: number;
  /** Часы лимитера; в тестах — модельные. */
  readonly now?: () => number;
  /** Пауза лимитера; в тестах — двигающая модельные часы. */
  readonly sleep?: (ms: number) => Promise<void>;
  /**
   * Готовый лимитер; по умолчанию создаётся из `now`/`sleep`.
   *
   * Вход нужен замерам (AC8): фактическая частота — это моменты стартов лимитера,
   * а не моменты выхода запроса в транспорт, между ними лежит чтение базы.
   */
  readonly rateLimiter?: RateLimiter;
}

/** Снимок движка prefetch для хука и диагностики. */
export interface ContentPrefetchSnapshot {
  readonly windowSize: number;
  readonly pending: number;
  readonly inFlight: number;
  readonly paused: boolean;
  readonly stoppedReason: 'budget' | 'cancelled' | null;
}

/** Движок prefetch одного экрана: окно, очередь, бюджет (AC1–AC8). */
export interface ContentPrefetchEngine {
  /**
   * Пересобирает окно по видимым id и ставит его в очередь.
   *
   * Возвращает id, попавшие в окно: хук по ним решает, какие записи заголовков
   * перечитывать (AC5), а тесты — какой размер окна получился.
   */
  update(visibleIds: readonly string[]): Promise<readonly string[]>;
  /** Обнуляет бюджет сессии: возврат `DEGRADED → AUTHENTICATED` (AC3). */
  resetSessionBudget(): void;
  /** Снимок очереди. */
  getSnapshot(): ContentPrefetchSnapshot;
  /** Ждёт, пока очередь опустеет или остановится (тесты, замеры). */
  drain(): Promise<void>;
  /** Отменяет область: уход с экрана (AC6). */
  dispose(): void;
}

/** Число строк «впереди», которое имеет смысл прочитать одним запросом. */
function aheadReadLimit(screenRows: number): number {
  // Экран вперёд + запас на строки, отфильтрованные окном (не-`READY`, уже
  // скачанные): запас — ещё один экран, иначе окно недобирало бы строки.
  return Math.min(
    CONTENT_PREFETCH_MAX_IDS,
    Math.max(screenRows, CONTENT_PREFETCH_MIN_SCREEN_ROWS) *
      (CONTENT_PREFETCH_AHEAD_SCREENS + 1),
  );
}

/** Упорядочивает прочитанные строки по порядку видимых id (AC1). */
function orderByVisibleIds(
  rows: readonly NoteProjection[],
  visibleIds: readonly string[],
): readonly NoteProjection[] {
  const byId = new Map(rows.map((row) => [row.id, row] as const));
  const ordered: NoteProjection[] = [];

  for (const id of visibleIds) {
    const row = byId.get(id);

    if (row !== undefined) {
      ordered.push(row);
    }
  }

  return ordered;
}

/**
 * Собирает цели окна для экрана (AC1, AC5, AC9).
 *
 * Возвращает уже отфильтрованный список: только `READY`, без дублей, без того,
 * что уже скачано или помечено недоступным, в порядке списка и не длиннее
 * потолка окна.
 */
export async function collectPrefetchTargets(
  input: {
    readonly driver: Db['driver'];
    readonly workspaceId: string;
    readonly visibleIds: readonly string[];
  },
  options: {
    readonly aheadScreens?: number;
    readonly minScreenRows?: number;
    readonly maxIds?: number;
  } = {},
): Promise<readonly PrefetchTarget[]> {
  const visibleIds = Array.from(new Set(input.visibleIds));

  if (visibleIds.length === 0) {
    return [];
  }

  const visibleRows = orderByVisibleIds(
    await listByIds(input.driver, visibleIds),
    visibleIds,
  );
  const anchor = visibleRows[visibleRows.length - 1];

  const aheadRows =
    anchor === undefined
      ? []
      : (
          await listAfter(
            input.driver,
            input.workspaceId,
            { updatedAt: anchor.updatedAt, id: anchor.id },
            {
              limit: aheadReadLimit(
                Math.max(visibleRows.length, options.minScreenRows ?? CONTENT_PREFETCH_MIN_SCREEN_ROWS),
              ),
            },
          )
        ).rows;

  const candidates: readonly NoteProjection[] = [...visibleRows, ...aheadRows];

  // Терминальные отказы (`404`/`409`, guard'ы схемы, слишком крупный ответ)
  // известны из реестра в памяти (E2-S4, AC7): повторять такой запрос в этой
  // сессии бессмысленно, поэтому строки исключаются из окна до очереди.
  //
  // Снапшоты при этом **не** исключаются: повторный запрос по заметке, у которой
  // контент уже скачан, уходит с `If-None-Match` и получает `304` — дешёвую
  // проверку актуальности без тела и без применения (AC5, AD-54). Внутри одной
  // области повторы отсекает очередь, поэтому 25 прокруток списка не дают 25
  // запросов по одной строке.
  const unavailableIds = candidates
    .filter(
      (row) =>
        readContentUnavailableReason(row.id, row.noteGeneration) !== null,
    )
    .map((row) => row.id);

  const windowIds = computePrefetchWindow({
    rows: candidates.map((row) => ({
      id: row.id,
      ready: row.lifecycle === 'READY',
    })),
    visibleIds,
    downloadedIds: unavailableIds,
    aheadScreens: options.aheadScreens,
    minScreenRows: options.minScreenRows,
    maxIds: options.maxIds,
  });

  const byId = new Map(candidates.map((row) => [row.id, row] as const));
  const targets: PrefetchTarget[] = [];

  for (const id of windowIds) {
    const row = byId.get(id);

    if (row === undefined) {
      continue;
    }

    targets.push({
      noteId: row.id,
      noteGeneration: row.noteGeneration,
      noteType: row.type,
    });
  }

  return targets;
}

/**
 * Загрузчик окна поверх контентного слоя (AC4, AC5).
 *
 * Отказы не превращаются здесь: `ContentError` (слишком крупный ответ) и
 * `ApiError` (сеть, `429`/`503`) уходят в очередь как исключения, и она решает,
 * что делать с заметкой и с бюджетом. Иначе правило «крупная заметка помечается
 * недоступной, очередь идёт дальше» жило бы в двух местах.
 */
function createLoader(
  client: NoteContentClient,
  openDatabase: () => Promise<Pick<Db, 'driver'>>,
  titleWriter: TitleWriter | undefined,
): PrefetchLoader {
  return async (target, signal) => {
    const result = await loadNoteContent(
      { client, openDatabase, titleWriter },
      {
        noteId: target.noteId,
        noteType: target.noteType,
        noteGeneration: target.noteGeneration,
        signal,
      },
    );

    switch (result.kind) {
      case 'applied':
        return { kind: 'applied', bytes: result.updateBytes, title: result.title };
      case 'not-modified':
        return { kind: 'not-modified' };
      case 'unavailable':
        return { kind: 'unavailable', reason: result.reason };
    }
  };
}

/**
 * Создаёт движок prefetch экрана (AC1–AC8).
 *
 * Один движок — одна область: `dispose` отменяет in-flight запросы, и повторный
 * вход создаёт новую область и новое окно (AC6). Счётчик бюджета при этом общий
 * на процесс (`getSessionBudget`): уход с экрана не должен обнулять уже
 * скачанное за сессию, иначе лимит 12 MiB обходился бы прокруткой туда и обратно
 * (AC3). Сбрасывают его только старт процесса и возврат `DEGRADED →
 * AUTHENTICATED` — второе делает хук.
 */
export function createContentPrefetchEngine(deps: ContentPrefetchDeps): ContentPrefetchEngine {
  const diagnostics = deps.diagnostics ?? getContentDiagnostics();
  const openDatabase = deps.openDatabase;
  // Счётчик сессии — общий на процесс, если тест не передал свой предел: см.
  // `getSessionBudget` (уход с экрана не должен обнулять израсходованное, AC3).
  const budget: SessionBudget =
    deps.sessionBudgetBytes === undefined
      ? getSessionBudget({
          onChange: (snapshot) => {
            diagnostics.session(snapshot.spentBytes, snapshot.budgetBytes);
          },
        })
      : createSessionBudget({
          budgetBytes: deps.sessionBudgetBytes,
          onChange: (snapshot) => {
            diagnostics.session(snapshot.spentBytes, snapshot.budgetBytes);
          },
        });
  const rateLimiter =
    deps.rateLimiter ?? createRateLimiter({ now: deps.now ?? (() => Date.now()), sleep: deps.sleep });
  const queue: PrefetchQueue = createPrefetchQueue({
    load: createLoader(deps.client, openDatabase, deps.titleWriter),
    rateLimiter,
    budget,
    diagnostics,
    appState: deps.appState,
    concurrency: deps.concurrency,
  });

  let generation = 0;

  return {
    async update(visibleIds: readonly string[]): Promise<readonly string[]> {
      // Скролл мог обогнать сборку окна: тогда результат устарел и в очередь не
      // ставится — иначе два окна подряд сдвигали бы очередь назад.
      generation += 1;
      const current = generation;

      if (visibleIds.length === 0) {
        queue.setWindow([]);

        return [];
      }

      try {
        const db = await openDatabase();
        const targets = await collectPrefetchTargets(
          { driver: db.driver, workspaceId: deps.workspaceId, visibleIds },
          {},
        );

        if (current !== generation) {
          return [];
        }

        queue.setWindow(targets);

        return targets.map((target) => target.noteId);
      } catch {
        // Отказ чтения проекции не должен ломать экран: список продолжает
        // показывать плейсхолдеры, а окно попробует собраться на следующем кадре.
        queue.setWindow([]);

        return [];
      }
    },

    resetSessionBudget(): void {
      budget.reset();
    },

    getSnapshot(): ContentPrefetchSnapshot {
      const snapshot = queue.getSnapshot();

      return {
        windowSize: snapshot.windowSize,
        pending: snapshot.pending.length,
        inFlight: snapshot.inFlight.length,
        paused: snapshot.paused,
        stoppedReason: snapshot.stoppedReason,
      };
    },

    drain: () => queue.drain(),

    dispose(): void {
      queue.dispose();
    },
  };
}

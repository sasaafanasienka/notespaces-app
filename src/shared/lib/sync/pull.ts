/**
 * Pull: страницы change feed до `hasMore:false` (E6-S4; AD-7, AD-25, AD-30, AD-32).
 *
 * Что здесь есть. Один прогон `pullPages`: прочитать `sync_state` пользователя,
 * запросить страницу (без курсора — только для initial sync), проверить
 * `watermark` снапшота, сравнить `authorizationGeneration`, классифицировать и
 * применить страницу одной транзакцией (`changes.ts`), перейти к следующей, пока
 * сервер не скажет `hasMore:false`. Плюс `createPullRunner` — единственный
 * владелец single-flight и набора «остановленных» workspace (AD-30).
 *
 * Чего здесь нет и почему:
 * - **сессии, тикетов, Yjs и компакции.** Порядок шагов (initial snapshot → push
 *   → pull → тикеты → Yjs → компакция) выстраивает S7. Движок получает базу,
 *   клиент и `getUserId`/`getEpoch` портами и не импортирует
 *   `shared/lib/session` (AD-50): иначе кросс-импорт между срезами одного слоя.
 * - **остановки на барьере.** `ACCESS_REVOKED` больше не останавливает страницу
 *   (E6-S5): барьер исполняется строгим порядком AD-32 внутри той же транзакции,
 *   а результат purge возвращается вызывающему счётчиками и трассой. Отказ
 *   применения остаётся только у неизвестного вида (AC6 S4).
 * - **второго пути применения страницы.** Курсор, `watermark` и generation
 *   пишет только `applyPageInTransaction`; `pull.ts` открывает транзакцию ровно
 *   один раз — для сброса курсора по `400`/смене `watermark` (AC8, AC2).
 * - **разбора курсора.** Курсор — серверная строка: сохраняется, отдаётся назад и
 *   не переиспользуется для другой identity (AD-37: состояние читается по
 *   `userId`, поэтому смена пользователя даёт `null`-курсор сама по себе).
 */

import {
  ApiError,
  SYNC_PULL_PAGE_LIMIT,
  type ApiClient,
  type SyncPullPage,
} from '../../api';
import type { SqlDriver } from '../storage';
import {
  ChangesError,
  applyPageInTransaction,
  classifyPage,
} from './changes';
import type { AccessRevokedOutcome } from './purge';
import {
  readSyncState,
  resetCursorInTransaction,
  type SyncState,
} from './state';

/**
 * Предохранитель от бесконечного `hasMore: true` (AC3).
 *
 * Тысяча страниц по 200 — двести тысяч изменений; больше любого реального
 * ответа. Если сервер повторяет `hasMore: true` с тем же намерением, прогон
 * обязан закончиться типизированно, а не крутиться на глазах у пользователя.
 */
export const PULL_MAX_PAGES = 1000;

/**
 * Сколько раз в одном прогоне допускается перезапуск снапшота (AC2).
 *
 * Один: первый раз смена `watermark` — это «сервер начал новый снапшот, старый
 * курсор не годится», и курсор с watermark сбрасываются. Второй раз означает, что
 * лента нестабильна; прогон возвращает `watermark-changed`, а не крутится вечно.
 */
export const PULL_MAX_SNAPSHOT_RESTARTS = 1;

/** Коды типизированных отказов прогона (AC1; AD-38). */
export const PULL_ERROR_CODES = [
  'INVALID_SYNC_PAGE',
  'SYNC_STATE_USER_MISSING',
  'PULL_PAGE_LIMIT',
] as const;

/** Код отказа прогона pull. */
export type PullErrorCode = (typeof PULL_ERROR_CODES)[number];

/**
 * Типизированный отказ прогона pull.
 *
 * В сообщении — только числа страниц и коды, ни курсора, ни `watermark` целиком,
 * ни `raw_json` (AD-39). Отдельный класс, а не `Error` с текстом: S7 обязан
 * различать «неверная страница» (`INVALID_SYNC_PAGE`), «нет принципала»
 * (`SYNC_STATE_USER_MISSING`) и «лента не кончается» (`PULL_PAGE_LIMIT`).
 */
export class PullError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: PullErrorCode;

  constructor(code: PullErrorCode, message: string) {
    super(message);
    this.name = 'PullError';
    this.code = code;
  }
}

/** Клиент, которого движку достаточно: одна операция контракта. */
export type PullClient = Pick<ApiClient, 'pullSyncChanges'>;

/** Событие страницы: только счётчики, виды и флаги (AD-39). */
export interface PullPageEvent {
  /** Номер страницы в прогоне, начиная с 1. */
  readonly page: number;
  /** Сколько изменений пришло в странице. */
  readonly changes: number;
  /** Сколько изменений применено с записью. */
  readonly applied: number;
  /** Сколько применено без записи (версия/идемпотентность). */
  readonly ignored: number;
  /** Сколько классифицировано без локальной таблицы. */
  readonly classified: number;
  /** Сколько пропущено из-за остановленного workspace. */
  readonly skipped: number;
  /** Сколько пропущено из-за отозванного доступа (AC8 S5). */
  readonly fenced: number;
  /** Сколько повторов `changeId` в странице. */
  readonly duplicates: number;
  /** Сколько барьеров исполнено на этой странице (AC1 S5). */
  readonly purgedWorkspaces: number;
  /** Сколько строк проекции вычищено барьерами. */
  readonly purgedNotes: number;
  /** Сколько строк расписаний вычищено барьерами (E7-S2, AC7). */
  readonly purgedSchedules: number;
  /** Сколько строк occurrence вычищено барьерами (E7-S2, AC7). */
  readonly purgedOccurrences: number;
  /** Сколько строк контента вычищено барьерами. */
  readonly purgedContentRows: number;
  /** Сколько команд отброшено барьерами. */
  readonly purgedCommands: number;
  /** Сколько сокетов закрыто барьерами (AC3 S5). */
  readonly closedSockets: number;
  /** Число изменений по видам. */
  readonly countsByKind: Readonly<Record<string, number>>;
  /** Флаг сервера «страницы ещё есть». */
  readonly hasMore: boolean;
  /** Флаг сервера «это перечисление снапшота». */
  readonly snapshot: boolean;
  /** Поколение авторизации страницы. */
  readonly authorizationGeneration: number;
}

/** Порты движка: база, клиент и то, что среда подменяет в тестах. */
export interface PullPorts {
  /** Локальная база: проекция, `sync_state` и транзакции страницы. */
  readonly driver: SqlDriver;
  /** Клиент контракта; в тестах — `createApiClient` поверх `FakeTransport`. */
  readonly client: PullClient;
  /**
   * `userId` текущей сессии (AD-37).
   *
   * Функция, а не значение: поколение и личность читаются в момент прогона, а
   * `sync_state` пишется только по текущему пользователю.
   */
  readonly getUserId: () => string | null;
  /**
   * Поколение сессии (`SessionSnapshot.epoch`, AD-36).
   *
   * Необязателен на уровне типа и обязателен на композиционном корне — как у
   * push: ответ мёртвого поколения не применяется.
   */
  readonly getEpoch?: () => number;
  /** Размер страницы; по умолчанию `SYNC_PULL_PAGE_LIMIT` (AC1). */
  readonly limit?: number;
  /** Отмена прогона; передаётся в запросы. */
  readonly signal?: AbortSignal;
  /** Явный предел страниц; по умолчанию `PULL_MAX_PAGES`. */
  readonly maxPages?: number;
  /** Явный предел перезапусков снапшота; по умолчанию `PULL_MAX_SNAPSHOT_RESTARTS`. */
  readonly maxSnapshotRestarts?: number;
  /** Уже остановленные workspace: их изменения не применяются (AC6). */
  readonly stoppedWorkspaces?: ReadonlySet<string>;
  /** Момент маркера барьера; инъектируется тестом (AC6 S5). */
  readonly now?: () => number;
  /** Наблюдаемость: только счётчики, виды и флаги (AD-39). */
  readonly onPage?: (event: PullPageEvent) => void;
}

/** Общие поля каждого исхода прогона. */
interface PullRunBase {
  /** Сколько страниц запрошено. */
  readonly pages: number;
  /** Набор остановленных workspace после прогона (AC6). */
  readonly stoppedWorkspaces: readonly string[];
  /** Число изменений по видам за прогон. */
  readonly countsByKind: Readonly<Record<string, number>>;
}

/** Итог одного прогона pull. */
export type PullRunResult = PullRunBase &
  (
    /** Лента дочитана: `hasMore: false`. */
    | {
        readonly outcome: 'complete';
        readonly changes: number;
        readonly applied: number;
        readonly ignored: number;
        readonly classified: number;
        readonly skipped: number;
        readonly fenced: number;
        readonly duplicates: number;
        /** Сохранённый курсор: последний `nextCursor`, не обнуляется (AC3). */
        readonly cursor: string;
        readonly watermark: string;
        readonly authorizationGeneration: number;
        /** Был ли в прогоне снапшот. */
        readonly snapshot: boolean;
        /** `snapshot: true` и `hasMore: false` на последней странице (AC2). */
        readonly snapshotCompleted: boolean;
        /** Что вычищено барьерами за прогон, в порядке страниц (AC1 S5). */
        readonly purges: readonly AccessRevokedOutcome[];
        /** Workspace, с которых прогон снял маркер (AC6 S5). */
        readonly unfenced: readonly string[];
      }
    /** `400` на отправленный курсор: курсор сброшен, дальше — initial sync (AC8). */
    | { readonly outcome: 'initial-sync-required'; readonly cursor: string }
    /** Поколение страницы ниже локального: не применено, курсор не двинулся (AC7). */
    | {
        readonly outcome: 'stale-generation';
        readonly localGeneration: number;
        readonly pageGeneration: number;
      }
    /** Неизвестный вид: страница не применена, курсор не двинулся (AC6). */
    | { readonly outcome: 'unsupported'; readonly changeId: string; readonly changeKind: string }
    /** Снапшот сменил `watermark` повторно: курсор сброшен, прогон завершён (AC2). */
    | { readonly outcome: 'watermark-changed' }
    /** Поколение сессии или личность сменились посреди прогона (AD-36). */
    | { readonly outcome: 'discarded' }
  );

/** Проверяет, что поколение и личность не сменились посреди прогона (AD-36). */
function makeIdentityGate(
  ports: PullPorts,
  userId: string,
  epoch: number | null,
): () => boolean {
  return (): boolean => {
    if (ports.getUserId() !== userId) {
      return true;
    }

    return epoch !== null && ports.getEpoch !== undefined && ports.getEpoch() !== epoch;
  };
}

/** Прибавляет счётчики страницы к счётчикам прогона. */
function addCounts(
  target: Record<string, number>,
  source: Readonly<Record<string, number>>,
): void {
  for (const [kind, count] of Object.entries(source)) {
    target[kind] = (target[kind] ?? 0) + count;
  }
}

/**
 * Один прогон pull: страницы до `hasMore:false`, страница и курсор — одной
 * транзакцией (AC1–AC8).
 *
 * Возвращает исход, а не «успех»: вызывающему (S7) важно различать «дочитано»,
 * «нужен initial sync», «поколение устарело», «барьер», «неизвестный вид» и
 * «ответ мёртвой сессии». Отказы сети/`429`/`503` после политики клиента и прочие
 * `4xx` выбрасываются как `ApiError` и ничего не применяют.
 */
export async function pullPages(ports: PullPorts): Promise<PullRunResult> {
  const userId = ports.getUserId();

  if (userId === null || userId.length === 0) {
    throw new PullError(
      'SYNC_STATE_USER_MISSING',
      'Sync pull requires a user of the current session',
    );
  }

  const epoch = ports.getEpoch?.() ?? null;
  const identityChanged = makeIdentityGate(ports, userId, epoch);
  const limit = ports.limit ?? SYNC_PULL_PAGE_LIMIT;
  const maxPages = ports.maxPages ?? PULL_MAX_PAGES;
  const maxRestarts = ports.maxSnapshotRestarts ?? PULL_MAX_SNAPSHOT_RESTARTS;

  const stopped = new Set(ports.stoppedWorkspaces ?? []);
  const countsByKind: Record<string, number> = {};

  let state: SyncState = await readSyncState(ports.driver, userId);
  let cursor: string | null = state.cursor;

  // Первый запрос без курсора — единственный, где `snapshot: false` означает
  // нарушение контракта: полный снапшот не может начинаться с продолжения (AC2).
  let expectSnapshot = cursor === null;

  // Watermark текущего снапшота. Пока `snapshot: true`, он обязан совпадать:
  // иначе часть нового снапшота считалась бы продолжением старого (AC2).
  let snapshotWatermark: string | null = state.watermark;

  let pages = 0;
  let changes = 0;
  let applied = 0;
  let ignored = 0;
  let classified = 0;
  let skipped = 0;
  let fenced = 0;
  let duplicates = 0;
  let restarts = 0;
  let snapshotSeen = false;
  let lastPage: SyncPullPage | null = null;
  const purges: AccessRevokedOutcome[] = [];
  const unfenced: string[] = [];

  for (;;) {
    if (pages >= maxPages) {
      throw new PullError(
        'PULL_PAGE_LIMIT',
        `Sync pull did not reach hasMore:false within ${maxPages} pages`,
      );
    }

    let page: SyncPullPage;

    try {
      page = await ports.client.pullSyncChanges({
        cursor,
        limit,
        signal: ports.signal,
      });
    } catch (error) {
      if (!(error instanceof ApiError)) {
        throw error;
      }

      // Ответ мёртвой сессии не разбирается и не применяется (AD-36).
      if (identityChanged()) {
        return { outcome: 'discarded', pages, stoppedWorkspaces: [...stopped], countsByKind };
      }

      // Форма страницы проверена клиентом до движка; здесь она становится тем
      // кодом, который объявлен контрактом эпика (AC1): `INVALID_SYNC_PAGE`, а не
      // общий `INVALID_REQUEST`. Ни одно изменение не применено, курсор не двинулся.
      if (error.kind === 'invalid-response') {
        throw new PullError(
          'INVALID_SYNC_PAGE',
          `Sync pull page ${pages + 1} violates the contract: ${error.detail ?? 'unknown'}`,
        );
      }

      // `400` по отправленному курсору — испорченный/просроченный курсор:
      // сбрасываем курсор и watermark одной транзакцией и сообщаем, что дальше
      // нужен initial sync (AC8). Без курсора сбрасывать нечего, и такой `400`
      // остаётся отказом запроса, а не приглашением к бесконечному циклу.
      if (
        cursor !== null &&
        (error.code === 'INITIAL_SYNC_REQUIRED' || (error.kind === 'problem' && error.status === 400))
      ) {
        await ports.driver.withExclusiveTransaction(async (tx) => {
          await resetCursorInTransaction(tx, userId);
        });

        return {
          outcome: 'initial-sync-required',
          pages,
          cursor,
          stoppedWorkspaces: [...stopped],
          countsByKind,
        };
      }

      throw error;
    }

    pages += 1;
    lastPage = page;
    changes += page.changes.length;

    // Поколение сверяется до разбора и записи: страница мёртвой сессии не
    // применяется (AD-36).
    if (identityChanged()) {
      return { outcome: 'discarded', pages, stoppedWorkspaces: [...stopped], countsByKind };
    }

    if (expectSnapshot && !page.snapshot) {
      throw new PullError(
        'INVALID_SYNC_PAGE',
        `Initial sync page ${pages} does not start a snapshot`,
      );
    }

    if (page.snapshot) {
      snapshotSeen = true;

      if (snapshotWatermark !== null && page.watermark !== snapshotWatermark) {
        // Смена watermark: курсор и watermark отбрасываются одной транзакцией,
        // никакая часть нового снапшота не считается продолжением старого, и
        // initial sync начинается заново — с запроса без курсора (AC2).
        await ports.driver.withExclusiveTransaction(async (tx) => {
          await resetCursorInTransaction(tx, userId);
        });

        restarts += 1;

        if (restarts > maxRestarts) {
          return {
            outcome: 'watermark-changed',
            pages,
            stoppedWorkspaces: [...stopped],
            countsByKind,
          };
        }

        state = { cursor: null, watermark: null, authorizationGeneration: state.authorizationGeneration };
        cursor = null;
        snapshotWatermark = null;
        expectSnapshot = true;
        continue;
      }

      snapshotWatermark ??= page.watermark;
    }

    // Поколение только растёт: страница с меньшим не применяется, курсор и
    // generation не меняются, сессия перезапускается без курсора (AC7).
    if (page.authorizationGeneration < state.authorizationGeneration) {
      return {
        outcome: 'stale-generation',
        pages,
        localGeneration: state.authorizationGeneration,
        pageGeneration: page.authorizationGeneration,
        stoppedWorkspaces: [...stopped],
        countsByKind,
      };
    }

    const plan = classifyPage(page.changes);

    // Барьер больше не останавливает страницу: `applyPageInTransaction`
    // исполняет его целиком (E6-S5), а неизвестный вид по-прежнему отказывает.
    try {
      const result = await applyPageInTransaction(ports.driver, {
        userId,
        plan,
        nextCursor: page.nextCursor,
        watermark: page.watermark,
        authorizationGeneration: page.authorizationGeneration,
        stoppedWorkspaces: stopped,
        now: ports.now,
      });

      applied += result.applied;
      ignored += result.ignored;
      classified += result.classified;
      skipped += result.skipped;
      fenced += result.fenced;
      duplicates += plan.duplicates;
      addCounts(countsByKind, plan.countsByKind);

      for (const workspaceId of result.stoppedWorkspaces) {
        stopped.add(workspaceId);
      }

      for (const purge of result.purges) {
        purges.push(purge);
      }

      for (const workspaceId of result.unfenced) {
        unfenced.push(workspaceId);
      }

      const pagePurges = result.purges;

      ports.onPage?.({
        page: pages,
        changes: page.changes.length,
        applied: result.applied,
        ignored: result.ignored,
        classified: result.classified,
        skipped: result.skipped,
        fenced: result.fenced,
        duplicates: plan.duplicates,
        purgedWorkspaces: pagePurges.length,
        purgedNotes: pagePurges.reduce((total, purge) => total + purge.counts.notes, 0),
        purgedSchedules: pagePurges.reduce(
          (total, purge) => total + purge.counts.schedules,
          0,
        ),
        purgedOccurrences: pagePurges.reduce(
          (total, purge) => total + purge.counts.occurrences,
          0,
        ),
        purgedContentRows: pagePurges.reduce(
          (total, purge) => total + purge.counts.contentRows,
          0,
        ),
        purgedCommands: pagePurges.reduce((total, purge) => total + purge.counts.commands, 0),
        closedSockets: pagePurges.reduce((total, purge) => total + purge.counts.socketsClosed, 0),
        countsByKind: plan.countsByKind,
        hasMore: page.hasMore,
        snapshot: page.snapshot,
        authorizationGeneration: page.authorizationGeneration,
      });
    } catch (error) {
      if (!(error instanceof ChangesError)) {
        throw error;
      }

      const entry = plan.unsupported;

      if (entry === null) {
        throw error;
      }

      return {
        outcome: 'unsupported',
        pages,
        changeId: entry.changeId,
        changeKind: entry.changeKind,
        stoppedWorkspaces: [...stopped],
        countsByKind,
      };
    }

    state = {
      cursor: page.nextCursor,
      watermark: page.watermark,
      authorizationGeneration: page.authorizationGeneration,
    };
    cursor = page.nextCursor;
    expectSnapshot = false;

    // `hasMore: false` — единственное условие завершения (AC3): курсор остаётся,
    // последний `nextCursor` сохранён, а не обнулён.
    if (!page.hasMore) {
      const finished = lastPage ?? page;

      return {
        outcome: 'complete',
        pages,
        changes,
        applied,
        ignored,
        classified,
        skipped,
        fenced,
        duplicates,
        cursor: finished.nextCursor,
        watermark: finished.watermark,
        authorizationGeneration: finished.authorizationGeneration,
        snapshot: snapshotSeen,
        snapshotCompleted: snapshotSeen && finished.snapshot && !finished.hasMore,
        stoppedWorkspaces: [...stopped],
        countsByKind,
        purges,
        unfenced,
      };
    }
  }
}

/** Движок с single-flight: второй вызов получает тот же промис (AD-30). */
export interface PullRunner {
  /** Один прогон; пока он в полёте, возвращается его же промис. */
  pull(): Promise<PullRunResult>;
}

/**
 * Создаёт владельца единственного pull (AD-30).
 *
 * «Одновременно не более одного pull» — свойство состояния, а не отдельного
 * вызова: без него foreground и возврат сети запросили бы две ленты параллельно и
 * получили бы два курсора. Single-flight живёт в замыкании движка, потому что у
 * каждой сессии свой движок.
 *
 * Набор «остановленных» workspace (AC6) тоже живёт здесь: `WORKSPACE_LIFECYCLE` с
 * `DELETING`/`TOMBSTONED` останавливает изменения workspace до конца процесса.
 * Долговечного статуса нет — таблицы `workspaces` в схеме клиента не существует,
 * и это ограничение названо, а не замаскировано.
 */
export function createPullRunner(ports: PullPorts): PullRunner {
  const stopped = new Set<string>(ports.stoppedWorkspaces ?? []);
  let inFlight: Promise<PullRunResult> | null = null;

  return {
    pull(): Promise<PullRunResult> {
      if (inFlight !== null) {
        return inFlight;
      }

      const current = pullPages({ ...ports, stoppedWorkspaces: stopped })
        .then((result) => {
          for (const workspaceId of result.stoppedWorkspaces) {
            stopped.add(workspaceId);
          }

          return result;
        })
        .finally(() => {
          if (inFlight === current) {
            inFlight = null;
          }
        });

      inFlight = current;

      return current;
    },
  };
}

/**
 * Композиция портов сессии синхронизации (E6-S7; AD-30, AD-41, AD-50).
 *
 * Это единственное место, где сходятся движки: HTTP-клиент, база, поколение и
 * личность сессии, тикеты realtime, DV открытой заметки и компакция контентного
 * слоя. Сам движок (`shared/lib/sync/session.ts`) получает их портами и не
 * импортирует ни `shared/lib/session`, ни `realtime`, ни `content`: композиция
 * живёт на слое `entities` (AD-50), а страница видит только публичный API
 * `entities/note` (AD-41).
 *
 * Почему модуль отдельный от `useNotesSync.ts`. Здесь нет ни React, ни
 * `react-native`: композицию и store можно проверить без рендерера (в стеке его
 * нет), а `react-native` не попадает в тестовый граф. Хук добавляет ровно
 * монтирование и подписку.
 *
 * Почему DV идёт через mailbox, а не через немедленную компакцию. Сокет отдаёт
 * `DURABLE_STATE_VECTOR` асинхронно, а по AD-30 порядок один: тикеты → Yjs-обмен
 * → компакция, и компакция выполняется только по DV **этого** прогона
 * (`noteSession` запоминает последний DV портом, шаг `compaction` его забирает).
 * Второй путь компакции — то, чего стори запрещает; цена названа в спеке: DV,
 * пришедший вне прогона, компактится на следующем триггере.
 *
 * Почему контроллер один на процесс. Подписка на `AppState` и на локальные
 * коммиты обязана существовать один раз: два контроллера означали бы два
 * оркестратора и ровно тот дефект, от которого защищает AD-30. Поэтому
 * `useNotesSync` монтирует синглтон, а экран читает его снимок через
 * `useNoteSyncStatus` и просит прогон жестом (`syncNow`).
 */

import {
  createApiClient,
  createFetchTransport,
  type ApiClient,
  type HttpTransport,
  type ProblemCodeValue,
} from '@/shared/api';
import { compactWithDurableStateVector, getContentBudgetState } from '@/shared/lib/content';
import {
  createApiTicketProvider,
  getRealtimeStatus,
  type AppStateLike,
  type RealtimeConnectionStatus,
  type TicketProvider,
} from '@/shared/lib/realtime';
import {
  applyRejectedNoteCommands,
  createPullRunner,
  createPushRunner,
  createSyncSession,
  createSyncTriggers,
  failureCodeOf,
  getActiveEditContext,
  type PushRunResult,
  type SyncDurableStateVector,
  type SyncExchangeStep,
  type SyncSession,
  type SyncSessionState,
  type SyncTicketStep,
  type SyncTriggerOutcome,
  type SyncTriggerReason,
  type SyncTriggerSnapshot,
  type SyncTriggers,
} from '@/shared/lib/sync';
import { openAppDatabase, type Db, type SqlDriver } from '@/shared/lib/storage';

import { withFenceGuard } from './ticketFence';
import { withTicketDiagnostics } from './ticketDiagnostics';

/**
 * Доступ к сессии, нужный сессии синхронизации.
 *
 * Структурный тип, а не импорт `entities/session`: срез остаётся независимым, а
 * `sessionAuth` подходит по форме (AD-50).
 */
export interface NotesSyncAuth {
  /** Access-токен для `Authorization`; наружу не сохраняется. */
  getAccessToken(): string | null;
  /** Single-flight refresh по `401` (AD-36). */
  refreshAccess(): Promise<void>;
  /** Поколение сессии: его смена отменяет применение результата (AC4). */
  getEpoch(): number;
}

/** Параметры композиции. */
export interface NotesSyncOptions {
  /** `userId` текущей сессии; `null` — прогон невозможен (AC4). */
  readonly userId: string | null;
  /** Состояние сессии: сетевой прогон только в `AUTHENTICATED` (AC3). */
  readonly sessionState: SyncSessionState;
  /** Доступ к сессии; в приложении — `sessionAuth` из `entities/session`. */
  readonly auth: NotesSyncAuth;
  /** Транспорт для тестов и подмены; по умолчанию — `fetch` (AD-45). */
  readonly transport?: HttpTransport;
  /** База API; по умолчанию — закреплённая на сборке (AD-45). */
  readonly apiOrigin?: string;
  /** Готовый клиент; по умолчанию создаётся из сессии. */
  readonly client?: ApiClient;
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Db>;
  /** Адаптер `AppState`; по умолчанию — настоящий. */
  readonly appState?: AppStateLike;
  /** Подмена компакции в тестах; по умолчанию — существующая функция (AD-34). */
  readonly compact?: (input: SyncDurableStateVector) => Promise<unknown>;
  /** Подмена провайдера тикетов в тестах (дверь остаётся одна). */
  readonly ticketProvider?: TicketProvider;
}

/** Снимок, который читает экран (без текста и payload: AD-39). */
export interface NotesSyncSnapshot {
  readonly running: boolean;
  readonly reason: SyncTriggerReason | null;
  readonly runs: number;
  readonly lastOutcome: SyncTriggerOutcome | null;
  readonly lastSkip: SyncTriggerSnapshot['lastSkip'];
  readonly lastFailureCode: string | null;
  readonly lastFinishedAt: number | null;
  readonly problemCodes: ReadonlyMap<string, ProblemCodeValue>;
}

/** Публичный контроллер композиции. */
export interface NotesSyncController {
  /** Движок сессии (для тестов и диагностики). */
  readonly session: SyncSession;
  /** Триггеры: жест, `AppState`, локальные коммиты. */
  readonly triggers: SyncTriggers;
  /** Запрос прогона по причине; никогда не отклоняется. */
  requestSync(reason?: SyncTriggerReason): Promise<SyncTriggerSnapshot>;
  /** Явный жест пользователя. */
  syncNow(): Promise<SyncTriggerSnapshot>;
  /** Подписка на `AppState` и локальные коммиты. */
  start(): void;
  /** Снимает подписки, не трогая движок. */
  stop(): void;
  getSnapshot(): NotesSyncSnapshot;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

/** DV пары, запомненный контентным слоем до шага компакции. */
export interface RecordedDurableStateVector {
  readonly noteId: string;
  readonly generation: number;
  readonly durableStateVector: Uint8Array;
}

/**
 * Почтовый ящик DV: последний DV открытой заметки.
 *
 * Ключ — `noteId` (а не пара с `userId`): содержимое открытой заметки не
 * переживает wipe (AD-37), поэтому чужой заметки здесь оказаться не может, а
 * дубликат по `noteId` — это ровно «сервер прислал DV на каждый апдейт», где
 * интересно только самое свежее доказательство.
 */
const durableStateVectors = new Map<string, RecordedDurableStateVector>();

/** Запоминает DV для шага `compaction` ближайшего прогона (AC6). */
export function recordDurableStateVector(input: RecordedDurableStateVector): void {
  durableStateVectors.set(input.noteId, input);
}

/** Забирает DV по заметкам и очищает ящик: одна компакция на DV (AC6). */
function drainDurableStateVectors(
  noteIds: readonly string[],
): readonly SyncDurableStateVector[] {
  const records: SyncDurableStateVector[] = [];

  for (const noteId of noteIds) {
    const record = durableStateVectors.get(noteId);

    if (record === undefined) continue;

    durableStateVectors.delete(noteId);
    records.push({
      noteId: record.noteId,
      generation: record.generation,
      durableStateVector: record.durableStateVector,
    });
  }

  return records;
}

/** Снимок до первой синхронизации: экран показывает «не синхронизировано». */
const INITIAL_NOTES_SYNC_SNAPSHOT: NotesSyncSnapshot = {
  running: false,
  reason: null,
  runs: 0,
  lastOutcome: null,
  lastSkip: null,
  lastFailureCode: null,
  lastFinishedAt: null,
  problemCodes: new Map(),
};

let storeSnapshot: NotesSyncSnapshot = INITIAL_NOTES_SYNC_SNAPSHOT;
const storeListeners = new Set<() => void>();
let activeController: NotesSyncController | null = null;

function publishStore(snapshot: NotesSyncSnapshot): void {
  storeSnapshot = snapshot;

  for (const listener of Array.from(storeListeners)) listener();
}

/**
 * Драйвер, который открывает базу лениво.
 *
 * Соединение нужно только на прогоне, а прогон может не случиться вовсе
 * (`LOGGED_OUT`): открывать базу при монтировании scope значило бы платить
 * миграциями до первого экрана. Каждый вызов дожидается одного и того же
 * промиса — второго соединения не появляется.
 */
function createLazyDriver(openDatabase: () => Promise<Db>): SqlDriver {
  return {
    async exec(sql) {
      const db = await openDatabase();

      await db.driver.exec(sql);
    },
    async run(sql, params) {
      const db = await openDatabase();

      await db.driver.run(sql, params);
    },
    async getAll<T>(sql: string, params?: readonly (string | number | null | Uint8Array)[]): Promise<T[]> {
      const db = await openDatabase();

      return db.driver.getAll<T>(sql, params);
    },
    async withExclusiveTransaction(task) {
      const db = await openDatabase();

      return db.driver.withExclusiveTransaction(task);
    },
  };
}

/** Тикет не нужен: пара уже подключена или сама переподключается (AD-33). */
export type TicketNeed = 'active' | 'blocked' | 'request';

/**
 * Что делать с тикетом открытой заметки (решение 3).
 *
 * `connected`/`reconnecting` — движок сам возьмёт тикет на следующий upgrade,
 * второй здесь только потратил бы одноразовый тикет впустую. `read-only` —
 * заметка не редактируется, сокет не открывается. `offline` — единственный
 * случай, когда тикет действительно запрашивается: отказ обязан быть
 * типизированным, а не выглядеть как «нет DV без причины» (AC5).
 */
export function resolveTicketNeed(status: RealtimeConnectionStatus): TicketNeed {
  if (status === 'connected' || status === 'reconnecting') return 'active';
  if (status === 'read-only') return 'blocked';

  return 'request';
}

/** Собирает порты сессии из окружения: единственное место склейки. */
export function createNotesSyncController(options: NotesSyncOptions): NotesSyncController {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  // `AppState` приходит аргументом: хук передаёт настоящий адаптер устройства,
  // поэтому в тестовый граф `react-native` не попадает.
  const appState = options.appState;
  const driver = createLazyDriver(openDatabase);
  const transport = options.transport ?? createFetchTransport();
  const client =
    options.client ??
    createApiClient({
      transport,
      apiOrigin: options.apiOrigin,
      getAccessToken: () => options.auth.getAccessToken(),
      onUnauthorized: () => options.auth.refreshAccess(),
    });

  const ticketProvider =
    options.ticketProvider ??
    withFenceGuard(withTicketDiagnostics(createApiTicketProvider(client)));

  const compact =
    options.compact ??
    ((input: SyncDurableStateVector) =>
      compactWithDurableStateVector({
        noteId: input.noteId,
        generation: input.generation,
        durableStateVector: input.durableStateVector,
      }));

  const pushRunner = createPushRunner({
    driver,
    client,
    getEpoch: () => options.auth.getEpoch(),
    getEditContext: getActiveEditContext,
  });
  const pullRunner = createPullRunner({
    driver,
    client,
    getUserId: () => options.userId,
    getEpoch: () => options.auth.getEpoch(),
  });

  /**
   * Push с исполнением `410` (E6-S8, AC4).
   *
   * `GONE` — серверный сигнал «заметки больше нет»: результат `REJECTED` с этим
   * кодом приводит к локальной очистке с маркером `PURGED` сразу после ответа, до
   * pull. Отказ самой очистки не роняет прогон: команда уже получила
   * терминальный результат, а очистка повторится при следующем открытии строки.
   */
  const push = {
    async push(): Promise<PushRunResult> {
      const result = await pushRunner.push();

      if (result.outcome === 'sent') {
        try {
          await applyRejectedNoteCommands(driver, result.results);
        } catch {
          // Намеренно тихо: контент не логируется (AD-39), а прогон уже
          // состоялся — следующая попытка увидит ту же строку.
        }
      }

      return result;
    },
  };

  /**
   * Готова ли заметка к тикету (E6-S8, AC2).
   *
   * Только `READY`: у черновика строки нет вовсе, у `TOMBSTONED`/`PURGING`
   * контент не редактируется и сокет не нужен (AD-46, AD-28).
   */
  async function isReadyNote(target: SqlDriver, noteId: string): Promise<boolean> {
    const rows = await target.getAll<{ lifecycle: string }>(
      'SELECT lifecycle FROM notes WHERE id = ?',
      [noteId],
    );

    return rows[0]?.lifecycle === 'READY';
  }

  /** Шаг `tickets`: тикет только для готовой заметки без живого соединения. */
  async function requestTickets(noteIds: readonly string[]): Promise<SyncTicketStep> {
    const userId = options.userId;

    if (userId === null) {
      return {
        requested: 0,
        failed: noteIds.map((noteId) => ({ noteId, code: 'NO_PRINCIPAL' })),
      };
    }

    let requested = 0;
    const failed: { noteId: string; code: string }[] = [];

    for (const noteId of noteIds) {
      // Черновик до `READY` тикета не получает (E6-S8, AC2; AD-28): серверной
      // заметки ещё нет, и запрос тикета был бы гарантированным отказом,
      // выглядящим как поломка. Это не ошибка шага — черновик просто ждёт.
      if (!(await isReadyNote(driver, noteId))) {
        continue;
      }

      const need = resolveTicketNeed(getRealtimeStatus({ userId, noteId }).status);

      if (need === 'active') {
        requested += 1;
        continue;
      }

      if (need === 'blocked') {
        failed.push({ noteId, code: 'READ_ONLY' });
        continue;
      }

      try {
        await ticketProvider.request(noteId);
        requested += 1;
      } catch (error) {
        failed.push({ noteId, code: failureCodeOf(error) });
      }
    }

    return { requested, failed };
  }

  /** Шаг `yjs-exchange`: DV, полученные сокетом открытой заметки. */
  async function exchange(noteIds: readonly string[]): Promise<SyncExchangeStep> {
    return { notes: drainDurableStateVectors(noteIds) };
  }

  const session = createSyncSession({
    driver,
    push,
    pull: pullRunner,
    getSessionState: () => options.sessionState,
    getUserId: () => options.userId,
    getEpoch: () => options.auth.getEpoch(),
    readOpenNoteIds: () => {
      const openNoteId = getContentBudgetState().openNoteId;

      return openNoteId === null ? [] : [openNoteId];
    },
    requestTickets,
    exchange,
    compact,
  });

  const triggers = createSyncTriggers({
    runSync: (reason) => session.runSync(reason),
    appState,
  });

  const controller: NotesSyncController = {
    session,
    triggers,

    requestSync(reason: SyncTriggerReason = 'gesture'): Promise<SyncTriggerSnapshot> {
      return triggers.requestSync(reason);
    },

    syncNow(): Promise<SyncTriggerSnapshot> {
      return triggers.syncNow();
    },

    start(): void {
      triggers.start();
    },

    stop(): void {
      triggers.stop();
    },

    getSnapshot(): NotesSyncSnapshot {
      const snapshot = triggers.getSnapshot();
      const lastResult = snapshot.lastResult;

      return {
        running: snapshot.running,
        reason: snapshot.reason,
        runs: snapshot.runs,
        lastOutcome: snapshot.lastOutcome,
        lastSkip: snapshot.lastSkip,
        lastFailureCode: snapshot.lastFailureCode,
        lastFinishedAt: snapshot.lastFinishedAt,
        problemCodes: lastResult?.rejectedCodes ?? new Map(),
      };
    },

    subscribe(listener: () => void): () => void {
      const unsubscribeTrigger = triggers.subscribe(listener);

      return unsubscribeTrigger;
    },

    dispose(): void {
      triggers.dispose();
      session.dispose();
    },
  };

  return controller;
}

/** Подписка store: её использует хук `useNoteSyncStatus` (AC3). */
export function subscribeNotesSync(listener: () => void): () => void {
  storeListeners.add(listener);

  return () => {
    storeListeners.delete(listener);
  };
}

/** Явный жест: просит прогон у смонтированного оркестратора (AC3). */
export function syncNow(): Promise<void> {
  if (activeController === null) return Promise.resolve();

  return activeController.syncNow().then(() => undefined);
}

/** Снимок store для тестов и диагностики. */
export function readNotesSyncSnapshot(): NotesSyncSnapshot {
  return storeSnapshot;
}

/**
 * Полный сброс композиции: только тесты.
 *
 * Чистит ящик DV, store и указатель на активный контроллер — иначе один тест
 * видел бы прогоны другого.
 */
export function resetNotesSyncForTests(): void {
  durableStateVectors.clear();
  storeSnapshot = INITIAL_NOTES_SYNC_SNAPSHOT;
  storeListeners.clear();
  activeController = null;
}


/** Что монтирование возвращает приложению: жест и триггеры. */
export interface NotesSyncHandle {
  /** Запрос прогона (в том числе по `AUTHENTICATED`). */
  requestSync(reason?: SyncTriggerReason): Promise<SyncTriggerSnapshot>;
  /** Явный жест. */
  syncNow(): Promise<SyncTriggerSnapshot>;
  /** Снимок для эффектов scope. */
  getSnapshot(): NotesSyncSnapshot;
}

/** Публикует снимок активного контроллера в store: зовёт монтирование и подписка. */
export function publishNotesSyncSnapshot(): void {
  publishStore(activeController?.getSnapshot() ?? INITIAL_NOTES_SYNC_SNAPSHOT);
}

/** Указатель на смонтированный контроллер: только для `useNotesSync` (AC3). */
export function setActiveNotesSyncController(controller: NotesSyncController | null): void {
  activeController = controller;
  publishNotesSyncSnapshot();
}

/** Активный контроллер: нужен тестам и диагностике. */
export function getActiveNotesSyncController(): NotesSyncController | null {
  return activeController;
}


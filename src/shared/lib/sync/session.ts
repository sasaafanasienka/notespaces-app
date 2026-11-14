/**
 * Оркестратор сессии синхронизации (E6-S7; AD-25, AD-30, AD-33, AD-34, AD-37).
 *
 * Что здесь есть. Один конвейер `createSyncSession(ports)` с одним порядком,
 * который нельзя переставить:
 *
 *   [полный initial snapshot, только если курсора нет] → push (ровно один батч)
 *   → pull до `hasMore:false` → tickets → yjs-exchange → compaction
 *
 * Плюс то, что делает порядок исполняемым: `IN_FLIGHT → PENDING` на старте
 * (AD-30), single-flight на все вызовы, флаг «нужен ещё один прогон» (пять
 * триггеров дают один дополнительный прогон, а не пять), один рестарт после
 * `INITIAL_SYNC_REQUIRED`, гейт поколения и личности после каждого шага и
 * счётчики, по которым порядок и единственность доказываются тестом.
 *
 * Чего здесь нет и почему:
 * - **сети, тикетов и компакции как правил.** Всё приходит портами: push и pull —
 *   готовые раннеры S3/S4 (их single-flight остаётся у них), тикеты, обмен DV и
 *   компакция — порты композиции. Поэтому движок не импортирует
 *   `shared/lib/session`, `realtime` и `content` (AD-50) и не знает, как именно
 *   выдан тикет и какой функцией сжат хвост.
 * - **второго push и второго pull.** Push вызывается ровно один раз за прогон:
 *   остаток очереди уходит следующим триггером, а не вторым батчем в той же
 *   сессии (AC2). Pull вызывается один раз на шаг: страницы внутри прогона
 *   перебирает движок S4.
 * - **своих таймеров и подписки на сеть.** У сессии нет ни одного отложенного
 *   вызова: всё, что можно ждать, приходит промисом порта. «Восстановление сети» —
 *   это снова `AUTHENTICATED` и пройденный HTTP-запрос, а не подписка на сеть
 *   (AD-36).
 * - **разбора курсора.** Курсор читается и пишется только `sync_state` (S4);
 *   сессия спрашивает `readSyncState` и решает ровно одно: делать ли initial
 *   snapshot.
 * - **критерия компакции.** «Отправлено» не основание: шаг `compaction` получает
 *   только те DV, что пришли в этом прогоне, и зовёт существующую функцию
 *   контентного слоя (AD-34, поправка Q1).
 */

import { ApiError, type ProblemCodeValue } from '../../api';
import type { SqlDriver } from '../storage';
import { recoverInFlight } from './outbox';
import type { PullRunner } from './pull';
import type { PushRunResult, PushRunner } from './push';
import { readSyncState, resetCursorInTransaction } from './state';

/**
 * Сколько раз за прогон допускается рестарт конвейера (AC1).
 *
 * Один: первый `INITIAL_SYNC_REQUIRED` — это «курсор протух, начни с полного
 * снапшота». Второй такой же ответ означает, что полный снапшот тоже не
 * принимается, и крутиться дальше значило бы повторять один и тот же отказ.
 */
export const SYNC_MAX_RESTARTS = 1;

/** Состояния сессии, которые нужны движку (структурный дубль AD-36). */
export const SYNC_SESSION_STATES = [
  'AUTHENTICATED',
  'DEGRADED',
  'REJECTED',
  'LOGGED_OUT',
] as const;

/** Состояние сессии в объёме движка. */
export type SyncSessionState = (typeof SYNC_SESSION_STATES)[number];

/**
 * Шаги конвейера в единственном допустимом порядке (AD-30).
 *
 * Массив — не украшение: он же порядок трассы в результате и в тесте. Первый
 * шаг (`pull-initial-snapshot`) выполняется только при отсутствии курсора.
 */
export const SYNC_SESSION_PHASES = [
  'pull-initial-snapshot',
  'push',
  'pull',
  'tickets',
  'yjs-exchange',
  'compaction',
] as const;

/** Шаг конвейера. */
export type SyncPhase = (typeof SYNC_SESSION_PHASES)[number];

/**
 * Причины запроса сессии (AC3).
 *
 * `coalesced` — не триггер, а служебная причина дополнительного прогона: пять
 * сработавших триггеров не превращаются в пять причин.
 */
export const SYNC_TRIGGER_REASONS = [
  'gesture',
  'foreground',
  'authenticated',
  'local-commit',
  'coalesced',
] as const;

/** Причина запроса сессии. */
export type SyncTriggerReason = (typeof SYNC_TRIGGER_REASONS)[number];

/**
 * Почему прогон пропущен (AC3, AC4).
 *
 * `no-principal` — пользователя нет вовсе (`userId === null`). `not-authenticated` —
 * пользователь известен, но сессия не `AUTHENTICATED` (`DEGRADED`/`REJECTED`):
 * локальная запись разрешена, сетевой прогон — нет.
 */
export const SYNC_SKIP_REASONS = ['no-principal', 'not-authenticated'] as const;

/** Причина пропуска прогона. */
export type SyncSkipReason = (typeof SYNC_SKIP_REASONS)[number];

/** Коды типизированных отказов прогона (AD-38). */
export const SYNC_SESSION_ERROR_CODES = [
  'INITIAL_SYNC_REQUIRED',
  'SYNC_INCOMPLETE_PULL',
] as const;

/** Код типизированного отказа прогона. */
export type SyncSessionErrorCode = (typeof SYNC_SESSION_ERROR_CODES)[number];

/**
 * Отказ прогона, который не является отказом сети или сервера.
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан различать «сервер
 * требует полный снапшот второй раз» (`INITIAL_SYNC_REQUIRED`) и «pull вернул не
 * `complete`» (`SYNC_INCOMPLETE_PULL`), не разбирая сообщение. В сообщении —
 * только исход и число страниц: ни курсора, ни `watermark`, ни payload (AD-39).
 */
export class SyncSessionError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: SyncSessionErrorCode;

  constructor(code: SyncSessionErrorCode, message: string) {
    super(message);
    this.name = 'SyncSessionError';
    this.code = code;
  }
}

/**
 * DV пары, полученный в этом прогоне (AC6).
 *
 * Поколение едет вместе с байтами: в кадре его нет (AD-34), а компакция
 * принимает DV только для текущей generation заметки.
 */
export interface SyncDurableStateVector {
  /** Заметка, к которой относится DV. */
  readonly noteId: string;
  /** Поколение заметки из тикета. */
  readonly generation: number;
  /** Байты `Y.encodeStateVector(serverDoc)` как есть. */
  readonly durableStateVector: Uint8Array;
}

/** Отказ тикета по одной заметке: код без сообщения и значения тикета (AD-39). */
export interface SyncTicketFailure {
  /** Заметка, для которой тикет не выдан. */
  readonly noteId: string;
  /** Типизированный код отказа: `problem.code`/клиентский код, не текст. */
  readonly code: string;
}

/** Итог шага `tickets`: сколько заметок обеспечено и где отказ. */
export interface SyncTicketStep {
  /** Сколько пар получили тикет или уже живое соединение. */
  readonly requested: number;
  /** Отказы по заметкам; прогон из-за них не падает (AC5). */
  readonly failed: readonly SyncTicketFailure[];
}

/** Итог шага `yjs-exchange`: только DV, полученные в этом прогоне. */
export interface SyncExchangeStep {
  /** DV по заметкам; пусто — компакции в этом прогоне не будет. */
  readonly notes: readonly SyncDurableStateVector[];
}

/**
 * Порты движка.
 *
 * Ни один из них не импортируется: композиция (`entities/note`) знает, откуда
 * взять клиент, базу, тикет и компакцию, а движок только выстраивает их в
 * порядке AD-30.
 */
export interface SyncSessionPorts {
  /** Локальная база: `sync_state` и нормализация `IN_FLIGHT` (AD-37). */
  readonly driver: SqlDriver;
  /** Владелец единственного push (S3); сессия зовёт его ровно один раз. */
  readonly push: Pick<PushRunner, 'push'>;
  /** Владелец единственного pull (S4); сессия зовёт его один раз на шаг. */
  readonly pull: Pick<PullRunner, 'pull'>;
  /** Состояние сессии в момент вызова (AD-36). */
  readonly getSessionState: () => SyncSessionState;
  /** `userId` текущей сессии; `null` — прогон невозможен (AC4). */
  readonly getUserId: () => string | null;
  /** Поколение сессии; смена посреди прогона отменяет применение (AC4). */
  readonly getEpoch: () => number;
  /** Открытые заметки: только для них запрашиваются тикеты (AC5). */
  readonly readOpenNoteIds: () => readonly string[];
  /** Шаг `tickets`. */
  readonly requestTickets: (noteIds: readonly string[]) => Promise<SyncTicketStep>;
  /** Шаг `yjs-exchange`: DV, полученные в текущем прогоне. */
  readonly exchange: (noteIds: readonly string[]) => Promise<SyncExchangeStep>;
  /** Компакция существующей функцией контентного слоя (AD-34). */
  readonly compact: (input: SyncDurableStateVector) => Promise<unknown>;
  /** Часы прогона; в тестах — фиксированные. */
  readonly now?: () => number;
}

/** Счётчики прогона: то, что видит тест и замер (AC2, AC7). */
export interface SyncRunCounters {
  /** Страниц initial snapshot; `0` — снапшота в прогоне не было. */
  readonly snapshotPages: number;
  /** Сколько раз вызывался push с непустым батчем (за прогон — не больше одного). */
  readonly pushBatches: number;
  /** Сколько команд ушло в батче. */
  readonly pushedCommands: number;
  /** Сколько раз вызывался pull (initial snapshot + pull после push). */
  readonly pullCalls: number;
  /** Страниц pull за прогон. */
  readonly pullPages: number;
  /** Результатов `duplicate: true`. */
  readonly duplicateResults: number;
  /** Результатов `CONFLICT`. */
  readonly conflictResults: number;
  /** Результатов `REJECTED`. */
  readonly rejectedResults: number;
  /** Заметок, обеспеченных тикетом/живым соединением. */
  readonly tickets: number;
  /** Заметок, для которых тикет не выдан. */
  readonly ticketFailures: number;
  /** Заметок, по которым пришёл DV в этом прогоне. */
  readonly exchangeNotes: number;
  /** Вызовов компакции. */
  readonly compactions: number;
  /** Отказов компакции (хвост остаётся, следующий прогон повторит). */
  readonly compactionFailures: number;
}

/**
 * Итог одного прогона (сессии), а не одного шага.
 *
 * `outcome`: `completed` — конвейер прошёл целиком; `skipped` — не было
 * принципала/сессия не `AUTHENTICATED`; `discarded` — поколение сменилось и
 * результат не применялся.
 */
export interface SyncRunResult extends SyncRunCounters {
  /** Исход прогона. */
  readonly outcome: 'completed' | 'skipped' | 'discarded';
  /** Причина пропуска; `null` — прогон выполнялся. */
  readonly skipped: SyncSkipReason | null;
  /** Причина запроса. */
  readonly reason: SyncTriggerReason;
  /** Сколько прогонов выполнил этот вызов (1 или 2 с дополнительным). */
  readonly runs: number;
  /** Сколько раз конвейер перезапускался по `INITIAL_SYNC_REQUIRED`. */
  readonly restarts: number;
  /** Трасса шагов в порядке выполнения (повтор при рестарте виден). */
  readonly phases: readonly SyncPhase[];
  /** Заметки, изменённые push'ем в этом прогоне (по `APPLIED`-результатам). */
  readonly changedNoteIds: readonly string[];
  /** Изменённые, но не открытые: их транспорт — prefetch, а не сокет (AC5). */
  readonly prefetchNoteIds: readonly string[];
  /** Коды `REJECTED` по `commandId` — экран покажет «не сохранено · код». */
  readonly rejectedCodes: ReadonlyMap<string, ProblemCodeValue>;
  /** Момент начала прогона по инъектированным часам. */
  readonly startedAt: number;
  /** Длительность прогона, мс. */
  readonly durationMs: number;
}

/** Снимок движка: то, что читает индикатор на экране (AC3, AC7). */
export interface SyncSessionSnapshot {
  /** Идёт ли прогон прямо сейчас. */
  readonly running: boolean;
  /** Причина текущего (или последнего) прогона. */
  readonly reason: SyncTriggerReason | null;
  /** Сколько вызовов `runSync` завершено (включая схлопнутые триггеры). */
  readonly runs: number;
  /** Последний результат; `null` — прогонов ещё не было. */
  readonly lastResult: SyncRunResult | null;
}

/** Публичный движок сессии. */
export interface SyncSession {
  /**
   * Один прогон (или тот же промис, если прогон уже идёт).
   *
   * Триггер во время прогона ставит флаг: после завершения выполняется **ровно
   * один** дополнительный прогон, и все ожидающие получают его результат.
   */
  runSync(reason?: SyncTriggerReason): Promise<SyncRunResult>;
  /** Снимок для `useSyncExternalStore`. */
  getSnapshot(): SyncSessionSnapshot;
  /** Подписка на смену снимка. */
  subscribe(listener: () => void): () => void;
  /** Отписывает подписчиков; после вызова движок не работает. */
  dispose(): void;
}

/** Мутируемое состояние одного прогона: счётчики и трасса. */
interface RunState {
  readonly startedAt: number;
  readonly phases: SyncPhase[];
  restarts: number;
  snapshotPages: number;
  pushBatches: number;
  pushedCommands: number;
  pullCalls: number;
  pullPages: number;
  duplicateResults: number;
  conflictResults: number;
  rejectedResults: number;
  tickets: number;
  ticketFailures: number;
  exchangeNotes: number;
  compactions: number;
  compactionFailures: number;
  readonly changed: string[];
  readonly rejectedCodes: Map<string, ProblemCodeValue>;
}

/** Что вернул один проход конвейера. */
type RunOutcome = 'completed' | 'discarded' | 'restart';

function emptyRunState(startedAt: number): RunState {
  return {
    startedAt,
    phases: [],
    restarts: 0,
    snapshotPages: 0,
    pushBatches: 0,
    pushedCommands: 0,
    pullCalls: 0,
    pullPages: 0,
    duplicateResults: 0,
    conflictResults: 0,
    rejectedResults: 0,
    tickets: 0,
    ticketFailures: 0,
    exchangeNotes: 0,
    compactions: 0,
    compactionFailures: 0,
    changed: [],
    rejectedCodes: new Map(),
  };
}

/** Устраняет повторы `noteId`, сохраняя порядок (AC5). */
function uniqueNoteIds(noteIds: readonly string[]): readonly string[] {
  return [...new Set(noteIds)];
}

/**
 * Оставляет по одному DV на заметку — последний.
 *
 * Сервер присылает DV на каждый апдейт, поэтому одна заметка может дать
 * несколько записей в прогоне. Компакция вызывается один раз, и доказательство
 * берётся самое свежее: оно покрывает всё, что покрывали предыдущие.
 */
function latestPerNote(
  notes: readonly SyncDurableStateVector[],
): readonly SyncDurableStateVector[] {
  const byNote = new Map<string, SyncDurableStateVector>();

  for (const note of notes) {
    byNote.set(note.noteId, note);
  }

  return [...byNote.values()];
}

/** Признак «сервер требует полный снапшот» из отказа push (AC1). */
function isInitialSyncRequired(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'INITIAL_SYNC_REQUIRED';
}

/** Код отказа для счётчиков и экрана: известный код проблемы или имя класса. */
function failureCodeOf(error: unknown): string {
  if (error instanceof ApiError) {
    return error.code ?? `HTTP_${error.status ?? 'NETWORK'}`;
  }

  return error instanceof Error && error.name.length > 0 ? error.name : 'FAILED';
}

/**
 * Создаёт владельца единственного конвейера синхронизации (AD-30).
 *
 * «Не более одного push и одного pull» — свойство состояния, а не отдельного
 * вызова: без него foreground и локальный коммит отправили бы один батч дважды и
 * получили бы два `IN_FLIGHT`-ответа. Поэтому single-flight живёт в замыкании, а
 * не в модуле: у каждой композиции свой движок и свой набор портов.
 */
export function createSyncSession(ports: SyncSessionPorts): SyncSession {
  const now = ports.now ?? Date.now;
  const listeners = new Set<() => void>();

  let disposed = false;
  let inFlight: Promise<SyncRunResult> | null = null;
  let extraRequested = false;
  let snapshot: SyncSessionSnapshot = {
    running: false,
    reason: null,
    runs: 0,
    lastResult: null,
  };

  function emit(): void {
    for (const listener of Array.from(listeners)) listener();
  }

  function publish(patch: Partial<SyncSessionSnapshot>): void {
    snapshot = { ...snapshot, ...patch };
    emit();
  }

  /** Гейт поколения и личности: смена — «результат не применяется» (AC4). */
  function makeIdentityGate(userId: string, epoch: number): () => boolean {
    return (): boolean => ports.getUserId() === userId && ports.getEpoch() === epoch;
  }

  /** Прогон без главного шага: нет принципала или сессия не `AUTHENTICATED`. */
  function skippedRun(
    reason: SyncTriggerReason,
    skipped: SyncSkipReason,
    startedAt: number,
    runs: number,
  ): SyncRunResult {
    return {
      outcome: 'skipped',
      skipped,
      reason,
      runs,
      restarts: 0,
      phases: [],
      snapshotPages: 0,
      pushBatches: 0,
      pushedCommands: 0,
      pullCalls: 0,
      pullPages: 0,
      duplicateResults: 0,
      conflictResults: 0,
      rejectedResults: 0,
      tickets: 0,
      ticketFailures: 0,
      exchangeNotes: 0,
      compactions: 0,
      compactionFailures: 0,
      changedNoteIds: [],
      prefetchNoteIds: [],
      rejectedCodes: new Map(),
      startedAt,
      durationMs: now() - startedAt,
    };
  }

  function finish(
    state: RunState,
    outcome: 'completed' | 'discarded',
    reason: SyncTriggerReason,
    runs: number,
    identity: () => boolean,
  ): SyncRunResult {
    // Открытые заметки читаются в момент итога, а не на старте прогона: заметка,
    // открытая во время прогона, не должна считаться «изменённой без сокета».
    const open = new Set(uniqueNoteIds(ports.readOpenNoteIds()));
    const changed = uniqueNoteIds(state.changed);
    // Последняя сверка: если поколение сменилось на последнем шаге, результат
    // прогона не применяется и наружу не отдаётся как «completed» (AC4).
    const finalOutcome = identity() ? outcome : 'discarded';

    return {
      outcome: finalOutcome,
      skipped: null,
      reason,
      runs,
      restarts: state.restarts,
      phases: [...state.phases],
      snapshotPages: state.snapshotPages,
      pushBatches: state.pushBatches,
      pushedCommands: state.pushedCommands,
      pullCalls: state.pullCalls,
      pullPages: state.pullPages,
      duplicateResults: state.duplicateResults,
      conflictResults: state.conflictResults,
      rejectedResults: state.rejectedResults,
      tickets: state.tickets,
      ticketFailures: state.ticketFailures,
      exchangeNotes: state.exchangeNotes,
      compactions: state.compactions,
      compactionFailures: state.compactionFailures,
      changedNoteIds: changed,
      prefetchNoteIds: changed.filter((noteId) => !open.has(noteId)),
      rejectedCodes: new Map(state.rejectedCodes),
      startedAt: state.startedAt,
      durationMs: now() - state.startedAt,
    };
  }

  /**
   * Один шаг pull с разбором исхода (AC1, AC2).
   *
   * Возвращает `'restart'` только для `INITIAL_SYNC_REQUIRED` — единственного
   * ответа, который требует начать конвейер заново. Прочие исходы либо
   * завершают прогон без применения (`discarded`), либо типизированно
   * отказывают: молча продолжать после «лента не та» значило бы соврать о
   * синхронизации.
   */
  async function runPullStep(
    state: RunState,
    step: 'initial' | 'regular',
  ): Promise<RunOutcome> {
    const result = await ports.pull.pull();

    state.pullCalls += 1;
    state.pullPages += result.pages;

    if (step === 'initial') {
      // Все страницы шага без курсора — страницы перечисления снапшота
      // (контракт: `snapshot: true`, пока enumerating a complete snapshot).
      state.snapshotPages += result.pages;
    }

    switch (result.outcome) {
      case 'complete':
        return 'completed';
      case 'initial-sync-required':
        return 'restart';
      case 'discarded':
        return 'discarded';
      // Остальные исходы не «молча пропускаются»: они означают, что лента не та
      // (устаревшее поколение, неизвестный вид, смена watermark), и продолжать
      // после них значило бы соврать о синхронизации. Код назван, а не спрятан.
      case 'stale-generation':
      case 'unsupported':
      case 'watermark-changed':
        throw new SyncSessionError(
          'SYNC_INCOMPLETE_PULL',
          `Sync pull finished with ${result.outcome} after ${result.pages} pages`,
        );
    }
  }

  /** Один шаг push: ровно один батч и учёт результатов (AC2). */
  async function runPushStep(state: RunState): Promise<RunOutcome> {
    state.phases.push('push');

    let pushed: PushRunResult;

    try {
      pushed = await ports.push.push();
    } catch (error) {
      if (isInitialSyncRequired(error)) return 'restart';

      throw error;
    }

    switch (pushed.outcome) {
      case 'empty':
        // Отправлять было нечего: батча не было, и счётчик это не прячет.
        return 'completed';
      case 'discarded':
        return 'discarded';
      case 'exhausted':
        // Попытки кончились: строки вернулись в `PENDING` теми же байтами,
        // следующий триггер повторит. Pull не отменяется — он независим.
        state.pushBatches += 1;
        state.pushedCommands += pushed.sent;

        return 'completed';
      case 'sent': {
        state.pushBatches += 1;
        state.pushedCommands += pushed.sent;

        for (const outcome of pushed.results) {
          if (outcome.duplicate) state.duplicateResults += 1;

          if (outcome.status === 'CONFLICT') state.conflictResults += 1;

          if (outcome.status === 'REJECTED') {
            state.rejectedResults += 1;

            if (outcome.code !== undefined) {
              state.rejectedCodes.set(outcome.commandId, outcome.code);
            }
          }

          // Изменённые заметки сессия знает только по `APPLIED`: `pull` отдаёт
          // счётчики, а не идентификаторы, и добавлять их в S4 значило бы
          // переписывать чужой результат. Для тикетов этого достаточно:
          // множество открытых заметок — надмножество.
          if (outcome.status === 'APPLIED' && outcome.entityId !== undefined) {
            state.changed.push(outcome.entityId);
          }
        }

        return 'completed';
      }
    }
  }

  /** Шаги «тикеты → обмен → компакция» в одном месте: их порядок — AC6. */
  async function runExchangeAndCompaction(
    state: RunState,
    identity: () => boolean,
  ): Promise<RunOutcome> {
    const openNoteIds = uniqueNoteIds(ports.readOpenNoteIds());

    state.phases.push('tickets');

    let failed = new Set<string>();

    if (openNoteIds.length > 0) {
      const tickets = await ports.requestTickets(openNoteIds);

      state.tickets += tickets.requested;
      state.ticketFailures += tickets.failed.length;
      failed = new Set(tickets.failed.map((failure) => failure.noteId));
    }

    const exchangeNoteIds = openNoteIds.filter((noteId) => !failed.has(noteId));

    state.phases.push('yjs-exchange');

    const exchanged =
      exchangeNoteIds.length === 0
        ? { notes: [] as readonly SyncDurableStateVector[] }
        : await ports.exchange(exchangeNoteIds);
    const allowed = new Set(exchangeNoteIds);
    const notes = latestPerNote(exchanged.notes.filter((note) => allowed.has(note.noteId)));

    state.exchangeNotes += notes.length;

    // Поколение сверяется до компакции: чужой DV не применяется, а сама
    // компакция — запись в базу, то есть применение (AC4).
    if (!identity()) return 'discarded';

    state.phases.push('compaction');

    for (const note of notes) {
      if (!identity()) return 'discarded';

      try {
        await ports.compact(note);
        state.compactions += 1;
      } catch {
        // Отказ компакции не отменяет обмен и не теряет данные: строки хвоста
        // остаются, следующий прогон повторит с новым DV. Причина считается, а
        // не глотается молча.
        state.compactionFailures += 1;
      }
    }

    return 'completed';
  }

  /**
   * Один проход конвейера с начала (AC1).
   *
   * `restart` возвращается только после `INITIAL_SYNC_REQUIRED`; решение о том,
   * сколько раз перезапускать, принимает вызывающий — здесь нет счётчика, чтобы
   * бюджет рестартов был виден в одном месте.
   */
  async function runPipeline(
    state: RunState,
    userId: string,
    identity: () => boolean,
  ): Promise<RunOutcome> {
    // `IN_FLIGHT → PENDING` до первого сетевого шага (AD-30): строка, пережившая
    // падение, не должна ждать «своего» ответа, которого уже не будет.
    await recoverInFlight(ports.driver);

    const syncState = await readSyncState(ports.driver, userId);

    if (syncState.cursor === null) {
      state.phases.push('pull-initial-snapshot');

      const initial = await runPullStep(state, 'initial');

      if (initial !== 'completed') return initial;

      if (!identity()) return 'discarded';
    }

    const pushed = await runPushStep(state);

    if (pushed !== 'completed') return pushed;

    if (!identity()) return 'discarded';

    state.phases.push('pull');

    const pulled = await runPullStep(state, 'regular');

    if (pulled !== 'completed') return pulled;

    if (!identity()) return 'discarded';

    return runExchangeAndCompaction(state, identity);
  }

  /** Один прогон с бюджетом рестартов (AC1). */
  async function runOnce(
    reason: SyncTriggerReason,
    runs: number,
  ): Promise<SyncRunResult> {
    const startedAt = now();
    const sessionState = ports.getSessionState();
    const userId = ports.getUserId();

    if (userId === null) {
      return skippedRun(reason, 'no-principal', startedAt, runs);
    }

    if (sessionState !== 'AUTHENTICATED') {
      return skippedRun(reason, 'not-authenticated', startedAt, runs);
    }

    const epoch = ports.getEpoch();
    const identity = makeIdentityGate(userId, epoch);
    const state = emptyRunState(startedAt);

    for (;;) {
      const outcome = await runPipeline(state, userId, identity);

      if (outcome === 'completed') {
        return finish(state, 'completed', reason, runs, identity);
      }

      if (outcome === 'discarded') {
        return finish(state, 'discarded', reason, runs, identity);
      }

      if (state.restarts >= SYNC_MAX_RESTARTS) {
        // Защита от бесконечного цикла названа, а не спрятана: полный снапшот
        // второй раз тоже отвергнут — дальше может решить только новый триггер.
        throw new SyncSessionError(
          'INITIAL_SYNC_REQUIRED',
          `Sync pipeline required a full snapshot again after ${state.restarts} restart(s)`,
        );
      }

      // «Перезапуск с начала» — это полный снапшот, а он возможен только без
      // курсора: сервер уже сказал, что курсор негоден. Сброс — одной
      // транзакцией и для текущего пользователя (AD-30, AD-37).
      await ports.driver.withExclusiveTransaction(async (tx) => {
        await resetCursorInTransaction(tx, userId);
      });

      state.restarts += 1;
    }
  }

  /** Выполняет прогон и, если был триггер, ровно один дополнительный. */
  async function runLoop(reason: SyncTriggerReason): Promise<SyncRunResult> {
    let runs = 0;
    let result: SyncRunResult;

    do {
      // Флаг снимается до прогона: триггер, пришедший во время этого прогона,
      // снова поставит его — поэтому «пять триггеров подряд» дают один
      // дополнительный прогон, а не пять.
      extraRequested = false;
      runs += 1;
      result = await runOnce(runs === 1 ? reason : 'coalesced', runs);
    } while (extraRequested && !disposed);

    return result;
  }

  return {
    runSync(reason: SyncTriggerReason = 'gesture'): Promise<SyncRunResult> {
      if (disposed) {
        return Promise.resolve(
          skippedRun(reason, 'no-principal', now(), 0),
        );
      }

      if (inFlight !== null) {
        // Второй триггер не запускает второй конвейер, но и не теряется: он
        // просит ровно один дополнительный прогон после текущего (AC3).
        extraRequested = true;

        return inFlight;
      }

      publish({ running: true, reason });

      const current = runLoop(reason)
        .then((result) => {
          publish({
            running: false,
            reason,
            runs: snapshot.runs + 1,
            lastResult: result,
          });

          return result;
        })
        .catch((error: unknown) => {
          publish({ running: false, reason });

          throw error;
        })
        .finally(() => {
          if (inFlight === current) inFlight = null;
        });

      inFlight = current;

      return current;
    },

    getSnapshot(): SyncSessionSnapshot {
      return snapshot;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Код отказа для счётчиков: экспортируется для композиции и тестов. */
export { failureCodeOf };

/**
 * Realtime-движок: один сокет на `(userId, noteId)` (E3-S3, AC1–AC11).
 *
 * Движок — оркестратор, а не владелец состояния:
 *
 * - **контент** (`Y.Doc`, state vector, применение апдейтов) приходит портами
 *   `getStateVector`/`onUpdate`/`onDurableStateVector` (AD-27, AD-34, AD-41).
 *   Движок не открывает документ, не пишет в БД и не компактит;
 * - **сессия** даёт `enabled`, `sessionState` и `getEpoch`; движок не импортирует
 *   `shared/lib/session` (кросс-импорт между срезами одного слоя запрещён),
 *   поэтому `RealtimeSessionState` — структурный дубль четырёх состояний AD-36;
 * - **тикет** приходит через `TicketProvider`: новый на каждую попытку, без
 *   кеша и без логов;
 * - **время** — инъекция (`timers`, `random`, `now`): в тестах нет ни одного
 *   реального таймера, а backoff и PING проверяются значениями, а не ожиданием.
 *
 * Ключ реестра — `${userId}\u0000${noteId}` (AD-2). Ни workspace, ни connection,
 * ни `epoch` в ключе нет: `epoch` — свойство поколения сессии, а не часть
 * идентичности комнаты. Повторный `openRealtime` для той же пары возвращает тот
 * же handle и не создаёт второй сокет; разные пары — разные сокеты.
 *
 * `epoch` — предохранитель, а не украшение. Каждый обработчик (кадр, открытие,
 * закрытие, ответ тикета, тик) сначала сверяет `getEpoch()` со своим `epoch`.
 * Расхождение означает, что поколение сменилось: handle снимается с реестра,
 * сокет закрывается, awareness уничтожается, а кадр **не доходит до портов** —
 * иначе после смены аккаунта в одном процессе в новый документ попал бы апдейт
 * прошлого пользователя (ровно дефект Epic 2, 7.1).
 *
 * Почему движок не «четвёртый владелец состояния» (AD-41): всё, что он держит,
 * выводится из сокета (статус, номер попытки, awareness текущего соединения) и
 * умирает вместе с ним. Ни один байт контента и ни одно решение о записи здесь
 * не живут.
 */

import { encodeAwareness } from '../../../protocol/awareness';
import { CLOSE_CODES } from '../../../protocol/closeCodes';
import { decodeServerFrame, encodeClientFrame } from '../../../protocol/frames';
import {
  ProtocolFrameError,
  type ProtocolErrorBody,
  type ProtocolErrorBodyCode,
} from '../../../protocol/protocolError';

import { isAppStateActive, isAppStateSuspended, type AppStateLike } from './appState';
import { createRealtimeAwareness, type AwarenessSnapshot } from './awareness';
import { fullJitterDelayMs } from './backoff';
import {
  routeClose,
  type RealtimeCloseRouting,
  type RealtimeNotice,
} from './closeCodes';
import {
  encodeSyncStep1Frame,
  encodeSyncUpdateFrame,
  readIncomingSync,
  type RealtimeSyncKind,
} from './handshake';
import {
  DEFAULT_REALTIME_TIMERS,
  createPingController,
  type PingController,
  type RealtimeTimers,
} from './ping';
import {
  SOCKET_READY_STATE,
  openRealtimeSocket,
  type CreateSocket,
  type RealtimeSocket,
} from './socket';
import {
  INITIAL_REALTIME_STATUS,
  createStatusStore,
  diagnosticCodeOf,
  type RealtimeDiagnosticCode,
  type RealtimeLastError,
  type RealtimeStatus,
  type RealtimeStatusListener,
  type RealtimeStatusStore,
} from './status';
import {
  classifyTicketFailure,
  requestRealtimeTicket,
  type RealtimeTicketGrant,
  type TicketProvider,
} from './ticket';

/** Метаданные апдейта, которые движок обязан передать контентному слою. */
export interface RealtimeUpdateMeta {
  /** Что именно пришло: ответ на наш `sync-step-1` или инкрементальный update. */
  readonly kind: RealtimeSyncKind;
  /** Поколение заметки из тикета (AD-34, AD-36). */
  readonly generation: number;
}

/** Метаданные `DURABLE_STATE_VECTOR`: решение о компакции принимает S5. */
export interface RealtimeGenerationMeta {
  readonly generation: number;
}

/**
 * Порты, которые движок требует от владельцев состояния.
 *
 * Все они — аргументы вызова, а не импорты: `shared/lib/realtime` не знает ни
 * контентный слой, ни хранилище (AC11, AD-41).
 */
export interface RealtimePorts {
  /** Байты `Y.encodeStateVector(doc)`; вызывается на каждом upgrade. */
  getStateVector(): Uint8Array;
  /** Persist/apply — S4; движок не пишет и не применяет. */
  onUpdate(bytes: Uint8Array, meta: RealtimeUpdateMeta): void;
  /** Durable state vector; компакция — S5. */
  onDurableStateVector(bytes: Uint8Array, meta: RealtimeGenerationMeta): void;
  /** Барьер AD-32: доступ отозван, записи запрещены, повтора нет. */
  onAccessRevoked(): void;
  /** Заметка удалена: движок останавливается. */
  onNoteDeleted(): void;
  /** Текущее поколение сессии; смена = новая сессия в том же процессе. */
  getEpoch(): number;
}

/**
 * Состояние сессии в объёме, который нужен движку (AD-36).
 *
 * Структурный дубль `SessionState` из `shared/lib/session`: `DEGRADED` не
 * открывает сокет, `REJECTED`/`LOGGED_OUT` дают `read-only`.
 */
export type RealtimeSessionState = 'AUTHENTICATED' | 'DEGRADED' | 'REJECTED' | 'LOGGED_OUT';

/** Аргументы `openRealtime`: порты плюс вся инфраструктура. */
export interface OpenRealtimeInput extends RealtimePorts {
  readonly userId: string;
  readonly noteId: string;
  /** `false` — сокет не открывается (`offline`), но handle остаётся. */
  readonly enabled: boolean;
  readonly sessionState: RealtimeSessionState;
  readonly ticketProvider: TicketProvider;
  /** Инъекция конструктора сокета; по умолчанию — глобальный `WebSocket`. */
  readonly createSocket?: CreateSocket;
  /** Инъекция `AppState`; без неё background-правила недостижимы. */
  readonly appState?: AppStateLike;
  readonly timers?: RealtimeTimers;
  readonly random?: () => number;
  readonly now?: () => number;
}

/** Пара, идентифицирующая комнату (AD-2). */
export interface RealtimeTarget {
  readonly userId: string;
  readonly noteId: string;
}

/** Публичный handle соединения. */
export interface RealtimeHandle {
  readonly userId: string;
  readonly noteId: string;
  /** Поколение сессии на момент открытия handle. */
  readonly epoch: number;
  /** Поколение заметки из последнего тикета; `0` — тикета ещё не было. */
  readonly generation: number;
  getStatus(): RealtimeStatus;
  /** Подписка на статус; идемпотентная отписка (AC9). */
  subscribeStatus(listener: RealtimeStatusListener): () => void;
  /** Сколько подписчиков у статуса этого handle (страж утечки, AC9). */
  readonly statusListenerCount: number;
  /** Эфемерное awareness текущего сокета; пусто, если сокета нет (AC3). */
  getAwareness(): AwarenessSnapshot;
  /**
   * Подписка на изменение числа **видимых** клиентов (E10-S2, AC4).
   *
   * Наблюдатель получает число чужих клиентов и вызывается после применённого
   * входящего awareness и при уничтожении состояния (тогда — `0`). Подписка
   * живёт на handle, а не на состоянии сокета: пересоздание сокета не требует
   * повторной подписки, а закрытие пары снимает её вместе с handle. Отписка
   * идемпотентна.
   */
  subscribeAwareness(listener: (peerCount: number) => void): () => void;
  /**
   * Отправляет локальный Yjs-апдейт (S4 зовёт после персиста).
   *
   * Кодирует `SYNC`-кадр через `encodeSyncUpdate` (лимит 900 KiB проверяется до
   * сборки кадра), шлёт только при `OPEN` и текущем `epoch`. При закрытом
   * сокете, чужом поколении или превышении лимита возвращает `false` и ничего
   * не шлёт — не бросает.
   */
  sendUpdate(update: Uint8Array): boolean;
}

/** Инфраструктура, зафиксированная при первом `openRealtime` для пары. */
interface RealtimeInfra {
  readonly createSocket: CreateSocket | undefined;
  readonly timers: RealtimeTimers;
  readonly random: () => number;
  readonly now: () => number;
  readonly appState: AppStateLike | undefined;
}

/** Внутреннее состояние handle: то, что меняется вместе с сокетом. */
class RealtimeHandleImpl implements RealtimeHandle {
  readonly userId: string;
  readonly noteId: string;
  readonly key: string;
  readonly epoch: number;
  readonly infra: RealtimeInfra;
  readonly status: RealtimeStatusStore;

  /** Порты и переключатели; обновляются повторным `openRealtime`. */
  options: OpenRealtimeInput;

  socket: RealtimeSocket | null = null;
  ping: PingController | null = null;
  awareness: ReturnType<typeof createRealtimeAwareness> | null = null;
  reconnectTimer: unknown = null;
  appStateSubscription: (() => void) | null = null;
  /**
   * Подписчики на число видимых клиентов (E10-S2, AC4).
   *
   * Живут на handle, а не на эфемерном состоянии: состояние пересоздаётся на
   * каждый upgrade, и подписка продукта не должна требовать переподписки.
   */
  readonly awarenessListeners = new Set<(peerCount: number) => void>();

  generationValue = 0;
  attempt = 0;
  ticketRetryUsed = false;
  terminal = false;
  wanted = false;
  lastErrorCode: ProtocolErrorBodyCode | null = null;

  constructor(input: OpenRealtimeInput, epoch: number, status: RealtimeStatusStore) {
    this.userId = input.userId;
    this.noteId = input.noteId;
    this.key = realtimeKey(input.userId, input.noteId);
    this.epoch = epoch;
    this.status = status;
    this.options = input;
    this.infra = {
      createSocket: input.createSocket,
      timers: input.timers ?? DEFAULT_REALTIME_TIMERS,
      random: input.random ?? Math.random,
      now: input.now ?? Date.now,
      appState: input.appState,
    };
  }

  get generation(): number {
    return this.generationValue;
  }

  getStatus(): RealtimeStatus {
    return this.status.get();
  }

  subscribeStatus(listener: RealtimeStatusListener): () => void {
    return this.status.subscribe(listener);
  }

  get statusListenerCount(): number {
    return this.status.listenerCount;
  }

  getAwareness(): AwarenessSnapshot {
    return this.awareness === null
      ? new Map<number, { clock: number; state: Readonly<Record<string, unknown>> }>()
      : this.awareness.snapshot();
  }

  subscribeAwareness(listener: (peerCount: number) => void): () => void {
    this.awarenessListeners.add(listener);

    return () => {
      this.awarenessListeners.delete(listener);
    };
  }

  sendUpdate(update: Uint8Array): boolean {
    return sendLocalUpdate(this, update);
  }
}

/** Реестр комнат: один handle на `(userId, noteId)` (AC1). */
const registry = new Map<string, RealtimeHandleImpl>();

/** Хранилища статуса по ключу: живут дольше сокета, но не дольше реестра. */
const statusStores = new Map<string, RealtimeStatusStore>();

/**
 * Самое новое поколение сессии, которое видел движок.
 *
 * `epoch` монотонен (инкремент на явный выход, AD-36), поэтому сравнение с
 * максимумом, а не только с `getEpoch()` вызывающего, защищает от устаревшего
 * вызова: рендер, переживший logout, не «воскресит» сокет прошлой сессии и не
 * снесёт текущую. Без этого запаздывающий вызов со старым поколением вычищал бы
 * реестр новой сессии — то есть делал бы ровно тот дефект, от которого
 * защищается AC9.
 */
let activeEpoch: number | null = null;

/**
 * Ключ комнаты (AD-2).
 *
 * Разделитель `\u0000` не встречается в `userId`/`noteId` (ULID и UUID), поэтому
 * склейка не даёт коллизий вида `a\0b` + `c` = `a` + `\0bc`.
 */
export function realtimeKey(userId: string, noteId: string): string {
  return `${userId}\u0000${noteId}`;
}

/**
 * Открывает (или возвращает существующий) realtime для пары.
 *
 * Идемпотентность — часть контракта (AC1): два экрана, повторный рендер и
 * повторный вход в заметку не создают второй сокет. Если handle есть, но
 * соединения нет (background, отказ), вызов обновляет порты и пытается
 * подключиться заново; если handle остановлен (`4002`, `ACCESS_REVOKED`,
 * `NOTE_GENERATION_STALE`) — возвращает его как есть и не переподключается.
 */
export function openRealtime(input: OpenRealtimeInput): RealtimeHandle {
  const key = realtimeKey(input.userId, input.noteId);
  const epoch = input.getEpoch();

  if (activeEpoch !== null && epoch < activeEpoch) {
    // Вызов из устаревшего поколения (экран пережил logout). Сокет не
    // открываем и реестр не трогаем: он принадлежит уже другой сессии.
    return createDetachedHandle(input);
  }

  if (activeEpoch === null || epoch > activeEpoch) {
    // Новое поколение сессии — старые сокеты, таймеры и awareness не переживают
    // его (AC9). Реестр очищается до создания нового handle.
    activeEpoch = epoch;
    purgeStaleEpoch(epoch);
  }

  const existing = registry.get(key);
  if (existing !== undefined) {
    existing.options = input;
    existing.wanted = true;
    if (existing.terminal) return existing;

    // Переключатели повторного вызова действуют и на уже открытый сокет:
    // `DEGRADED`/`enabled: false` закрывают соединение (пользователь не ждёт),
    // `REJECTED`/`LOGGED_OUT` — окончательный `read-only` без повторов.
    // Без этого сессия, ставшая негодной, оставляла бы живой сокет.
    if (!input.enabled || input.sessionState === 'DEGRADED') {
      suspend(existing);
      return existing;
    }
    if (input.sessionState !== 'AUTHENTICATED') {
      stopHandle(existing, 'read-only', null);
      return existing;
    }

    if (existing.socket !== null) return existing;
    if (existing.reconnectTimer !== null) return existing;
    void connect(existing);
    return existing;
  }

  const store = statusStores.get(key) ?? createStatusStore();
  statusStores.set(key, store);

  const handle = new RealtimeHandleImpl(input, epoch, store);
  registry.set(key, handle);
  handle.wanted = true;
  subscribeAppState(handle);
  void connect(handle);

  return handle;
}

/** Закрывает и удаляет соединение пары; последний закрытый освобождает таймеры. */
export function closeRealtime(target: RealtimeTarget): void {
  const key = realtimeKey(target.userId, target.noteId);
  const handle = registry.get(key);
  if (handle === undefined) return;
  teardown(handle);
}

/** Закрывает все соединения (уход из приложения, logout, тесты). */
export function closeAllRealtime(): void {
  for (const handle of registry.values()) teardown(handle);
}

/** Последний известный статус пары; без handle — стартовый `offline`. */
export function getRealtimeStatus(target: RealtimeTarget): RealtimeStatus {
  const store = statusStores.get(realtimeKey(target.userId, target.noteId));
  return store === undefined ? INITIAL_REALTIME_STATUS : store.get();
}

/**
 * Подписка на статус пары.
 *
 * Работает и до `openRealtime`: хранилище создаётся по требованию, поэтому
 * экран не обязан ждать движок. Отписка идемпотентна (AC9).
 */
export function subscribeRealtimeStatus(
  target: RealtimeTarget,
  listener: RealtimeStatusListener,
): () => void {
  const key = realtimeKey(target.userId, target.noteId);
  let store = statusStores.get(key);
  if (store === undefined) {
    store = createStatusStore();
    statusStores.set(key, store);
  }
  return store.subscribe(listener);
}

/** Сколько сокетов реально открыто (не handles): индикатор утечек в тестах. */
export function realtimeSocketsCount(): number {
  let count = 0;
  for (const handle of registry.values()) {
    if (handle.socket !== null) count += 1;
  }
  return count;
}

/** Полный сброс движка: сокеты, таймеры, awareness, подписки (только тесты). */
export function resetRealtimeForTests(): void {
  for (const handle of registry.values()) teardown(handle);
  statusStores.clear();
  activeEpoch = null;
}

/**
 * Handle устаревшего вызова: не в реестре, не подключается.
 *
 * Нужен, чтобы `openRealtime` из запаздывающего рендера имел корректный тип и
 * честный статус (`offline`, попыток нет), но не создавал сокет и не мог
 * повлиять на текущую сессию.
 */
function createDetachedHandle(input: OpenRealtimeInput): RealtimeHandle {
  const handle = new RealtimeHandleImpl(input, activeEpoch ?? input.getEpoch(), createStatusStore());
  handle.terminal = true;
  return handle;
}

/* ------------------------------------------------------------------ */
/* Жизненный цикл попытки                                              */
/* ------------------------------------------------------------------ */

/**
 * Одна попытка подключения: новый тикет → новый сокет.
 *
 * Тикет запрашивается **каждый раз** (AD-33): переиспользовать нельзя даже при
 * мгновенном обрыве. Между `await` и созданием сокета стоя́т три проверки:
 * handle всё ещё в реестре, `epoch` не сменился, приложение не ушло в
 * background — иначе тикет мёртвой сессии превратился бы в живой сокет.
 */
async function connect(handle: RealtimeHandleImpl): Promise<void> {
  if (handle.terminal || !handle.wanted) return;
  if (registry.get(handle.key) !== handle) return;
  clearReconnectTimer(handle);
  if (handle.socket !== null) return;

  if (!handle.options.enabled) {
    setStatus(handle, { status: 'offline', attempt: 0, nextDelayMs: null });
    return;
  }

  switch (handle.options.sessionState) {
    case 'DEGRADED':
      // Нет сети / refresh не выполнен: сокет не открывается, повтора нет.
      setStatus(handle, { status: 'offline', attempt: 0, nextDelayMs: null });
      return;
    case 'REJECTED':
    case 'LOGGED_OUT':
      setStatus(handle, { status: 'read-only', attempt: 0, nextDelayMs: null });
      return;
    case 'AUTHENTICATED':
      break;
  }

  if (isAppStateSuspended(handle.infra.appState?.currentState ?? null)) {
    setStatus(handle, { status: 'offline', attempt: 0, nextDelayMs: null });
    return;
  }

  if (readEpoch(handle) !== handle.epoch) {
    dropStaleHandle(handle);
    return;
  }

  // Первая попытка — ещё не «переподключение»: пользователь просто открыл
  // заметку. Повтор после разрыва — уже `reconnecting` (AC10).
  setStatus(handle, {
    status: handle.attempt === 0 ? 'offline' : 'reconnecting',
    attempt: handle.attempt,
    nextDelayMs: null,
  });

  let grant: RealtimeTicketGrant;
  try {
    const request = await requestRealtimeTicket({
      provider: handle.options.ticketProvider,
      noteId: handle.noteId,
      getEpoch: () => readEpoch(handle),
    });
    if (!request.applied) {
      dropStaleHandle(handle);
      return;
    }
    grant = request.ticket;
  } catch (error) {
    applyTicketFailure(handle, classifyTicketFailure(error));
    return;
  }

  if (registry.get(handle.key) !== handle || handle.terminal || !handle.wanted) return;
  if (handle.socket !== null) return;
  if (isAppStateSuspended(handle.infra.appState?.currentState ?? null)) {
    setStatus(handle, { status: 'offline', attempt: 0, nextDelayMs: null });
    return;
  }
  if (readEpoch(handle) !== handle.epoch) {
    dropStaleHandle(handle);
    return;
  }

  handle.generationValue = grant.noteGeneration;

  let socketRef: RealtimeSocket | null = null;
  const isCurrentSocket = (): boolean => socketRef !== null && handle.socket === socketRef;

  try {
    socketRef = openRealtimeSocket({
      url: grant.socketUrl,
      createSocket: handle.infra.createSocket,
      handlers: {
        onOpen: () => {
          if (isCurrentSocket()) handleSocketOpen(handle);
        },
        onFrame: (bytes) => {
          if (isCurrentSocket()) handleSocketFrame(handle, bytes);
        },
        onClose: (code, reason) => {
          if (isCurrentSocket()) handleSocketClose(handle, code, reason);
        },
      },
    });
  } catch {
    // Бросающий конструктор — дефект сборки URL/окружения, а не сети. Один
    // повтор по общему backoff, затем (если не полегчало) — обычный стоп по
    // исчерпанию терпения не предусмотрен: повторяем, пока есть `wanted`.
    recordLastError(handle, {
      code: 'SOCKET_FAILED',
      message: 'WebSocket constructor threw',
      fatal: false,
      defect: null,
    });
    scheduleReconnect(handle);
    return;
  }

  handle.socket = socketRef;
}

/** Применяет отказ тикета: retry → backoff, read-only → стоп, stop → стоп. */
function applyTicketFailure(
  handle: RealtimeHandleImpl,
  failure: ReturnType<typeof classifyTicketFailure>,
): void {
  recordLastError(handle, {
    code: failure.code,
    message: failure.message,
    fatal: failure.fatal,
    defect: null,
  });

  switch (failure.action) {
    case 'retry':
      scheduleReconnect(handle);
      return;
    case 'read-only':
      stopHandle(handle, 'read-only', null);
      return;
    case 'stop':
      stopHandle(handle, 'offline', null);
      return;
  }
}

/** Сокет открыт: awareness, PING и `sync-step-1`, и только потом `connected`. */
function handleSocketOpen(handle: RealtimeHandleImpl): void {
  // Соединение могли остановить или усыпить, пока шёл upgrade: `open` после
  // `stop`/background не имеет права снова включать PING и статус `connected`.
  if (handle.terminal || !handle.wanted) return;
  if (registry.get(handle.key) !== handle) return;
  if (readEpoch(handle) !== handle.epoch) {
    dropStaleHandle(handle);
    return;
  }

  const socket = handle.socket;
  if (socket === null) return;

  // Awareness живёт ровно столько же, сколько сокет (AC3). Уведомление со
  // старого состояния (в `destroy`) снимает число клиентов у продукта: сокета,
  // которому оно принадлежало, больше нет.
  handle.awareness?.destroy();
  handle.awareness = createRealtimeAwareness();
  handle.awareness.subscribe((change) => {
    // Продление присутствия (E10-S2, AC1). `y-protocols` сам поднимает clock
    // локального состояния примерно каждые 15 с и снимет чужое состояние через
    // `outdatedTimeout` (30 с) без обновлений. Пока эти update не уходят в
    // сокет, второй клиент исчезает из снимка на живом соединении, и guard
    // перестановки разрешил бы операцию при живом соседе.
    if (change.local) publishPresence(handle);
    notifyAwareness(handle, change.peerCount);
  });

  handle.ping?.stop();
  handle.ping = createPingController({
    timers: handle.infra.timers,
    random: handle.infra.random,
    send: (frame) => socket.send(frame),
    onTimeout: () => handlePingTimeout(handle),
    // Продление присутствия на уже существующем тике (E10-S2, AC1): `y-protocols`
    // снимает чужое состояние через 30 с, а тик `PING` — 25 с. Второго таймера
    // не появляется, порядок `upgrade → sync-step-1 → connected` не меняется:
    // продление едет позже и только на живом сокете.
    onTick: () => handle.awareness?.renew(),
  });

  let step1: Uint8Array;
  try {
    step1 = encodeSyncStep1Frame(() => handle.options.getStateVector());
  } catch (error) {
    // State vector — порт контентного слоя. Бросающий порт — дефект
    // вызывающего; повторять его в цикле нельзя.
    recordLastError(handle, {
      code: 'PORT_FAILED',
      message: error instanceof Error ? error.message : 'getStateVector failed',
      fatal: true,
      defect: null,
    });
    stopHandle(handle, 'offline', null);
    return;
  }

  if (!socket.send(step1)) {
    // `send` сорвался сразу после `open`: соединение уже негодно, а `connected`
    // без отправленного step-1 выставлять запрещено (AC10).
    discardSocket(handle, 'sync-step-1-not-sent');
    scheduleReconnect(handle);
    return;
  }

  handle.attempt = 0;
  setStatus(handle, { status: 'connected', attempt: 0, nextDelayMs: null });
  // Присутствие — после `connected` и только здесь: порядок `upgrade →
  // sync-step-1 → connected` не меняется, а при сорвавшемся `send(step1)` сюда
  // не доходит управление (AC1).
  publishPresence(handle);
  handle.ping.start();
}

/** Входящий кадр: разбор направления `server-to-client` и разводка по портам. */
function handleSocketFrame(handle: RealtimeHandleImpl, bytes: Uint8Array): void {
  if (registry.get(handle.key) !== handle) return;
  if (handle.socket === null) return;
  if (readEpoch(handle) !== handle.epoch) {
    dropStaleHandle(handle);
    return;
  }

  let frame: ReturnType<typeof decodeServerFrame>;
  try {
    frame = decodeServerFrame(bytes);
  } catch (error) {
    recordProtocolFrameError(handle, error);
    return;
  }

  switch (frame.frameType) {
    case 'SYNC':
      handleSync(handle, frame.payload);
      return;
    case 'AWARENESS':
      try {
        handle.awareness?.apply(frame.payload);
      } catch (error) {
        recordProtocolFrameError(handle, error);
      }
      return;
    case 'DURABLE_STATE_VECTOR': {
      const generation = handle.generationValue;
      invokePort(handle, () => handle.options.onDurableStateVector(frame.payload, { generation }));
      return;
    }
    case 'PONG':
      handle.ping?.handlePong(frame.payload);
      return;
    case 'ERROR':
      handleProtocolError(handle, frame.error);
      return;
    default:
      // `PING` в направлении `server-to-client` кодек не производит; ветка
      // нужна лишь для полноты union.
      return;
  }
}

/**
 * `SYNC`: step-2/update — в порт, step-1 — типизированная диагностика.
 *
 * Сервер не присылает `sync-step-1` (контракт: на клиентский step-1 отвечают
 * step-2 + DV), поэтому отвечать нечем и не нужно. Кадр всё же пришедший не
 * роняет движок: он попадает в `lastError` как `UNEXPECTED_SYNC_STEP_1`.
 */
function handleSync(handle: RealtimeHandleImpl, payload: Uint8Array): void {
  let incoming: ReturnType<typeof readIncomingSync>;
  try {
    incoming = readIncomingSync(payload);
  } catch (error) {
    recordProtocolFrameError(handle, error);
    return;
  }

  if (incoming.kind === 'sync-step-1') {
    recordLastError(handle, {
      code: 'UNEXPECTED_SYNC_STEP_1',
      message: 'server sent sync-step-1; the engine does not answer it',
      fatal: false,
      defect: null,
    });
    return;
  }

  const generation = handle.generationValue;
  invokePort(handle, () => handle.options.onUpdate(payload, { kind: incoming.kind, generation }));
}

/**
 * `ERROR`-кадр (AC5).
 *
 * `lastError` сохраняется всегда (включая `fatal: false` и неизвестный код как
 * `UNSUPPORTED`). Дальше решение принимает код:
 * `NOTE_GENERATION_STALE` → `read-only`, `ACCESS_REVOKED` → барьер AD-32,
 * `NOTE_DELETED` → стоп, `UNAUTHORIZED` → один повтор с новым тикетом,
 * прочие `fatal` → стоп. Неизвестный код не подменяется известным и не
 * выставляет `fatal` сам.
 */
function handleProtocolError(handle: RealtimeHandleImpl, body: ProtocolErrorBody): void {
  handle.lastErrorCode = body.code;
  recordLastError(handle, {
    code: diagnosticCodeOf(body.code),
    message: body.message,
    fatal: body.fatal,
    defect: null,
  });

  switch (body.code) {
    case 'NOTE_GENERATION_STALE':
      stopHandle(handle, 'read-only', stopRouting('NOTE_GENERATION_STALE', body.message, false));
      return;
    case 'ACCESS_REVOKED':
      stopHandle(
        handle,
        'read-only',
        stopRouting('ACCESS_REVOKED', body.message, true, 'access-revoked'),
      );
      return;
    case 'NOTE_DELETED':
      stopHandle(handle, 'offline', stopRouting('NOTE_DELETED', body.message, true, 'note-deleted'));
      return;
    case 'UNAUTHORIZED':
      // Тикет невалиден/истёк: сокет уже не жилец, нужен ровно один повтор с
      // новым тикетом; второй такой ERROR — стоп.
      discardSocket(handle, 'unauthorized');
      if (handle.ticketRetryUsed) {
        stopHandle(handle, 'offline', stopRouting('UNAUTHORIZED', body.message, false));
        return;
      }
      handle.ticketRetryUsed = true;
      scheduleReconnect(handle);
      return;
    default:
      if (!body.fatal) return;
      // Дефект кадра сервер может назвать и в `ERROR`-кадре, не дожидаясь
      // закрытия: тогда `1002`/`1009` уже не придут, и без этого отображения
      // `defect` терялся бы на самом информативном пути.
      stopHandle(
        handle,
        body.code === 'SCHEMA_VERSION_UNSUPPORTED' ? 'read-only' : 'offline',
        stopRouting(
          diagnosticCodeOf(body.code),
          body.message,
          body.fatal,
          null,
          defectOfProtocolError(body.code),
        ),
      );
  }
}

/** `defect` для кодов, которые контракт связывает с дефектом кадра. */
function defectOfProtocolError(code: ProtocolErrorBodyCode): RealtimeLastError['defect'] {
  if (code === 'BAD_FRAME' || code === 'UNSUPPORTED_PROTOCOL') return 'malformed-frame';
  if (code === 'MESSAGE_TOO_LARGE') return 'frame-too-large';
  return null;
}

/** `PONG` не пришёл: закрываем как `ping-timeout` и уходим в backoff (AC4). */
function handlePingTimeout(handle: RealtimeHandleImpl): void {
  recordLastError(handle, {
    code: 'PING_TIMEOUT',
    message: 'PONG was not received in time',
    fatal: false,
    defect: null,
  });
  discardSocket(handle, 'ping-timeout');
  scheduleReconnect(handle);
}

/** Сокет закрыт: применяем таблицу AC6 (если закрытие не наше). */
function handleSocketClose(handle: RealtimeHandleImpl, code: number, reason: string): void {
  const socket = handle.socket;
  if (socket === null) return;

  handle.socket = null;
  socket.dispose();
  handle.ping?.stop();
  handle.ping = null;
  handle.awareness?.destroy();
  handle.awareness = null;

  if (handle.terminal) return;
  if (registry.get(handle.key) !== handle) return;
  if (readEpoch(handle) !== handle.epoch) {
    dropStaleHandle(handle);
    return;
  }

  const routing = routeClose({
    code,
    reason,
    lastErrorCode: handle.lastErrorCode,
    ticketRetryUsed: handle.ticketRetryUsed,
  });
  handle.lastErrorCode = null;

  applyCloseRouting(handle, routing);
}

/** Действие по решению таблицы: backoff, один повтор или стоп. */
function applyCloseRouting(handle: RealtimeHandleImpl, routing: RealtimeCloseRouting): void {
  switch (routing.action) {
    case 'reconnect-backoff':
      scheduleReconnect(handle, routing);
      return;
    case 'reconnect-once':
      if (handle.ticketRetryUsed) {
        // Второй `4001`/истёкший тикет: одноразовый повтор уже был.
        stopHandle(handle, 'offline', {
          ...routing,
          action: 'stop',
          status: 'offline',
          recordError: true,
          fatal: false,
        });
        return;
      }
      handle.ticketRetryUsed = true;
      scheduleReconnect(handle, routing);
      return;
    case 'stop':
      stopHandle(handle, routing.status, routing);
      return;
  }
}

/** Планирует попытку по full jitter; таймер — единственный, кто её запустит. */
function scheduleReconnect(
  handle: RealtimeHandleImpl,
  routing: RealtimeCloseRouting | null = null,
): void {
  if (handle.terminal || !handle.wanted) return;
  if (registry.get(handle.key) !== handle) return;

  if (routing !== null && routing.recordError) recordRoutingError(handle, routing);

  if (!handle.options.enabled) {
    setStatus(handle, { status: 'offline', attempt: 0, nextDelayMs: null });
    return;
  }
  if (handle.options.sessionState === 'DEGRADED') {
    setStatus(handle, { status: 'offline', attempt: 0, nextDelayMs: null });
    return;
  }
  if (handle.options.sessionState !== 'AUTHENTICATED') {
    setStatus(handle, { status: 'read-only', attempt: 0, nextDelayMs: null });
    return;
  }
  if (isAppStateSuspended(handle.infra.appState?.currentState ?? null)) {
    // В background переподключение не планируется: пользователь не ждёт (AC8).
    setStatus(handle, { status: 'offline', attempt: 0, nextDelayMs: null });
    return;
  }

  handle.attempt += 1;
  const delay = fullJitterDelayMs(handle.attempt, handle.infra.random);
  setStatus(handle, {
    status: 'reconnecting',
    attempt: handle.attempt,
    nextDelayMs: delay,
  });

  handle.reconnectTimer = handle.infra.timers.setTimeout(() => {
    handle.reconnectTimer = null;
    void connect(handle);
  }, delay);
}

/** Останавливает handle: закрывает сокет, порты уведомляются по таблице. */
function stopHandle(
  handle: RealtimeHandleImpl,
  status: RealtimeStatus['status'],
  routing: RealtimeCloseRouting | null,
): void {
  handle.terminal = true;
  handle.wanted = false;
  clearReconnectTimer(handle);
  discardSocket(handle, 'stopped');

  if (routing !== null && routing.recordError) recordRoutingError(handle, routing);
  setStatus(handle, { status, attempt: 0, nextDelayMs: null });

  const notice: RealtimeNotice | null = routing?.notify ?? null;
  if (notice === 'access-revoked') invokePort(handle, () => handle.options.onAccessRevoked());
  if (notice === 'note-deleted') invokePort(handle, () => handle.options.onNoteDeleted());
}

/** Полное снятие handle: реестр, статус, подписки, сокет, порты AppState. */
function teardown(handle: RealtimeHandleImpl): void {
  handle.terminal = true;
  handle.wanted = false;
  clearReconnectTimer(handle);
  discardSocket(handle, 'closed');

  handle.appStateSubscription?.();
  handle.appStateSubscription = null;

  handle.status.clear();
  if (registry.get(handle.key) === handle) registry.delete(handle.key);
  if (statusStores.get(handle.key) === handle.status) statusStores.delete(handle.key);
}

/** Смена поколения: handle снимается молча — кадры старого epoch не доходят. */
function dropStaleHandle(handle: RealtimeHandleImpl): void {
  if (registry.get(handle.key) === handle) {
    teardown(handle);
    return;
  }
  // Handle уже вне реестра: достаточно закрыть сокет и снять таймеры.
  clearReconnectTimer(handle);
  discardSocket(handle, 'stale-epoch');
  handle.status.clear();
}

/** Снимает все handles не текущего поколения (AC9: «реестр очищается»). */
function purgeStaleEpoch(epoch: number): void {
  for (const handle of registry.values()) {
    if (handle.epoch === epoch) continue;
    teardown(handle);
  }
}

/** Закрывает сокет по нашей инициативе; событие `close` уже не обрабатывается. */
function discardSocket(handle: RealtimeHandleImpl, reason: string): void {
  const socket = handle.socket;
  handle.socket = null;

  handle.ping?.stop();
  handle.ping = null;
  handle.awareness?.destroy();
  handle.awareness = null;

  if (socket === null) return;
  socket.close(CLOSE_CODES.NORMAL, reason);
  socket.dispose();
}

/** Повторная подписка на `AppState`: уход в background закрывает сокет (AC8). */
function subscribeAppState(handle: RealtimeHandleImpl): void {
  const appState = handle.infra.appState;
  if (appState === undefined) return;

  const subscription = appState.addEventListener('change', (state) => {
    if (registry.get(handle.key) !== handle) return;
    if (readEpoch(handle) !== handle.epoch) {
      dropStaleHandle(handle);
      return;
    }
    if (isAppStateSuspended(state)) {
      suspend(handle);
      return;
    }
    if (isAppStateActive(state)) {
      if (handle.terminal || !handle.wanted) return;
      void connect(handle);
    }
  });

  handle.appStateSubscription = () => {
    subscription?.remove?.();
  };
}

/** Background/inactive: сокет закрыт, таймеры сняты, `offline` без повтора. */
function suspend(handle: RealtimeHandleImpl): void {
  clearReconnectTimer(handle);
  discardSocket(handle, 'background');
  handle.attempt = 0;
  setStatus(handle, { status: 'offline', attempt: 0, nextDelayMs: null });
}

/* ------------------------------------------------------------------ */
/* Присутствие — внутренний сигнал (E10-S2)                            */
/* ------------------------------------------------------------------ */

/**
 * Публикует присутствие: кадр `AWARENESS` с маркером текущего состояния.
 *
 * Вызывается дважды по смыслу: сразу после `connected` (ровно один кадр
 * рукопожатия) и на каждое продление локального состояния, которое делает сам
 * `y-protocols` (`outdatedTimeout` = 30 с, продление примерно каждые 15 с). Без
 * продления второй клиент снял бы нас по таймауту на живом сокете.
 *
 * Кадр несёт **только** маркер присутствия, собранный кодеком
 * (`encodeAwareness`): ни контента заметки, ни идентификаторов пользователя
 * внутри нет (AD-39, контракт 1.1.0). Лимит `maxAwarenessBytes` проверяет кодек
 * — и при сборке update, и при сборке кадра, — поэтому второго литерала и
 * второй проверки здесь нет.
 *
 * Присутствие эфемерно: сорвавшаяся отправка не меняет статус соединения и не
 * создаёт повторов. Сокет сам сообщит о себе закрытием, а потерянный
 * awareness-кадр — штатное поведение контракта (`awarenessPersisted: false`).
 */
function publishPresence(handle: RealtimeHandleImpl): void {
  const socket = handle.socket;
  const awareness = handle.awareness;

  if (socket === null || awareness === null) return;

  let frame: Uint8Array;

  try {
    frame = encodeClientFrame({
      frameType: 'AWARENESS',
      payload: encodeAwareness(awareness.native),
    });
  } catch (error) {
    const frameError = error instanceof ProtocolFrameError ? error : null;
    recordLastError(handle, {
      code: frameError === null ? 'BAD_FRAME' : toFrameErrorCode(frameError),
      message: frameError === null ? 'presence could not be encoded' : frameError.message,
      fatal: false,
      defect: null,
    });
    return;
  }

  socket.send(frame);
}

/**
 * Уведомляет подписчиков о числе видимых клиентов (E10-S2, AC4).
 *
 * Единственный источник числа — снимок awareness: `getStates()` без собственного
 * `clientID`. Второй счётчик, вторая карта и второе поле у продукта появиться не
 * могут, потому что их неоткуда взять.
 */
function notifyAwareness(handle: RealtimeHandleImpl, peerCount: number): void {
  for (const listener of Array.from(handle.awarenessListeners)) {
    // Исключение подписчика не имеет права уронить обработчик сокета; причина
    // попадает в диагностику как отказ порта, без контента (AD-39).
    invokePort(handle, () => listener(peerCount));
  }
}

/* ------------------------------------------------------------------ */
/* Локальный апдейт (S4: персист → sendUpdate)                         */
/* ------------------------------------------------------------------ */

/**
 * Кодирует и отправляет локальный Yjs-апдейт.
 *
 * Контентный слой сначала персистит апдейт, затем зовёт этот метод: движок
 * ничего не пишет и не применяет (AD-5, AD-27). Лимит 900 KiB проверяется
 * внутри `encodeSyncUpdate` **до** сборки кадра, поэтому превышение не
 * превращается в кадр и не уходит в сокет: метод возвращает `false`.
 */
function sendLocalUpdate(handle: RealtimeHandleImpl, update: Uint8Array): boolean {
  if (handle.terminal) return false;
  if (registry.get(handle.key) !== handle) return false;
  if (handle.socket === null) return false;
  if (readEpoch(handle) !== handle.epoch) return false;
  if (handle.socket.readyState !== SOCKET_READY_STATE.OPEN) return false;

  let frame: Uint8Array;
  try {
    frame = encodeSyncUpdateFrame(update);
  } catch (error) {
    const frameError = error instanceof ProtocolFrameError ? error : null;
    recordLastError(handle, {
      code: frameError === null ? 'BAD_FRAME' : toFrameErrorCode(frameError),
      message: frameError === null ? 'local update could not be encoded' : frameError.message,
      fatal: false,
      defect: null,
    });
    return false;
  }

  return handle.socket.send(frame);
}

/* ------------------------------------------------------------------ */
/* Статус и диагностика                                                */
/* ------------------------------------------------------------------ */

function setStatus(handle: RealtimeHandleImpl, patch: Partial<RealtimeStatus>): void {
  handle.status.update(patch);
}

interface LastErrorInput {
  readonly code: RealtimeDiagnosticCode;
  readonly message: string;
  readonly fatal: boolean;
  readonly defect: RealtimeLastError['defect'];
}

/** Записывает диагностику в статус; часы — инъектированные (`now`). */
function recordLastError(handle: RealtimeHandleImpl, input: LastErrorInput): void {
  handle.status.update({
    lastError: {
      code: input.code,
      message: input.message,
      fatal: input.fatal,
      defect: input.defect,
      atMs: readNow(handle),
    },
  });
}

function recordRoutingError(handle: RealtimeHandleImpl, routing: RealtimeCloseRouting): void {
  recordLastError(handle, {
    code: routing.code,
    message: routing.message,
    fatal: routing.fatal,
    defect: routing.defect,
  });
}

function recordProtocolFrameError(handle: RealtimeHandleImpl, error: unknown): void {
  const frameError = error instanceof ProtocolFrameError ? error : null;
  recordLastError(handle, {
    code: frameError === null ? 'BAD_FRAME' : toFrameErrorCode(frameError),
    message: frameError === null
      ? error instanceof Error
        ? error.message
        : 'malformed frame'
      : frameError.message,
    fatal: false,
    defect: null,
  });
}

function toFrameErrorCode(error: ProtocolFrameError): RealtimeDiagnosticCode {
  switch (error.code) {
    case 'MESSAGE_TOO_LARGE':
      return 'MESSAGE_TOO_LARGE';
    case 'UNSUPPORTED_PROTOCOL':
      return 'UNSUPPORTED_PROTOCOL';
    case 'BAD_FRAME':
      return 'BAD_FRAME';
  }
}

/** Собирает решение-стоп для случая, пришедшего из `ERROR`-кадра. */
function stopRouting(
  code: RealtimeDiagnosticCode,
  message: string,
  fatal: boolean,
  notify: RealtimeNotice | null = null,
  defect: RealtimeLastError['defect'] = null,
): RealtimeCloseRouting {
  return {
    action: 'stop',
    status: code === 'NOTE_DELETED' ? 'offline' : 'read-only',
    code,
    message,
    defect,
    notify,
    recordError: true,
    fatal,
  };
}

/** Вызов порта: исключение порта не имеет права уронить обработчик сокета. */
function invokePort(handle: RealtimeHandleImpl, action: () => void): void {
  try {
    action();
  } catch (error) {
    recordLastError(handle, {
      code: 'PORT_FAILED',
      message: error instanceof Error ? error.message : 'realtime port threw',
      fatal: false,
      defect: null,
    });
  }
}

/** Текущее поколение; бросающий порт считается «поколение неизвестно». */
function readEpoch(handle: RealtimeHandleImpl): number {
  try {
    return handle.options.getEpoch();
  } catch {
    return -1;
  }
}

/** Момент по инъектированным часам; бросающие часы не ломают диагностику. */
function readNow(handle: RealtimeHandleImpl): number {
  try {
    return handle.infra.now();
  } catch {
    return 0;
  }
}

function clearReconnectTimer(handle: RealtimeHandleImpl): void {
  if (handle.reconnectTimer === null) return;
  handle.infra.timers.clearTimeout(handle.reconnectTimer);
  handle.reconnectTimer = null;
}

/**
 * Публичный API realtime-движка (E3-S3, AD-50).
 *
 * Наружу — только то, что нужно потребителю: открыть/закрыть соединение пары,
 * прочитать и подписать статус, узнать число сокетов и сбросить движок в тестах.
 * Реестр, класс handle, таймеры и разбор кадров остаются внутри: если бы
 * `entities/note` зависел от устройства движка, смена внутренностей ломала бы
 * экран, а не библиотеку.
 *
 * Движок не импортирует контентный слой и хранилище (AC11):
 * контент приходит портами, тикет — провайдером, сессия — двумя полями. Поэтому
 * здесь нет ни `Y.Doc`, ни БД, ни `react-native`.
 */

export {
  closeAllRealtime,
  closeRealtime,
  getRealtimeStatus,
  openRealtime,
  realtimeSocketsCount,
  resetRealtimeForTests,
  subscribeRealtimeStatus,
  type OpenRealtimeInput,
  type RealtimeGenerationMeta,
  type RealtimeHandle,
  type RealtimePorts,
  type RealtimeSessionState,
  type RealtimeTarget,
  type RealtimeUpdateMeta,
} from './engine';

/**
 * Историческое имя подписки из плана стори.
 *
 * План называет функцию `subscribeConnectionStatus`, реализация и остальной
 * код — `subscribeRealtimeStatus`. Оба имени — один и тот же символ, поэтому
 * расхождение в документах не создаёт второго способа подписки.
 */
export { subscribeRealtimeStatus as subscribeConnectionStatus } from './engine';

export {
  INITIAL_REALTIME_STATUS,
  REALTIME_CONNECTION_STATUSES,
  REALTIME_DEFECTS,
  REALTIME_DIAGNOSTIC_CODES,
  type RealtimeConnectionStatus,
  type RealtimeDefect,
  type RealtimeDiagnosticCode,
  type RealtimeLastError,
  type RealtimeStatus,
  type RealtimeStatusListener,
} from './status';

export { REALTIME_BACKOFF_INITIAL_MS, REALTIME_BACKOFF_MAX_MS } from '../../config/realtime';
export { backoffCeilingMs, fullJitterDelayMs } from './backoff';

export {
  isAppStateActive,
  isAppStateSuspended,
  type AppStateChangeListener,
  type AppStateLike,
} from './appState';

export type {
  AwarenessChange,
  AwarenessClientState,
  AwarenessListener,
  AwarenessSnapshot,
} from './awareness';

export {
  parseCloseReason,
  routeClose,
  type RealtimeCloseAction,
  type RealtimeCloseContext,
  type RealtimeCloseRouting,
  type RealtimeNotice,
} from './closeCodes';

export { encodeSyncStep1Frame, encodeSyncUpdateFrame, readIncomingSync } from './handshake';
export type { IncomingSync, RealtimeSyncKind } from './handshake';

export {
  createPingController,
  DEFAULT_REALTIME_TIMERS,
  type PingController,
  type PingControllerOptions,
  type RealtimeTimers,
} from './ping';

export {
  normalizeFrameData,
  openRealtimeSocket,
  SOCKET_READY_STATE,
  type CreateSocket,
  type RealtimeSocket,
  type RealtimeSocketHandlers,
  type WebSocketLike,
} from './socket';

export {
  classifyTicketFailure,
  createApiTicketProvider,
  requestRealtimeTicket,
  StaleTicketError,
  type RealtimeTicketGrant,
  type RealtimeTicketRequest,
  type TicketFailure,
  type TicketFailureAction,
  type TicketProvider,
} from './ticket';

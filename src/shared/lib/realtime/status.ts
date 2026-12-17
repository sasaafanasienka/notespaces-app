/**
 * Модель статуса realtime-соединения и подписка (E3-S3, AC10).
 *
 * Четыре состояния — это ровно четыре разных ответа пользователю, а не четыре
 * оттенка «нет связи»:
 *
 * - `connected` — сокет открыт и клиентский `sync-step-1` уже ушёл: сервер
 *   знает наш state vector, значит живые апдейты поедут;
 * - `reconnecting` — попытка запланирована (есть `nextDelayMs`) или идёт;
 * - `offline` — соединения нет и ждать его не от чего: background, дефект
 *   кадра, исчерпанный одноразовый повтор;
 * - `read-only` — realtime для этой заметки закрыт по решению сервера или
 *   сессии: `4002`, `NOTE_GENERATION_STALE`, `REJECTED`.
 *
 * `lastError` — не лог. Это последняя типизированная диагностика, которую
 * экран имеет право показать: код из контракта (или наш собственный, если код
 * неизвестен/локальный), сообщение, `fatal` и `defect`. Значения тикета, кадров
 * и контента сюда не попадают никогда (AD-39): сообщение берётся из
 * `ERROR`-кадра или из константы движка.
 *
 * Отдельный `action` у закрытия (`stop`/`reconnect`) живёт в `closeCodes.ts`, а
 * не здесь: модель статуса не решает, переподключаться ли, — она только
 * описывает, что видит подписчик.
 */

import type { ProtocolErrorBodyCode } from '../../../protocol/protocolError';

/** Четыре состояния из AC10; больше состояний нет. */
export const REALTIME_CONNECTION_STATUSES = [
  'connected',
  'reconnecting',
  'offline',
  'read-only',
] as const;

export type RealtimeConnectionStatus = (typeof REALTIME_CONNECTION_STATUSES)[number];

/**
 * Дефект, который движок не имеет права спрятать (AC6).
 *
 * `malformed-frame` — сервер прислал `1002`, `frame-too-large` — `1009`. Оба
 * означают расхождение с контрактом, а не сетевой сбой: переподключение
 * повторило бы ту же ошибку, поэтому такие коды останавливают движок.
 */
export const REALTIME_DEFECTS = ['malformed-frame', 'frame-too-large'] as const;

export type RealtimeDefect = (typeof REALTIME_DEFECTS)[number];

/**
 * Диагностические коды движка.
 *
 * База — десять кодов `ProtocolError` контракта плюс `UNSUPPORTED` для
 * неизвестного значения (AD-38). Локальные коды описывают то, чего сервер не
 * присылает: неизвестный код закрытия, сработавший таймаут `PONG`, отказ тикета,
 * неожиданный кадр и падение порта.
 */
export const REALTIME_DIAGNOSTIC_CODES = [
  'BAD_FRAME',
  'UNSUPPORTED_PROTOCOL',
  'UPGRADE_REQUIRED',
  'SCHEMA_VERSION_UNSUPPORTED',
  'DOCUMENT_SCHEMA_INVALID',
  'UNAUTHORIZED',
  'ACCESS_REVOKED',
  'NOTE_DELETED',
  'NOTE_GENERATION_STALE',
  'NOTE_NOT_READY',
  'LEASE_BUSY',
  'LEASE_NOT_HELD',
  'LEASE_EXPIRED',
  'LEASE_RELEASED',
  'LEASE_STALE_FENCE',
  'SAVED_REVISION_CONFLICT',
  'IDEMPOTENCY_KEY_REUSED',
  'WRITE_REQUIRES_SAVE',
  'MESSAGE_TOO_LARGE',
  'INTERNAL_ERROR',
  'UNSUPPORTED',
  'UNKNOWN_CLOSE_CODE',
  'NETWORK_CLOSED',
  'PING_TIMEOUT',
  'TICKET_FAILED',
  'SOCKET_FAILED',
  'PORT_FAILED',
  'UNEXPECTED_SYNC_STEP_1',
  // Коды закрытия, которые видны только в маршрутизации (`closeCodes.ts`):
  // они не приходят в `ERROR`-кадре, но нужны как имя решения.
  'NORMAL_CLOSE',
  'TRY_AGAIN_LATER',
  'TICKET_ALREADY_CONSUMED',
] as const;

export type RealtimeDiagnosticCode = (typeof REALTIME_DIAGNOSTIC_CODES)[number];

/** Последняя диагностика; `atMs` — момент по инъектированным часам (`now`). */
export interface RealtimeLastError {
  readonly code: RealtimeDiagnosticCode;
  readonly message: string;
  readonly fatal: boolean;
  readonly defect: RealtimeDefect | null;
  /** Момент по часам движка; нужен диагностике и детерминированным тестам. */
  readonly atMs: number;
}

/** Снимок статуса, который получает подписчик (AC10). */
export interface RealtimeStatus {
  readonly status: RealtimeConnectionStatus;
  /** Код из контракта, `UNSUPPORTED` или локальный; `null` — ошибок не было. */
  readonly lastError: RealtimeLastError | null;
  /** Номер запланированной попытки переподключения; `0` — переподключения нет. */
  readonly attempt: number;
  /** Задержка до следующей попытки по часам движка; `null` — попытка не ждёт. */
  readonly nextDelayMs: number | null;
}

/** Статус до первого соединения: сокета нет, ждать нечего. */
export const INITIAL_REALTIME_STATUS: RealtimeStatus = {
  status: 'offline',
  lastError: null,
  attempt: 0,
  nextDelayMs: null,
};

/**
 * Источник статуса для одной пары `(userId, noteId)`.
 *
 * Хранилище живёт дольше конкретного сокета: `getRealtimeStatus` отдаёт
 * последний снимок, а подписка переживает переподключение — иначе экран терял
 * бы индикатор ровно в тот момент, когда он нужнее. При закрытии движка
 * `clear()` снимает слушателей (`listenerCount` → 0), но объект остаётся
 * рабочим: у вызывающего может быть его ссылка.
 */
export interface RealtimeStatusStore {
  get(): RealtimeStatus;
  /** Мержит поля и уведомляет подписчиков только при реальном изменении. */
  update(patch: Partial<RealtimeStatus>): void;
  /** Подписка; возвращённая функция идемпотентна (AC9). */
  subscribe(listener: RealtimeStatusListener): () => void;
  /** Снимает всех слушателей (закрытие сокета, смена `epoch`, тесты). */
  clear(): void;
  readonly listenerCount: number;
}

export type RealtimeStatusListener = (status: RealtimeStatus) => void;

/** Создаёт независимое хранилище статуса; по умолчанию — стартовый снимок. */
export function createStatusStore(
  initial: RealtimeStatus = INITIAL_REALTIME_STATUS,
): RealtimeStatusStore {
  let current = initial;
  const listeners = new Set<RealtimeStatusListener>();

  return {
    get: () => current,

    update(patch) {
      const next: RealtimeStatus = { ...current, ...patch };
      if (sameStatus(current, next)) return;
      current = next;
      // Копия обязательна: слушатель имеет право отписаться (или подписаться)
      // прямо в обработчике, и живой обход `Set` пропустил бы соседей.
      for (const listener of Array.from(listeners)) listener(current);
    },

    subscribe(listener) {
      let active = true;
      listeners.add(listener);

      return () => {
        // Двойной `unsubscribe` не бросает и не снимает чужого слушателя (AC9):
        // второй вызов видит `active = false` и ничего не делает.
        if (!active) return;
        active = false;
        listeners.delete(listener);
      };
    },

    clear() {
      listeners.clear();
    },

    get listenerCount() {
      return listeners.size;
    },
  };
}

/**
 * Сравнение снимков по значению.
 *
 * Без него `update({ attempt: 0 })` на каждом кадре будил бы подписчиков и
 * перерисовывал индикатор на каждый `PONG`. Сравниваются все четыре поля,
 * включая `lastError`: `atMs` делает две одинаковые ошибки разными событиями,
 * и это правильно — пользователю важно «когда», а тесту — «сколько раз».
 */
export function sameStatus(left: RealtimeStatus, right: RealtimeStatus): boolean {
  return (
    left.status === right.status &&
    left.attempt === right.attempt &&
    left.nextDelayMs === right.nextDelayMs &&
    sameLastError(left.lastError, right.lastError)
  );
}

/** Сравнение диагностики (все поля, включая момент). */
export function sameLastError(
  left: RealtimeLastError | null,
  right: RealtimeLastError | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.code === right.code &&
    left.message === right.message &&
    left.fatal === right.fatal &&
    left.defect === right.defect &&
    left.atMs === right.atMs
  );
}

/**
 * Приводит произвольный код из контракта/будущего расширения к нашему набору.
 *
 * Неизвестный код не подменяется известным (AD-38): он остаётся `UNSUPPORTED`,
 * и это видно подписчику, а не растворяется в «INTERNAL_ERROR».
 */
export function toDiagnosticCode(code: string): RealtimeDiagnosticCode {
  return (REALTIME_DIAGNOSTIC_CODES as readonly string[]).includes(code)
    ? (code as RealtimeDiagnosticCode)
    : 'UNSUPPORTED';
}

/** Код из `ProtocolError` остаётся собой: множество шире нашего на одно значение. */
export function diagnosticCodeOf(code: ProtocolErrorBodyCode): RealtimeDiagnosticCode {
  return toDiagnosticCode(code);
}

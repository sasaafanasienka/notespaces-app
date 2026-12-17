/**
 * Таблица кодов закрытия контракта (E3-S3, AC6).
 *
 * Маршрутизация вынесена из движка отдельным чистым модулем, потому что это
 * ровно тот код, где ошибка стоит дороже всего: «на всякий случай
 * переподключимся» на `1002`/`1009` означает бесконечный цикл на собственном
 * дефекте, а «не переподключимся» на `1011` — мёртвый экран после падения
 * актора. Поэтому каждая строка таблицы — функция с тестом, а не ветка внутри
 * обработчика сокета.
 *
 * Числа берутся из `src/protocol/closeCodes.ts` (единственный источник,
 * AD-42/AD-15) и не дублируются литералами.
 *
 * Особый случай — `1008`. Это один код на четыре разных смысла контракта
 * («невалидный/истёкший тикет, доступ отозван или заметка удалена»).
 * Различаются они причиной закрытия или кодом последнего `ERROR`-кадра:
 *
 * - `ACCESS_REVOKED` → барьер AD-32: закрыть, запретить записи, не
 *   переподключаться;
 * - `NOTE_DELETED` → стоп;
 * - `NOTE_GENERATION_STALE` → `read-only`, без переподключений;
 * - `UNAUTHORIZED` или причина `ticket-expired` → тикет истёк/невалиден: ровно
 *   один повтор с новым тикетом (AD-33), второй такой же — стоп;
 * - причина ничего не подтверждает → `UNKNOWN_CLOSE_CODE` и стоп. Догадка
 *   «наверное, тикет» здесь запрещена: она превратила бы отозванный доступ в
 *   бессмысленный повтор.
 */

import { CLOSE_CODES } from '../../../protocol/closeCodes';
import type { ProtocolErrorBodyCode } from '../../../protocol/protocolError';

import type {
  RealtimeConnectionStatus,
  RealtimeDefect,
  RealtimeDiagnosticCode,
} from './status';

/** Что движок обязан сообщить в порт, если закрытие этого требует. */
export type RealtimeNotice = 'access-revoked' | 'note-deleted';

/** Действия движка по закрытию: повтор с backoff, один повтор, стоп. */
export type RealtimeCloseAction = 'reconnect-backoff' | 'reconnect-once' | 'stop';

/** Решение по одному закрытию. */
export interface RealtimeCloseRouting {
  readonly action: RealtimeCloseAction;
  /** Статус, который увидит подписчик (`reconnecting` для повторов). */
  readonly status: RealtimeConnectionStatus;
  /** Код диагностики; для сетевых повторов — контрактный или локальный. */
  readonly code: RealtimeDiagnosticCode;
  readonly message: string;
  /** `malformed-frame`/`frame-too-large` для `1002`/`1009`, иначе `null`. */
  readonly defect: RealtimeDefect | null;
  /** Порт, который надо позвать при стопе; обычно `null`. */
  readonly notify: RealtimeNotice | null;
  /** Нужно ли записывать `lastError` (шумные переподключения — нет). */
  readonly recordError: boolean;
  /** `fatal` для `lastError`; `true` — ошибка не лечится переподключением. */
  readonly fatal: boolean;
}

/** Контекст закрытия: код, причина, последний `ERROR` и история повтора. */
export interface RealtimeCloseContext {
  readonly code: number;
  readonly reason: string;
  /** Код последнего `ERROR`-кадра этого сокета; `null` — кадров не было. */
  readonly lastErrorCode: ProtocolErrorBodyCode | null;
  /** Был ли уже одиночный повтор «с новым тикетом» на этом соединении. */
  readonly ticketRetryUsed: boolean;
}

/** Причины закрытия, которые контракт/сервер используют вместо кода `ERROR`. */
const REASON_ACCESS_REVOKED = 'ACCESS_REVOKED';
const REASON_NOTE_DELETED = 'NOTE_DELETED';
const REASON_GENERATION_STALE = 'NOTE_GENERATION_STALE';
const REASON_UNAUTHORIZED = 'UNAUTHORIZED';
const REASON_TICKET_EXPIRED = 'TICKET-EXPIRED';

/**
 * Локальные коды закрытия WebSocket, которых нет в контракте.
 *
 * `1006` — abnormal closure: именно так браузер/RN сообщает «связь оборвалась»
 * (авиарежим, потеря сети). `1005` — «код не пришёл», `1001` — «ухожу»,
 * `1015` — провал TLS. Это транспортные события, а не присланные сервером
 * решения, поэтому они не могут означать «остановись»: без переподключения
 * заметка навсегда осталась бы `offline` после возврата сети.
 */
const LOCAL_GOING_AWAY = 1001;
const LOCAL_NO_STATUS = 1005;
const LOCAL_ABNORMAL_CLOSURE = 1006;
const LOCAL_TLS_FAILURE = 1015;

/**
 * Разбирает строку причины закрытия в код контракта или `'ticket-expired'`.
 *
 * Сравнение терпимое к форме: берутся начальные `A-Z_`/`A-Z-`, регистр не важен,
 * хвост после `:`/пробела отбрасывается — сервер может дописать текст, но
 * смысл причины от этого не меняется. Всё остальное — `null` («не подтверждает
 * ничего»).
 */
export function parseCloseReason(
  reason: string,
): ProtocolErrorBodyCode | 'ticket-expired' | null {
  const trimmed = reason.trim();
  if (trimmed.length === 0) return null;

  const match = /^([A-Za-z][A-Za-z_-]*)/.exec(trimmed);
  if (match === null) return null;

  const token = (match[1] ?? '').toUpperCase();
  switch (token) {
    case REASON_ACCESS_REVOKED:
      return 'ACCESS_REVOKED';
    case REASON_NOTE_DELETED:
      return 'NOTE_DELETED';
    case REASON_GENERATION_STALE:
      return 'NOTE_GENERATION_STALE';
    case REASON_UNAUTHORIZED:
      return 'UNAUTHORIZED';
    case REASON_TICKET_EXPIRED:
      return 'ticket-expired';
    default:
      return null;
  }
}

/**
 * Применяет таблицу AC6 к одному закрытию.
 *
 * `lastErrorCode` важнее причины: если сервер успел прислать `ERROR` с
 * `ACCESS_REVOKED`, а затем `1008` с пустой причиной, смысл уже известен.
 * Причина используется, когда кода нет или он не про доступ/удаление/поколение.
 */
export function routeClose(context: RealtimeCloseContext): RealtimeCloseRouting {
  const { code, reason, lastErrorCode, ticketRetryUsed } = context;

  switch (code) {
    case CLOSE_CODES.NORMAL:
      return reconnect('NORMAL_CLOSE');

    case LOCAL_GOING_AWAY:
    case LOCAL_NO_STATUS:
    case LOCAL_ABNORMAL_CLOSURE:
    case LOCAL_TLS_FAILURE:
      // Сеть оборвалась или узел ушёл: серверного решения здесь нет, и
      // единственное правильное поведение — backoff с новым тикетом (AD-33).
      return reconnect('NETWORK_CLOSED');

    case CLOSE_CODES.PROTOCOL_ERROR:
      // Битый кадр — расхождение с контрактом, а не сбой сети. Повтор
      // воспроизвёл бы тот же кадр, поэтому стоп и видимый дефект.
      return stop('offline', 'BAD_FRAME', 'malformed frame (close code 1002)', {
        defect: 'malformed-frame',
        fatal: true,
      });

    case CLOSE_CODES.MESSAGE_TOO_BIG:
      return stop('offline', 'MESSAGE_TOO_LARGE', 'frame exceeds the limit (close code 1009)', {
        defect: 'frame-too-large',
        fatal: true,
      });

    case CLOSE_CODES.INTERNAL_ERROR:
      return reconnect('INTERNAL_ERROR');

    case CLOSE_CODES.TRY_AGAIN_LATER:
      return reconnect('TRY_AGAIN_LATER');

    case CLOSE_CODES.TICKET_ALREADY_CONSUMED:
      // Тикет одноразовый: первый такой код — повод взять новый тикет ровно
      // один раз. Второй подряд означает, что дело не в тикете.
      return ticketRetryUsed
        ? stop('offline', 'TICKET_ALREADY_CONSUMED', 'ticket already consumed (close code 4001)', {
            fatal: false,
          })
        : reconnectOnce('TICKET_ALREADY_CONSUMED');

    case CLOSE_CODES.SCHEMA_VERSION_UNSUPPORTED:
      return stop(
        'read-only',
        'SCHEMA_VERSION_UNSUPPORTED',
        'content schema version is unsupported (close code 4002)',
        { fatal: false },
      );

    case CLOSE_CODES.UPGRADE_REQUIRED:
      // Retired/unsupported protocol или upgrade (AD-59): терминально и
      // неретраибельно, не lease-ошибка. Повтор не поможет — нужна новая сборка.
      return stop(
        'offline',
        'UPGRADE_REQUIRED',
        'protocol or client upgrade required (close code 4003)',
        { fatal: true },
      );

    case CLOSE_CODES.POLICY_VIOLATION:
      return routePolicyViolation(reason, lastErrorCode, ticketRetryUsed);

    default:
      return stop(
        'offline',
        'UNKNOWN_CLOSE_CODE',
        `unknown close code ${String(code)}`,
        { fatal: false },
      );
  }
}

/**
 * `1008`: четыре смысла, различаемых причиной и последним `ERROR`.
 *
 * Приоритет — у кода `ERROR`: он типизирован контрактом. Причина проверяется
 * только если кода нет; «пустая причина» — не повод угадывать.
 */
function routePolicyViolation(
  reason: string,
  lastErrorCode: ProtocolErrorBodyCode | null,
  ticketRetryUsed: boolean,
): RealtimeCloseRouting {
  const fromReason = parseCloseReason(reason);
  const ticketExpired = lastErrorCode === 'UNAUTHORIZED' || fromReason === 'ticket-expired';
  const effective = lastErrorCode ?? fromReason;

  switch (effective) {
    case 'ACCESS_REVOKED':
      return stop('read-only', 'ACCESS_REVOKED', 'access to the note was revoked', {
        fatal: true,
        notify: 'access-revoked',
      });

    case 'NOTE_DELETED':
      return stop('offline', 'NOTE_DELETED', 'the note was deleted', {
        fatal: true,
        notify: 'note-deleted',
      });

    case 'NOTE_GENERATION_STALE':
      return stop(
        'read-only',
        'NOTE_GENERATION_STALE',
        'note generation is stale; reconnect is not allowed',
        { fatal: false },
      );

    case 'UNAUTHORIZED':
      return ticketRetryUsed
        ? stop('offline', 'UNAUTHORIZED', 'ticket is expired or invalid (repeated)', {
            fatal: false,
          })
        : reconnectOnce('UNAUTHORIZED');

    default:
      if (ticketExpired) {
        return ticketRetryUsed
          ? stop('offline', 'UNAUTHORIZED', 'ticket is expired or invalid (repeated)', {
              fatal: false,
            })
          : reconnectOnce('UNAUTHORIZED');
      }
      return stop(
        'offline',
        'UNKNOWN_CLOSE_CODE',
        'close code 1008 without a recognised reason',
        { fatal: false },
      );
  }
}

function reconnect(code: RealtimeDiagnosticCode): RealtimeCloseRouting {
  return {
    action: 'reconnect-backoff',
    status: 'reconnecting',
    code,
    message: '',
    defect: null,
    notify: null,
    recordError: false,
    fatal: false,
  };
}

function reconnectOnce(code: RealtimeDiagnosticCode): RealtimeCloseRouting {
  return {
    action: 'reconnect-once',
    status: 'reconnecting',
    code,
    message: '',
    defect: null,
    notify: null,
    recordError: false,
    fatal: false,
  };
}

interface StopOptions {
  readonly fatal: boolean;
  readonly defect?: RealtimeDefect;
  readonly notify?: RealtimeNotice;
}

function stop(
  status: RealtimeConnectionStatus,
  code: RealtimeDiagnosticCode,
  message: string,
  options: StopOptions,
): RealtimeCloseRouting {
  return {
    action: 'stop',
    status,
    code,
    message,
    defect: options.defect ?? null,
    notify: options.notify ?? null,
    recordError: true,
    fatal: options.fatal,
  };
}

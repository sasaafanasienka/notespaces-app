/**
 * Наблюдения таблицы кодов закрытия (E3-S7, AC4; AD-33).
 *
 * Один источник сценариев для двух тестов: `realtime/__tests__/closeCodeTable.test.ts`
 * (AC4 — таблица целиком) и `src/test/convergence/convergence.test.ts` (AC8 —
 * числа повторов и POST'ов тикетов печатаются командой из стори). Копия
 * двенадцати сценариев в двух файлах разошлась бы в ожиданиях, поэтому данные и
 * прогон живут здесь, а тесты только проверяют наблюдаемое.
 *
 * Наблюдается ровно то, что видно снаружи движка: число созданных `WebSocket`,
 * число POST'ов тикета, задержка запланированного повтора, финальный статус,
 * типизированный код и уведомления портов. Внутренние решения (`routeClose`) уже
 * покрыты S3; здесь проверяется их исполнение.
 */

import type {
  RealtimeConnectionStatus,
  RealtimeDefect,
} from '../../shared/lib/realtime/status';
import {
  createHarness,
  type FakeTickets,
  type Harness,
} from '../../shared/lib/realtime/__tests__/harness';
import type { FakeWebSocket } from '../webSocket';

/** Наблюдаемый результат одного кода закрытия. */
export interface CloseCodeObservation {
  readonly label: string;
  readonly code: number;
  readonly sockets: number;
  readonly ticketPosts: number;
  /** Задержка запланированного повтора, мс; `null` — повтора нет. */
  readonly retryDelayMs: number | null;
  readonly status: RealtimeConnectionStatus;
  readonly errorCode: string | null;
  /** Видимый дефект: `malformed-frame` (1002) / `frame-too-large` (1009). */
  readonly defect: RealtimeDefect | null;
  readonly accessRevoked: number;
  readonly noteDeleted: number;
  /** Различаются ли URL тикетов в повторах; `null` — повтор не потребовался. */
  readonly retryTicketsDistinct: boolean | null;
}

/** Второе закрытие после повтора — проверка «ровно один повтор». */
export interface RetryClose {
  readonly code: number;
  readonly reason?: string;
}

/** Сценарий одного кода: что делает сервер и что обязано наблюдаться. */
export interface CloseCodeCase {
  readonly label: string;
  readonly code: number;
  /** Что делает сервер, чтобы закрыть соединение (или прислать `ERROR`). */
  readonly trigger: (harness: Harness, socket: FakeWebSocket) => void;
  /** Запустить один запланированный повтор и создать второе соединение. */
  readonly retry: boolean;
  /** Закрыть и второе соединение — проверка «ровно один повтор». */
  readonly closeRetry?: RetryClose;
  readonly expected: {
    readonly sockets: number;
    readonly ticketPosts: number;
    readonly status: RealtimeConnectionStatus;
    readonly errorCode: string | null;
    readonly defect?: RealtimeDefect;
    readonly accessRevoked?: number;
    readonly noteDeleted?: number;
  };
}

const TICKET_EXPIRED: RetryClose = { code: 1008, reason: 'ticket-expired' };
const TICKET_CONSUMED: RetryClose = { code: 4001, reason: 'ticket already consumed' };

/** Двенадцать строк таблицы: каждый код контракта и одно неизвестное значение. */
export const CLOSE_CODE_CASES: readonly CloseCodeCase[] = [
  {
    label: '1000 normal close',
    code: 1000,
    trigger: (harness, socket) => {
      harness.server.close(socket, 1000, 'normal');
    },
    retry: true,
    expected: {
      sockets: 2,
      ticketPosts: 2,
      status: 'reconnecting',
      errorCode: null,
    },
  },
  {
    label: '1002 protocol error',
    code: 1002,
    trigger: (harness, socket) => {
      harness.server.close(socket, 1002, 'bad frame');
    },
    retry: false,
    expected: {
      sockets: 1,
      ticketPosts: 1,
      status: 'offline',
      errorCode: 'BAD_FRAME',
      defect: 'malformed-frame',
    },
  },
  {
    label: '1009 message too big',
    code: 1009,
    trigger: (harness, socket) => {
      harness.server.close(socket, 1009, 'frame too large');
    },
    retry: false,
    expected: {
      sockets: 1,
      ticketPosts: 1,
      status: 'offline',
      errorCode: 'MESSAGE_TOO_LARGE',
      defect: 'frame-too-large',
    },
  },
  {
    label: '1008 access revoked',
    code: 1008,
    trigger: (harness, socket) => {
      harness.server.sendError(socket, {
        code: 'ACCESS_REVOKED',
        message: 'access to the note was revoked',
        fatal: true,
      });
    },
    retry: false,
    expected: {
      sockets: 1,
      ticketPosts: 1,
      status: 'read-only',
      errorCode: 'ACCESS_REVOKED',
      accessRevoked: 1,
    },
  },
  {
    label: '1008 note deleted',
    code: 1008,
    trigger: (harness, socket) => {
      harness.server.sendError(socket, {
        code: 'NOTE_DELETED',
        message: 'the note was deleted',
        fatal: true,
      });
    },
    retry: false,
    expected: {
      sockets: 1,
      ticketPosts: 1,
      status: 'offline',
      errorCode: 'NOTE_DELETED',
      noteDeleted: 1,
    },
  },
  {
    label: '1008 note generation stale',
    code: 1008,
    trigger: (harness, socket) => {
      harness.server.close(socket, 1008, 'NOTE_GENERATION_STALE');
    },
    retry: false,
    expected: {
      sockets: 1,
      ticketPosts: 1,
      status: 'read-only',
      errorCode: 'NOTE_GENERATION_STALE',
    },
  },
  {
    label: '1008 expired ticket',
    code: 1008,
    trigger: (harness, socket) => {
      harness.server.close(socket, 1008, 'ticket-expired');
    },
    retry: true,
    closeRetry: TICKET_EXPIRED,
    expected: {
      sockets: 2,
      ticketPosts: 2,
      status: 'offline',
      errorCode: 'UNAUTHORIZED',
    },
  },
  {
    label: '1011 internal error',
    code: 1011,
    trigger: (harness, socket) => {
      harness.server.close(socket, 1011, 'actor crashed');
    },
    retry: true,
    expected: {
      sockets: 2,
      ticketPosts: 2,
      status: 'reconnecting',
      errorCode: null,
    },
  },
  {
    label: '1013 try again later',
    code: 1013,
    trigger: (harness, socket) => {
      harness.server.close(socket, 1013, 'overloaded');
    },
    retry: true,
    expected: {
      sockets: 2,
      ticketPosts: 2,
      status: 'reconnecting',
      errorCode: null,
    },
  },
  {
    label: '4001 ticket already consumed',
    code: 4001,
    trigger: (harness, socket) => {
      harness.server.close(socket, 4001, 'ticket already consumed');
    },
    retry: true,
    closeRetry: TICKET_CONSUMED,
    expected: {
      sockets: 2,
      ticketPosts: 2,
      status: 'offline',
      errorCode: 'TICKET_ALREADY_CONSUMED',
    },
  },
  {
    label: '4002 schema version unsupported',
    code: 4002,
    trigger: (harness, socket) => {
      harness.server.close(socket, 4002, 'schema');
    },
    retry: false,
    expected: {
      sockets: 1,
      ticketPosts: 1,
      status: 'read-only',
      errorCode: 'SCHEMA_VERSION_UNSUPPORTED',
    },
  },
  {
    label: 'unknown close code 4999',
    code: 4999,
    trigger: (harness, socket) => {
      harness.server.close(socket, 4999, 'who knows');
    },
    retry: false,
    expected: {
      sockets: 1,
      ticketPosts: 1,
      status: 'offline',
      errorCode: 'UNKNOWN_CLOSE_CODE',
    },
  },
];

/** Ожидаемая часть наблюдения — то, что тест передаёт в `toMatchObject`. */
export function expectedObservation(spec: CloseCodeCase): {
  sockets: number;
  ticketPosts: number;
  status: RealtimeConnectionStatus;
  errorCode: string | null;
  defect: RealtimeDefect | null;
} {
  return {
    sockets: spec.expected.sockets,
    ticketPosts: spec.expected.ticketPosts,
    status: spec.expected.status,
    errorCode: spec.expected.errorCode,
    defect: spec.expected.defect ?? null,
  };
}

/** Прогоняет один сценарий и возвращает наблюдаемое, а не ожидаемое. */
export async function observeCloseCode(spec: CloseCodeCase): Promise<CloseCodeObservation> {
  const harness = createHarness({ random: () => 1 });

  try {
    const handle = await harness.openAndConnect();
    const first = harness.sockets[0] as FakeWebSocket;

    spec.trigger(harness, first);
    await harness.flush();

    let retryDelayMs: number | null = null;

    if (spec.retry) {
      // Единственный запланированный таймер — повтор; PING остановлен закрытием.
      retryDelayMs = harness.timers.runNext();

      if (retryDelayMs === null) {
        throw new Error(`${spec.label}: a retry must be scheduled`);
      }

      await harness.flush();

      if (spec.closeRetry !== undefined) {
        const retrySocket = harness.sockets[1] as FakeWebSocket | undefined;

        if (retrySocket === undefined) {
          throw new Error(`${spec.label}: a retry must create a second socket`);
        }

        harness.server.close(
          retrySocket,
          spec.closeRetry.code,
          spec.closeRetry.reason ?? '',
        );
        await harness.flush();
      }
    }

    const tickets = harness.tickets as FakeTickets;
    const status = handle.getStatus();

    return {
      label: spec.label,
      code: spec.code,
      sockets: harness.sockets.length,
      ticketPosts: tickets.calls,
      retryDelayMs,
      status: status.status,
      errorCode: status.lastError?.code ?? null,
      defect: status.lastError?.defect ?? null,
      accessRevoked: harness.accessRevoked.count,
      noteDeleted: harness.noteDeleted.count,
      retryTicketsDistinct:
        tickets.urls.length > 1 ? new Set(tickets.urls).size === tickets.urls.length : null,
    };
  } finally {
    harness.destroy();
  }
}

/** Строка `[S3.2]` для `measurements.md` § S3.2: код → наблюдение. */
export function closeCodeSummaryLine(
  observations: readonly CloseCodeObservation[],
): string {
  return `[S3.2] codes ${JSON.stringify(observations)}`;
}

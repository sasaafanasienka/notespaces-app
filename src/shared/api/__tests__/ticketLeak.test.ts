import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  API_ORIGIN,
  REALTIME_ORIGIN,
  REALTIME_PING_INTERVAL_MS,
  REALTIME_PING_TIMEOUT_MS,
  REALTIME_TICKET_LENGTH,
} from '@/shared/config';
import { createHarness } from '@/shared/lib/realtime/__tests__/harness';
import type { RealtimeStatus, TicketProvider } from '@/shared/lib/realtime';
import { createApiClient } from '../client';
import { ApiError } from '../errors';
import { REDACTED_TICKET, redactTicket, redactTicketUrl, TICKET_PATTERN } from '../redaction';
import { FakeTransport, type FakeStep } from './fakeTransport';

/**
 * Сводный ticket-redaction по всем путям ошибок (E3-S7, AC5; AD-39).
 *
 * S2 доказал redaction на путях POST'а тикета. Здесь проверяется весь набор
 * путей, где тикет вообще мог бы оказаться в тексте: HTTP-отказы (404/409/429/
 * 503/сеть/invalid-response) и realtime-пути, на которые тикет попадает только
 * через URL сокета (4001, 1008, ping-timeout, MESSAGE_TOO_LARGE).
 *
 * Тест «чёрный ящик»: он не смотрит, где вызван `redactTicket`, — он перехватывает
 * `console.*` и собирает все тексты, которые путь произвёл (сообщение ошибки,
 * статус движка, URL сокета). Если хоть один путь забудет redaction, здесь
 * появится `ticket=<43>` или само 43-символьное значение — и тест упадёт.
 *
 * Разрешённые поля обязаны остаться: `noteId`, `traceId`, `code` и длина тикета —
 * именно ими пользуется диагностика (AD-39). Контрольный тест в конце доказывает,
 * что проверка вообще способна поймать утечку: неredacted URL тикет содержит.
 */

const NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const TRACE_ID = 'trace-0001';

/** Два разных значения ровно контрактной длины (43 символа base64url). */
const TICKET_A = `${'A'.repeat(REALTIME_TICKET_LENGTH - 1)}a`;
const TICKET_B = `${'B'.repeat(REALTIME_TICKET_LENGTH - 1)}b`;

const SOCKET_BASE = `${REALTIME_ORIGIN}/notes/${NOTE_ID}`;
const SOCKET_URL_A = `${SOCKET_BASE}?ticket=${TICKET_A}`;
const SOCKET_URL_B = `${SOCKET_BASE}?ticket=${TICKET_B}`;

const CONSOLE_LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** Всё, что тест успел сказать в консоль: строки, как их увидел бы лог. */
const logged: string[] = [];

function captureConsole(): void {
  for (const level of CONSOLE_LEVELS) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      for (const arg of args) {
        logged.push(typeof arg === 'string' ? arg : JSON.stringify(arg));
      }
    });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  logged.length = 0;
});

function problemBody(code: string, status: number): string {
  return JSON.stringify({
    type: 'https://notespaces.example/problems/realtime-ticket',
    title: 'Request failed',
    status,
    code,
    traceId: TRACE_ID,
  });
}

function makeClient(steps: readonly FakeStep[]): ReturnType<typeof createApiClient> {
  return createApiClient({
    transport: new FakeTransport(steps),
    apiOrigin: API_ORIGIN,
    getAccessToken: () => 'access-1',
    now: () => Date.now(),
  });
}

/** Тикет-провайдер, выдающий заранее объявленные URL (разные в повторах). */
function scriptedTickets(urls: readonly string[]): TicketProvider {
  let index = 0;

  return {
    async request() {
      const socketUrl = urls[Math.min(index, urls.length - 1)] as string;
      index += 1;

      return { socketUrl, noteGeneration: 1 };
    },
  };
}

/** Что путь ошибки реально произвёл: только то, что могло бы утечь. */
interface PathArtifacts {
  readonly label: string;
  readonly noteId: string;
  readonly code: string;
  readonly traceId: string | null;
  /** Все тексты пути (сообщения, статус); тикета в них быть не должно. */
  readonly messages: readonly string[];
  /** URL сокета, если путь его использовал: контроль того, что тикет был. */
  readonly socketUrl: string | null;
}

async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }

  throw new Error('expected the operation to fail');
}

/** HTTP-путь: тикет в теле ответа есть, но в ошибку попасть не должен. */
async function observeApiPath(label: string, step: FakeStep): Promise<PathArtifacts> {
  const client = makeClient([step]);
  const error = await captureError(client.createRealtimeTicket({ noteId: NOTE_ID }));

  const traceId = error.traceId;

  return {
    label,
    noteId: NOTE_ID,
    code: error.code ?? error.kind,
    // Пустая строка — «traceId нет»: в диагностике это `-`, а не пустое поле.
    traceId: traceId !== undefined && traceId.length > 0 ? traceId : null,
    messages: [error.message, error.stack ?? '', String(error.code ?? ''), error.kind],
    socketUrl: null,
  };
}

/** Путь realtime: тикет живёт только в URL сокета, который выдал провайдер. */
async function observeRealtimePath(
  kind: '4001' | '1008' | 'ping-timeout' | 'message-too-large',
): Promise<{ artifacts: PathArtifacts; status: RealtimeStatus }> {
  const harness =
    kind === 'ping-timeout'
      ? createHarness({
          autoPong: false,
          ticketProvider: scriptedTickets([SOCKET_URL_A, SOCKET_URL_B]),
        })
      : createHarness({ ticketProvider: scriptedTickets([SOCKET_URL_A, SOCKET_URL_B]) });

  try {
    const handle = await harness.openAndConnect();

    if (kind === '4001') {
      harness.server.close(harness.sockets[0]!, 4001, 'ticket already consumed');
      await harness.flush();
      harness.timers.runNext();
      await harness.flush();
      // Одноразовый повтор уже был: второй `4001` останавливает движок и
      // оставляет типизированный код в статусе.
      const retrySocket = harness.sockets[1];

      if (retrySocket === undefined) {
        throw new Error('4001 must create a retry socket');
      }

      harness.server.close(retrySocket, 4001, 'ticket already consumed');
      await harness.flush();
    } else if (kind === '1008') {
      harness.server.sendError(harness.sockets[0]!, {
        code: 'ACCESS_REVOKED',
        message: 'access to the note was revoked',
        fatal: true,
      });
      await harness.flush();
    } else if (kind === 'ping-timeout') {
      harness.timers.runDelay(REALTIME_PING_INTERVAL_MS);
      harness.timers.runDelay(REALTIME_PING_TIMEOUT_MS);
      await harness.flush();
    } else {
      // S1: локальный SYNC-апдейт больше не отправляется; размерный дефект
      // приходит как типизированный `ERROR`-кадр сервера.
      harness.server.sendError(harness.sockets[0]!, {
        code: 'MESSAGE_TOO_LARGE',
        message: 'frame exceeds the application limit',
        fatal: true,
      });
      await harness.flush();
    }

    const status = handle.getStatus();
    const socketUrl = harness.sockets[0]?.url ?? null;

    return {
      artifacts: {
        label: kind,
        noteId: NOTE_ID,
        code: status.lastError?.code ?? 'NONE',
        traceId: null,
        messages: [
          status.lastError?.message ?? '',
          // Весь снимок статуса: если тикет попал хоть в одно поле, он здесь.
          JSON.stringify(status),
        ],
        socketUrl,
      },
      status,
    };
  } finally {
    harness.destroy();
  }
}

describe('ticket redaction on every error path (AC5)', () => {
  it('keeps the ticket out of console and error texts while keeping noteId, traceId, code and lengths', async () => {
    captureConsole();

    const apiPaths: readonly (readonly [string, FakeStep, string])[] = [
      ['404', { status: 404, body: problemBody('NOT_FOUND', 404) }, 'NOT_FOUND'],
      ['409', { status: 409, body: problemBody('CONFLICT', 409) }, 'CONFLICT'],
      ['429', { status: 429, body: problemBody('RATE_LIMITED', 429) }, 'RATE_LIMITED'],
      [
        '503',
        { status: 503, body: problemBody('SERVICE_UNAVAILABLE', 503) },
        'SERVICE_UNAVAILABLE',
      ],
      ['network', { fail: 'network' }, 'network'],
      [
        'invalid-response',
        {
          status: 201,
          // Тело содержит настоящий тикет, но ответ нарушает контракт
          // (`noteGeneration = 0`): ошибка обязана описывать нарушение, а не тело.
          body: JSON.stringify({
            ticket: TICKET_A,
            websocketUrl: SOCKET_BASE,
            protocol: 'notespaces-yjs-v1',
            noteGeneration: 0,
            expiresAt: new Date(Date.now() + 60000).toISOString(),
          }),
        },
        'INVALID_REQUEST',
      ],
    ];

    const artifacts: PathArtifacts[] = [];

    for (const [label, step, expectedCode] of apiPaths) {
      const observed = await observeApiPath(label, step);
      expect(observed.code, `${label}: code`).toBe(expectedCode);
      artifacts.push(observed);
    }

    const realtimeKinds = ['4001', '1008', 'ping-timeout', 'message-too-large'] as const;
    const expectedRealtimeCodes: Record<(typeof realtimeKinds)[number], string> = {
      '4001': 'TICKET_ALREADY_CONSUMED',
      '1008': 'ACCESS_REVOKED',
      'ping-timeout': 'PING_TIMEOUT',
      'message-too-large': 'MESSAGE_TOO_LARGE',
    };

    for (const kind of realtimeKinds) {
      const observed = await observeRealtimePath(kind);
      expect(observed.artifacts.code, `${kind}: code`).toBe(expectedRealtimeCodes[kind]);
      artifacts.push(observed.artifacts);
    }

    expect(artifacts).toHaveLength(apiPaths.length + realtimeKinds.length);

    for (const artifact of artifacts) {
      // 1. Ни сообщение, ни весь снимок статуса не содержат тикета.
      for (const message of artifact.messages) {
        expect(message, `${artifact.label}: raw message`).not.toContain(TICKET_A);
        expect(message, `${artifact.label}: raw message`).not.toContain(TICKET_B);
        expect(message, `${artifact.label}: ticket=<43>`).not.toMatch(
          /ticket=[A-Za-z0-9_-]{43}/,
        );
      }

      // 2. Разрешённые поля доступны: redaction не «вырезает всё».
      const diagnostic = [
        `noteId=${artifact.noteId}`,
        `code=${artifact.code}`,
        `traceId=${artifact.traceId ?? '-'}`,
        `ticketLength=${REALTIME_TICKET_LENGTH}`,
        `message=${redactTicket(artifact.messages.join(' | '))}`,
        `socket=${artifact.socketUrl === null ? '-' : redactTicketUrl(artifact.socketUrl)}`,
      ].join(' ');

      for (const level of CONSOLE_LEVELS) {
        console[level]('realtime failure', diagnostic);
      }

      expect(diagnostic).toContain(NOTE_ID);
      expect(diagnostic).toContain(artifact.code);
      expect(diagnostic).toContain(String(REALTIME_TICKET_LENGTH));
      if (artifact.traceId !== null) {
        expect(diagnostic).toContain(TRACE_ID);
      }
      expect(diagnostic).not.toContain(TICKET_A);
      expect(diagnostic).not.toContain(TICKET_B);

      // 3. Контроль: путь действительно имел дело с настоящим тикетом в URL.
      if (artifact.socketUrl !== null) {
        expect(artifact.socketUrl).toContain('?ticket=');
        // Паттерн контракта ловит значение целиком — иначе «URL с тикетом» был бы
        // просто строкой, в которой ничего не проверяется.
        expect(TICKET_PATTERN.test(artifact.socketUrl.split('?ticket=')[1] ?? '')).toBe(true);
        expect(artifact.socketUrl).not.toContain(REDACTED_TICKET);
        expect(redactTicketUrl(artifact.socketUrl)).not.toContain(TICKET_A);
        expect(redactTicketUrl(artifact.socketUrl)).toContain(REDACTED_TICKET);
      }
    }

    // 4. Консоль: ни одной утечки, но диагностика была.
    expect(logged.length).toBeGreaterThan(0);
    for (const entry of logged) {
      expect(entry).not.toContain(TICKET_A);
      expect(entry).not.toContain(TICKET_B);
      expect(entry).not.toMatch(/ticket=[A-Za-z0-9_-]{43}/);
      expect(entry).not.toMatch(new RegExp(`[A-Za-z0-9_-]{${REALTIME_TICKET_LENGTH}}`));
    }

    // Сводка для `measurements.md` § S3.2: сколько путей проверено и сколько
    // утечек найдено (ноль — до первой регрессии redaction).
    const leaks = logged.filter(
      (entry) =>
        entry.includes(TICKET_A) ||
        entry.includes(TICKET_B) ||
        /ticket=[A-Za-z0-9_-]{43}/.test(entry),
    ).length;

    // Печать идёт мимо перехваченного `console`: сводка не должна попадать в
    // выборку, по которой сама же ищет утечки.
    process.stdout.write(
      `[S3.2] redaction ${JSON.stringify({
        paths: artifacts.length,
        ticketLength: REALTIME_TICKET_LENGTH,
        consoleEntries: logged.length,
        leaks,
      })}\n`,
    );

    const joined = logged.join('\n');
    expect(joined).toContain(NOTE_ID);
    expect(joined).toContain(TRACE_ID);
    expect(joined).toContain('TICKET_ALREADY_CONSUMED');
    expect(joined).toContain('ACCESS_REVOKED');
    expect(joined).toContain('PING_TIMEOUT');
    expect(joined).toContain('MESSAGE_TOO_LARGE');
  });

  it('would catch a leak: the raw socket URL does contain the ticket (control)', () => {
    expect(SOCKET_URL_A).toContain(TICKET_A);
    expect(SOCKET_URL_A).toMatch(/ticket=[A-Za-z0-9_-]{43}/);
    expect(SOCKET_URL_B).toContain(TICKET_B);
    expect(SOCKET_URL_A).not.toBe(SOCKET_URL_B);

    expect(redactTicketUrl(SOCKET_URL_A)).toBe(`${SOCKET_BASE}?ticket=${REDACTED_TICKET}`);
    expect(redactTicketUrl(SOCKET_URL_A)).not.toContain(TICKET_A);
  });
});

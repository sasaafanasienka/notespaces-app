import { describe, expect, it } from 'vitest';

import {
  API_ORIGIN,
  API_V2_ORIGIN,
  REALTIME_CLOCK_SKEW_MS,
  REALTIME_ORIGIN,
  REALTIME_SUBPROTOCOL,
  REALTIME_TICKET_LENGTH,
  REALTIME_TICKET_MAX_AGE_MS,
} from '@/shared/config';

import { buildRealtimeSocketUrl, createApiClient, type ApiClientOptions } from '../client';
import { ApiError, realtimeTicketAction, type RealtimeTicketAction } from '../errors';
import type { CreateRealtimeTicketResult } from '../types';
import type { HttpRequest, HttpResponse, HttpTransport } from '../transport';
import { FakeTransport, type FakeStep } from './fakeTransport';

/**
 * Тикет realtime: запрос, валидация ответа, сборка URL сокета, отказы и epoch
 * (E3-S2, AC1–AC4, AC6, AC8).
 *
 * Все ответы объявлены `FakeTransport`, часы подставлены — реальных запросов,
 * таймеров и ожиданий нет. Тикет в тестах — литерал фиксированной длины:
 * настоящий секрет здесь не нужен, а проверяемое поведение от его значения не
 * зависит.
 */

const NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const TRACE_ID = 'trace-0001';

/** Два разных значения ровно контрактной длины (base64url, 43 символа). */
const TICKET_A = `${'A'.repeat(REALTIME_TICKET_LENGTH - 1)}a`;
const TICKET_B = `${'B'.repeat(REALTIME_TICKET_LENGTH - 1)}b`;

/** Фиксированные часы: валидация `expiresAt` не зависит от машины (AC2). */
const NOW = Date.UTC(2026, 10, 12, 18, 0, 0);
const EXPECTED_SOCKET_BASE = `${REALTIME_ORIGIN}/notes/${NOTE_ID}`;
const TICKET_URL = `${API_V2_ORIGIN}/notes/${NOTE_ID}/realtime-ticket`;

function expiresAt(offsetMs: number): string {
  return new Date(NOW + offsetMs).toISOString();
}

interface TicketOverrides {
  readonly ticket?: unknown;
  readonly websocketUrl?: unknown;
  readonly protocol?: unknown;
  readonly noteGeneration?: unknown;
  readonly expiresAt?: unknown;
}

/** Тело `201` ответа: валидное по умолчанию, с точечными нарушениями в тестах. */
function ticketBody(overrides: TicketOverrides = {}): string {
  return JSON.stringify({
    ticket: TICKET_A,
    websocketUrl: EXPECTED_SOCKET_BASE,
    protocol: REALTIME_SUBPROTOCOL,
    noteGeneration: 1,
    expiresAt: expiresAt(REALTIME_TICKET_MAX_AGE_MS),
    ...overrides,
  });
}

/** Тело `application/problem+json` для отказов тикета. */
function problemBody(code: string, status: number): string {
  return JSON.stringify({
    type: 'https://notespaces.example/problems/realtime-ticket',
    title: 'Request failed',
    status,
    code,
    traceId: TRACE_ID,
  });
}

interface Harness {
  readonly transport: FakeTransport;
  readonly sleeps: number[];
  readonly client: ReturnType<typeof createApiClient>;
}

function makeHarness(
  steps: readonly FakeStep[],
  options: Partial<ApiClientOptions> = {},
): Harness {
  const transport = new FakeTransport(steps);
  const sleeps: number[] = [];

  const client = createApiClient({
    transport,
    apiOrigin: API_ORIGIN,
    getAccessToken: () => 'access-1',
    now: () => NOW,
    random: () => 0.5,
    baseDelayMs: 100,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...options,
  });

  return { transport, sleeps, client };
}

/** Результат, который обязан быть применён: иначе тест падает с понятным текстом. */
function applied(result: CreateRealtimeTicketResult): Extract<
  CreateRealtimeTicketResult,
  { applied: true }
> {
  if (!result.applied) {
    throw new Error('expected an applied realtime ticket result');
  }
  return result;
}

/** Ждёт отказа и возвращает именно `ApiError`: тесты ниже работают с его полями. */
async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected the operation to fail');
}

/** Нарушения контракта в теле `201`: каждое обязано стать `INVALID_REQUEST`. */
const INVALID_TICKETS: readonly (readonly [string, TicketOverrides])[] = [
  ['40 characters', { ticket: 'A'.repeat(REALTIME_TICKET_LENGTH - 3) }],
  ['44 characters', { ticket: 'A'.repeat(REALTIME_TICKET_LENGTH + 1) }],
  ['a non-base64url character', { ticket: `${'A'.repeat(REALTIME_TICKET_LENGTH - 1)}+` }],
  // `$` в JavaScript совпадает и перед завершающим переводом строки, поэтому
  // паттерн обязан отвергать значение с «хвостом» (иначе оно уедет в URL).
  ['a trailing newline', { ticket: `${'A'.repeat(REALTIME_TICKET_LENGTH - 1)}a\n` }],
  ['a non-string value', { ticket: 42 }],
];

const INVALID_BODIES: readonly (readonly [string, TicketOverrides])[] = [
  ['a foreign protocol', { protocol: 'notespaces-yjs-v3' }],
  ['a retired v1 protocol', { protocol: 'notespaces-yjs-v1' }],
  ['a missing protocol', { protocol: undefined }],
  ['a zero generation', { noteGeneration: 0 }],
  ['a fractional generation', { noteGeneration: 1.5 }],
  ['a string generation', { noteGeneration: '1' }],
  ['a non-RFC3339 expiry', { expiresAt: '12.11.2026 18:00' }],
  ['an impossible date', { expiresAt: '2026-02-30T18:00:00.000Z' }],
  ['an expiry without an offset', { expiresAt: '2026-11-12T18:00:00' }],
  [
    'an http websocket URL',
    { websocketUrl: `${EXPECTED_SOCKET_BASE.replace('wss://', 'https://')}` },
  ],
  ['a relative websocket URL', { websocketUrl: '/v2/realtime/notes/x' }],
  ['an empty websocket URL', { websocketUrl: '' }],
];

/** Исходы, при которых POST не повторяется: ровно один запрос (AC1). */
const NOT_RETRIED: readonly (readonly [string, readonly FakeStep[]])[] = [
  ['429', [{ status: 429, body: problemBody('RATE_LIMITED', 429) }]],
  ['503', [{ status: 503, body: problemBody('SERVICE_UNAVAILABLE', 503) }]],
  ['a network failure', [{ fail: 'network' }]],
];

/** Отказы: ожидаемое единственное действие движка для каждого исхода (AC6). */
const FAILURES: readonly (readonly [string, FakeStep, RealtimeTicketAction])[] = [
  ['404', { status: 404, body: problemBody('NOT_FOUND', 404) }, { terminal: true }],
  ['409', { status: 409, body: problemBody('CONFLICT', 409) }, { readOnly: true }],
  [
    '409 (schema not supported)',
    { status: 409, body: problemBody('SCHEMA_VERSION_UNSUPPORTED', 409) },
    { readOnly: true },
  ],
  ['429', { status: 429, body: problemBody('RATE_LIMITED', 429) }, { retryable: true }],
  [
    '503',
    { status: 503, body: problemBody('SERVICE_UNAVAILABLE', 503) },
    { retryable: true },
  ],
  ['a network failure', { fail: 'network' }, { retryable: true }],
  [
    'a contract violation',
    { status: 201, body: ticketBody({ ticket: 'short' }) },
    { terminal: true },
  ],
  [
    'an unknown problem code',
    { status: 409, body: problemBody('QUOTA_EXHAUSTED', 409) },
    { terminal: true },
  ],
];

describe('createRealtimeTicket: the request itself (AC1)', () => {
  it('sends one authorized POST to the ticket path without a body or a query', async () => {
    const { transport, client } = makeHarness([{ status: 201, body: ticketBody() }]);

    await client.createRealtimeTicket({ noteId: NOTE_ID });

    expect(transport.requests).toHaveLength(1);
    const request = transport.requests[0];
    expect(request?.method).toBe('POST');
    // Полный URL: база + путь из `realtimeTicketPath`, без `?` вовсе (AC8).
    expect(request?.url).toBe(TICKET_URL);
    expect(request?.url).not.toContain('?');
    expect(request?.body).toBeUndefined();
    expect(request?.headers['Authorization']).toBe('Bearer access-1');
    expect(request?.headers['Content-Type']).toBeUndefined();
    expect(request?.headers['Accept']).toBe('application/json');
  });

  it('encodes the note id in the path', async () => {
    const { transport, client } = makeHarness([{ status: 201, body: ticketBody() }]);

    await client.createRealtimeTicket({ noteId: 'note/with?specials' });

    expect(transport.requests[0]?.url).toBe(
      `${API_V2_ORIGIN}/notes/note%2Fwith%3Fspecials/realtime-ticket`,
    );
  });

  it.each(NOT_RETRIED)('never retries a POST that failed with %s', async (_label, steps) => {
    const { transport, sleeps, client } = makeHarness(steps);

    await expect(client.createRealtimeTicket({ noteId: NOTE_ID })).rejects.toBeInstanceOf(
      ApiError,
    );

    // Ровно одна попытка: POST не идемпотентен, тикет — одноразовый (AC1).
    expect(transport.requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('aborts with kind "aborted" and without burning another attempt (AC1)', async () => {
    const { transport, client } = makeHarness([{ hang: true }]);
    const controller = new AbortController();

    const pending = client.createRealtimeTicket({
      noteId: NOTE_ID,
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).rejects.toMatchObject({
      kind: 'aborted',
      retryable: false,
    });
    expect(transport.requests).toHaveLength(1);
  });
});

describe('createRealtimeTicket: response validation (AC2)', () => {
  it('returns the validated ticket and the socket URL', async () => {
    const { client } = makeHarness([{ status: 201, body: ticketBody() }]);

    const result = applied(await client.createRealtimeTicket({ noteId: NOTE_ID }));

    expect(result.ticket).toEqual({
      ticket: TICKET_A,
      websocketUrl: EXPECTED_SOCKET_BASE,
      protocol: REALTIME_SUBPROTOCOL,
      noteGeneration: 1,
      expiresAt: expiresAt(REALTIME_TICKET_MAX_AGE_MS),
      expiresAtMs: NOW + REALTIME_TICKET_MAX_AGE_MS,
    });
    expect(result.socketUrl).toBe(`${EXPECTED_SOCKET_BASE}?ticket=${TICKET_A}`);
  });

  it.each(INVALID_TICKETS)(
    'rejects a ticket of %s as invalid-response',
    async (_label, overrides) => {
      const { client } = makeHarness([{ status: 201, body: ticketBody(overrides) }]);

      await expect(client.createRealtimeTicket({ noteId: NOTE_ID })).rejects.toMatchObject({
        name: 'ApiError',
        kind: 'invalid-response',
        code: 'INVALID_REQUEST',
        status: 201,
        retryable: false,
      });
    },
  );

  it.each(INVALID_BODIES)(
    'rejects %s as invalid-response with INVALID_REQUEST',
    async (_label, overrides) => {
      const { client } = makeHarness([{ status: 201, body: ticketBody(overrides) }]);

      await expect(client.createRealtimeTicket({ noteId: NOTE_ID })).rejects.toMatchObject({
        kind: 'invalid-response',
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    },
  );

  it('rejects a body that is not JSON at all', async () => {
    const { client } = makeHarness([{ status: 201, body: '<html>oops</html>' }]);

    await expect(client.createRealtimeTicket({ noteId: NOTE_ID })).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
    });
  });

  it('accepts an expiry at the 60 s + 5 s skew boundary and rejects one millisecond later', async () => {
    const boundary = REALTIME_TICKET_MAX_AGE_MS + REALTIME_CLOCK_SKEW_MS;

    const accepted = makeHarness([
      { status: 201, body: ticketBody({ expiresAt: expiresAt(boundary) }) },
    ]);
    const result = applied(await accepted.client.createRealtimeTicket({ noteId: NOTE_ID }));
    expect(result.ticket.expiresAtMs).toBe(NOW + boundary);

    const rejected = makeHarness([
      { status: 201, body: ticketBody({ expiresAt: expiresAt(boundary + 1) }) },
    ]);
    await expect(
      rejected.client.createRealtimeTicket({ noteId: NOTE_ID }),
    ).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
    });
  });

  it('keeps the ticket value out of validation messages (AC5)', async () => {
    const { client } = makeHarness([
      { status: 201, body: ticketBody({ noteGeneration: 0 }) },
    ]);

    const error = await captureError(client.createRealtimeTicket({ noteId: NOTE_ID }));

    expect(error.message).not.toContain(TICKET_A);
    expect(error.stack ?? '').not.toContain(TICKET_A);
  });
});

describe('buildRealtimeSocketUrl (AC3)', () => {
  it('adds exactly one ticket query parameter and nothing else', () => {
    const url = buildRealtimeSocketUrl({
      ticket: TICKET_A,
      websocketUrl: EXPECTED_SOCKET_BASE,
    });

    expect(url).toBe(`${EXPECTED_SOCKET_BASE}?ticket=${TICKET_A}`);

    const parsed = new URL(url);
    expect(parsed.searchParams.size).toBe(1);
    expect([...parsed.searchParams.keys()]).toEqual(['ticket']);
    expect(parsed.searchParams.get('ticket')).toBe(TICKET_A);
    expect(parsed.host).toBe(new URL(REALTIME_ORIGIN).host);
    expect(url).not.toContain('access');
    expect(url).not.toContain('epoch');
  });

  it('takes the URL from the response and never falls back to REALTIME_ORIGIN', () => {
    // Ответ несёт путь заметки; функция обязана взять его целиком.
    const websocketUrl = `${REALTIME_ORIGIN}/notes/${NOTE_ID}`;

    expect(buildRealtimeSocketUrl({ ticket: TICKET_A, websocketUrl })).toBe(
      `${websocketUrl}?ticket=${TICKET_A}`,
    );

    // Пустой `websocketUrl` — отказ, а не «соберём из конфига».
    expect(() => buildRealtimeSocketUrl({ ticket: TICKET_A, websocketUrl: '' })).toThrow(
      ApiError,
    );
    // `https://` (не `wss://`) — тоже отказ, а не подмена схемы.
    expect(() =>
      buildRealtimeSocketUrl({
        ticket: TICKET_A,
        websocketUrl: `https://notespaces-backend-staging.afanasienka.workers.dev/v1/realtime/notes/${NOTE_ID}`,
      }),
    ).toThrow(ApiError);
  });

  it('rejects a websocketUrl outside the pinned /v2/realtime path on the expected host', () => {
    const legacyBase = REALTIME_ORIGIN.replace('/v2/realtime', '/v1/realtime');

    expect(() =>
      buildRealtimeSocketUrl({
        ticket: TICKET_A,
        websocketUrl: `${legacyBase}/notes/${NOTE_ID}`,
      }),
    ).toThrow(ApiError);
  });

  it('rejects a foreign host with UNEXPECTED_REALTIME_HOST', () => {
    try {
      buildRealtimeSocketUrl({
        ticket: TICKET_A,
        websocketUrl: `wss://evil.example/v1/realtime/notes/${NOTE_ID}`,
      });
      throw new Error('expected a host mismatch');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      const failure = error as ApiError;
      expect(failure.kind).toBe('invalid-response');
      expect(failure.code).toBe('UNEXPECTED_REALTIME_HOST');
      expect(failure.retryable).toBe(false);
      // Тикет в сообщении отсутствует: только хосты (AD-39).
      expect(failure.message).not.toContain(TICKET_A);
      expect(failure.message).toContain('evil.example');
    }
  });

  it('rejects a websocketUrl that already carries a query or a fragment', () => {
    expect(() =>
      buildRealtimeSocketUrl({
        ticket: TICKET_A,
        websocketUrl: `${EXPECTED_SOCKET_BASE}?access=1`,
      }),
    ).toThrow(ApiError);

    expect(() =>
      buildRealtimeSocketUrl({
        ticket: TICKET_A,
        websocketUrl: `${EXPECTED_SOCKET_BASE}#fragment`,
      }),
    ).toThrow(ApiError);
  });

  it('rejects a ticket that does not match the contract pattern', () => {
    expect(() =>
      buildRealtimeSocketUrl({
        ticket: 'A'.repeat(REALTIME_TICKET_LENGTH - 1),
        websocketUrl: EXPECTED_SOCKET_BASE,
      }),
    ).toThrow(ApiError);
  });
});

describe('createRealtimeTicket: one ticket per call (AC4)', () => {
  it('issues a separate POST and a separate ticket for every call', async () => {
    const { transport, client } = makeHarness([
      { status: 201, body: ticketBody({ ticket: TICKET_A }) },
      { status: 201, body: ticketBody({ ticket: TICKET_B }) },
    ]);

    const first = applied(await client.createRealtimeTicket({ noteId: NOTE_ID }));
    const second = applied(await client.createRealtimeTicket({ noteId: NOTE_ID }));

    expect(transport.requests).toHaveLength(2);
    expect(first.ticket.ticket).toBe(TICKET_A);
    expect(second.ticket.ticket).toBe(TICKET_B);
    expect(first.ticket.ticket).not.toBe(second.ticket.ticket);
    expect(first.socketUrl).not.toBe(second.socketUrl);
  });
});

describe('createRealtimeTicket: typed failures and engine actions (AC6)', () => {
  it('maps the ticket rejections to their problem codes and retryability', async () => {
    const cases: readonly (readonly [FakeStep, string, boolean])[] = [
      [{ status: 404, body: problemBody('NOT_FOUND', 404) }, 'NOT_FOUND', false],
      [{ status: 409, body: problemBody('CONFLICT', 409) }, 'CONFLICT', false],
      [{ status: 429, body: problemBody('RATE_LIMITED', 429) }, 'RATE_LIMITED', true],
      [
        { status: 503, body: problemBody('SERVICE_UNAVAILABLE', 503) },
        'SERVICE_UNAVAILABLE',
        true,
      ],
    ];

    for (const [step, code, retryable] of cases) {
      const { client } = makeHarness([step]);

      await expect(client.createRealtimeTicket({ noteId: NOTE_ID })).rejects.toMatchObject({
        kind: 'problem',
        code,
        retryable,
        traceId: TRACE_ID,
      });
    }
  });

  it('maps a network failure to kind "network" and an unknown code to UNSUPPORTED', async () => {
    const offline = makeHarness([{ fail: 'network' }]);
    await expect(
      offline.client.createRealtimeTicket({ noteId: NOTE_ID }),
    ).rejects.toMatchObject({ kind: 'network', retryable: true });

    const unknown = makeHarness([
      { status: 409, body: problemBody('QUOTA_EXHAUSTED', 409) },
    ]);
    await expect(
      unknown.client.createRealtimeTicket({ noteId: NOTE_ID }),
    ).rejects.toMatchObject({ kind: 'problem', code: 'UNSUPPORTED', retryable: false });
  });

  it.each(FAILURES)(
    'gives %s exactly one action from the closed set',
    async (_label, step, expected) => {
      const { client } = makeHarness([step]);
      const error = await captureError(
        client.createRealtimeTicket({ noteId: NOTE_ID }),
      );

      const action = realtimeTicketAction(error);
      expect(action).toEqual(expected);
      // Ровно один ключ: набор закрыт, «и retryable, и terminal» невозможно.
      expect(Object.keys(action)).toHaveLength(1);
    },
  );

  it('declares the closed set in the type, keyed by exactly three actions', () => {
    // Компилятор доказывает закрытость: набор ключей совпадает с типом, и
    // четвёртое действие просто не скомпилируется.
    const closedSet: Record<keyof RealtimeTicketAction, true> = {
      retryable: true,
      terminal: true,
      readOnly: true,
    };

    expect(Object.keys(closedSet).sort()).toEqual(['readOnly', 'retryable', 'terminal']);
  });
});

describe('createRealtimeTicket: session epoch (AC8)', () => {
  it('discards a ticket whose response arrives after the epoch changed', async () => {
    const session = { epoch: 7 };
    const scripted = new FakeTransport([{ status: 201, body: ticketBody() }]);
    // Обёртка меняет поколение ровно в момент ответа: logout пользователя.
    const transport: HttpTransport = {
      async request(request: HttpRequest): Promise<HttpResponse> {
        const response = await scripted.request(request);
        session.epoch += 1;
        return response;
      },
    };

    const client = createApiClient({
      transport,
      apiOrigin: API_ORIGIN,
      apiV2Origin: API_V2_ORIGIN,
      getAccessToken: () => 'access-1',
      now: () => NOW,
      getEpoch: () => session.epoch,
    });

    const result = await client.createRealtimeTicket({ noteId: NOTE_ID });

    // Ответ старого поколения отброшен целиком: ни тикета, ни URL.
    expect(result).toEqual({ applied: false });
    expect(Object.keys(result)).toEqual(['applied']);
    expect(scripted.requests).toHaveLength(1);
  });

  it('discards a stale response even when its body violates the contract', async () => {
    const session = { epoch: 7 };
    const scripted = new FakeTransport([
      { status: 201, body: ticketBody({ ticket: 'short' }) },
    ]);
    const transport: HttpTransport = {
      async request(request: HttpRequest): Promise<HttpResponse> {
        const response = await scripted.request(request);
        session.epoch += 1;
        return response;
      },
    };

    const client = createApiClient({
      transport,
      apiOrigin: API_ORIGIN,
      apiV2Origin: API_V2_ORIGIN,
      getAccessToken: () => 'access-1',
      now: () => NOW,
      getEpoch: () => session.epoch,
    });

    // Поколение сверяется до разбора: мёртвая сессия не получает ошибку о
    // контракте ответа, который ей уже не принадлежит.
    await expect(client.createRealtimeTicket({ noteId: NOTE_ID })).resolves.toEqual({
      applied: false,
    });
  });

  it('applies the ticket when the epoch is still current', async () => {
    const session = { epoch: 7 };
    const { client } = makeHarness([{ status: 201, body: ticketBody() }], {
      getEpoch: () => session.epoch,
    });

    const result = applied(await client.createRealtimeTicket({ noteId: NOTE_ID }));

    expect(result.ticket.ticket).toBe(TICKET_A);
  });

  it('reads the token at request time and never puts it in the URL', async () => {
    let token = 'access-1';
    const { transport, client } = makeHarness(
      [
        { status: 201, body: ticketBody({ ticket: TICKET_A }) },
        { status: 201, body: ticketBody({ ticket: TICKET_B }) },
      ],
      { getAccessToken: () => token },
    );

    applied(await client.createRealtimeTicket({ noteId: NOTE_ID }));
    token = 'access-2';
    applied(await client.createRealtimeTicket({ noteId: NOTE_ID }));

    expect(transport.requests.map((request) => request.headers['Authorization'])).toEqual([
      'Bearer access-1',
      'Bearer access-2',
    ]);
    for (const request of transport.requests) {
      expect(request.url).not.toContain('?');
      expect(request.url).not.toContain('access');
    }
  });

  it('refreshes once on 401 and repeats the request exactly once', async () => {
    let token = 'access-1';
    const refreshed: number[] = [];
    const { transport, client } = makeHarness(
      [
        { status: 401, body: problemBody('UNAUTHORIZED', 401) },
        { status: 201, body: ticketBody() },
      ],
      {
        getAccessToken: () => token,
        onUnauthorized: () => {
          refreshed.push(1);
          token = 'access-2';
        },
      },
    );

    applied(await client.createRealtimeTicket({ noteId: NOTE_ID }));

    expect(refreshed).toHaveLength(1);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.headers['Authorization']).toBe('Bearer access-2');
  });
});

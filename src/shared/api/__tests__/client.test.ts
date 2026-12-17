import { describe, expect, it, vi } from 'vitest';

import { API_ORIGIN, API_V2_ORIGIN, HTTP_MAX_ATTEMPTS } from '@/shared/config';

import { createApiClient, type ApiClientOptions } from '../client';
import { ApiError } from '../errors';
import { TransportError } from '../transport';
import type { Workspace } from '../types';
import { FakeTransport } from './fakeTransport';
import {
  EMPTY_DOCUMENTS,
  ETAG_VECTORS,
} from './contractFixtures';

/**
 * Клиент: Bearer, `304`/`200`, разбор `Problem`, повторы и single-flight `401`
 * (AC3–AC7). Все ответы объявлены `FakeTransport`, часы и генератор
 * случайности подставлены — реальных запросов и ожиданий нет.
 */

const NOTE_ID = ETAG_VECTORS[0]?.noteId ?? '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ETAG = ETAG_VECTORS[0]?.etag ?? '"ncb1.x"';
const EMPTY_TEXT = EMPTY_DOCUMENTS[0];
const API_V2_TEST_ORIGIN = 'https://api.test/v2';
const CONTENT_URL = `${API_V2_TEST_ORIGIN}/notes/${NOTE_ID}/content`;

/** Тело `NoteContent` из фикстуры: base64 пустого TEXT-документа. */
function fixtureBody(): string {
  return JSON.stringify({
    noteId: NOTE_ID,
    noteGeneration: 3,
    schemaVersion: 1,
    stateVector: EMPTY_TEXT?.stateVectorBase64,
    update: EMPTY_TEXT?.updateBase64,
    savedRevision: 1,
  });
}

interface Harness {
  readonly transport: FakeTransport;
  readonly sleeps: number[];
  readonly client: ReturnType<typeof createApiClient>;
}

function makeHarness(
  steps: ConstructorParameters<typeof FakeTransport>[0],
  options: Partial<ApiClientOptions> = {},
): Harness {
  const transport = new FakeTransport(steps);
  const sleeps: number[] = [];

  const client = createApiClient({
    transport,
    apiOrigin: 'https://api.test/v1',
    apiV2Origin: API_V2_TEST_ORIGIN,
    random: () => 0.5,
    baseDelayMs: 100,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...options,
  });

  return { transport, sleeps, client };
}

describe('api client', () => {
  it('sends the access token as a Bearer header (AC3)', async () => {
    const { transport, client } = makeHarness(
      [{ status: 200, headers: { ETag: ETAG }, body: fixtureBody() }],
      { getAccessToken: () => 'access-1' },
    );

    await client.getNoteContent({ noteId: NOTE_ID });

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.headers['Authorization']).toBe(
      'Bearer access-1',
    );
    expect(transport.requests[0]?.url).toBe(CONTENT_URL);
    expect(transport.requests[0]?.method).toBe('GET');
    expect(transport.requests[0]?.headers['Accept']).toBe('application/json');
  });

  it('omits Authorization when there is no token', async () => {
    const { transport, client } = makeHarness([
      { status: 200, headers: { ETag: ETAG }, body: fixtureBody() },
    ]);

    await client.getNoteContent({ noteId: NOTE_ID });

    expect(transport.requests[0]?.headers['Authorization']).toBeUndefined();
  });

  it('returns the fixture content body with its ETag (AC7)', async () => {
    const { client } = makeHarness([
      { status: 200, headers: { ETag: ETAG }, body: fixtureBody() },
    ]);

    const result = await client.getNoteContent({ noteId: NOTE_ID });

    expect(result).toEqual({
      kind: 'content',
      etag: ETAG,
      body: {
        noteId: NOTE_ID,
        noteGeneration: 3,
        schemaVersion: 1,
        stateVector: 'AQEC',
        update: EMPTY_TEXT?.updateBase64,
        savedRevision: 1,
      },
    });
  });

  it('returns notModified on 304 without parsing any body (AC7)', async () => {
    const { client } = makeHarness([
      { status: 304, headers: { ETag: ETAG }, body: 'this is not json' },
    ]);

    const result = await client.getNoteContent({ noteId: NOTE_ID });

    expect(result).toEqual({ kind: 'notModified', etag: ETAG });
  });

  it('sends If-None-Match when an ETag is known (AC7)', async () => {
    const { transport, client } = makeHarness([
      { status: 304, headers: { ETag: ETAG } },
    ]);

    await client.getNoteContent({ noteId: NOTE_ID, etag: ETAG });

    expect(transport.requests[0]?.headers['If-None-Match']).toBe(ETAG);
  });

  it('fails with an INVALID_REQUEST-class error when 200 has no ETag (AC7)', async () => {
    const { client } = makeHarness([
      { status: 200, headers: {}, body: fixtureBody() },
    ]);

    await expect(client.getNoteContent({ noteId: NOTE_ID })).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
      status: 200,
      retryable: false,
    });
  });

  it('fails with an INVALID_REQUEST-class error when 304 has no ETag', async () => {
    const { client } = makeHarness([{ status: 304, headers: {} }]);

    await expect(client.getNoteContent({ noteId: NOTE_ID })).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
      status: 304,
    });
  });

  it('fails with INVALID_REQUEST when the body is not a NoteContent', async () => {
    const { client } = makeHarness([
      {
        status: 200,
        headers: { ETag: ETAG },
        body: JSON.stringify({ update: 'AQEC' }),
      },
    ]);

    await expect(client.getNoteContent({ noteId: NOTE_ID })).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
    });
  });

  it('does not retry a 404 and reports a typed, non-retryable problem (AC4, AC5)', async () => {
    const { transport, sleeps, client } = makeHarness([
      {
        status: 404,
        headers: { 'Content-Type': 'application/problem+json' },
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Not found',
          status: 404,
          code: 'NOT_FOUND',
          traceId: 'trace-404',
        }),
      },
    ]);

    await expect(client.getNoteContent({ noteId: NOTE_ID })).rejects.toMatchObject({
      kind: 'problem',
      code: 'NOT_FOUND',
      status: 404,
      traceId: 'trace-404',
      retryable: false,
    });

    expect(transport.requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it(`retries a 503 up to HTTP_MAX_ATTEMPTS with jittered delays (AC5)`, async () => {
    const step = {
      status: 503,
      headers: { 'Content-Type': 'application/problem+json' },
      body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', traceId: 't' }),
    };
    const { transport, sleeps, client } = makeHarness([step, step, step]);

    await expect(client.getNoteContent({ noteId: NOTE_ID })).rejects.toMatchObject({
      kind: 'problem',
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
    });

    expect(HTTP_MAX_ATTEMPTS).toBe(3);
    expect(transport.requests).toHaveLength(3);
    // base 100, random 0.5 → 50, 100; третьей паузы нет.
    expect(sleeps).toEqual([50, 100]);
  });

  it('honours Retry-After in milliseconds (AC5)', async () => {
    const { transport, sleeps, client } = makeHarness(
      [
        {
          status: 429,
          headers: { 'Retry-After': '2' },
          body: JSON.stringify({ code: 'RATE_LIMITED', traceId: 't' }),
        },
        { status: 200, headers: { ETag: ETAG }, body: fixtureBody() },
      ],
      { maxAttempts: 3 },
    );

    const result = await client.getNoteContent({ noteId: NOTE_ID });

    expect(result.kind).toBe('content');
    expect(transport.requests).toHaveLength(2);
    expect(sleeps).toEqual([2000]);
  });

  it('retries a network failure on GET (AC5)', async () => {
    const { transport, sleeps, client } = makeHarness([
      { fail: 'network' },
      { status: 200, headers: { ETag: ETAG }, body: fixtureBody() },
    ]);

    const result = await client.getNoteContent({ noteId: NOTE_ID });

    expect(result.kind).toBe('content');
    expect(transport.requests).toHaveLength(2);
    expect(sleeps).toEqual([50]);
  });

  it('does not exceed a configured attempt budget', async () => {
    const { transport, sleeps, client } = makeHarness(
      [{ fail: 'network' }, { fail: 'network' }],
      { maxAttempts: 1 },
    );

    await expect(client.getNoteContent({ noteId: NOTE_ID })).rejects.toMatchObject({
      kind: 'network',
      retryable: true,
    });

    expect(transport.requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('stops the retry series when the caller aborts (AC5)', async () => {
    const controller = new AbortController();
    const transport = new FakeTransport([
      {
        status: 503,
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', traceId: 't' }),
      },
    ]);
    const sleeps: number[] = [];

    const client = createApiClient({
      transport,
      apiOrigin: 'https://api.test/v1',
      apiV2Origin: API_V2_TEST_ORIGIN,
      random: () => 0.5,
      baseDelayMs: 100,
      sleep: async (ms) => {
        sleeps.push(ms);
        controller.abort();
        throw new TransportError('aborted', 'aborted by the caller');
      },
    });

    await expect(
      client.getNoteContent({ noteId: NOTE_ID, signal: controller.signal }),
    ).rejects.toMatchObject({ kind: 'aborted', retryable: false });

    expect(transport.requests).toHaveLength(1);
    expect(sleeps).toEqual([50]);
  });

  it('calls onUnauthorized once and retries once with a fresh token (AC6)', async () => {
    let token = 'access-1';
    const onUnauthorized = vi.fn(async () => {
      token = 'access-2';
    });

    const { transport, client } = makeHarness(
      [
        {
          status: 401,
          body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401' }),
        },
        { status: 200, headers: { ETag: ETAG }, body: fixtureBody() },
      ],
      { getAccessToken: () => token, onUnauthorized },
    );

    const result = await client.getNoteContent({ noteId: NOTE_ID });

    expect(result.kind).toBe('content');
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[0]?.headers['Authorization']).toBe('Bearer access-1');
    expect(transport.requests[1]?.headers['Authorization']).toBe('Bearer access-2');
  });

  it('treats a second 401 as a terminal session error without a third attempt (AC6)', async () => {
    let token = 'access-1';
    const onUnauthorized = vi.fn(async () => {
      token = 'access-2';
    });

    const problem = {
      status: 401,
      body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401' }),
    };
    const { transport, client } = makeHarness([problem, problem, problem], {
      getAccessToken: () => token,
      onUnauthorized,
    });

    await expect(client.getNoteContent({ noteId: NOTE_ID })).rejects.toMatchObject({
      kind: 'problem',
      code: 'UNAUTHORIZED',
      status: 401,
      retryable: false,
    });

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(transport.requests).toHaveLength(2);
  });

  it('routes note-scoped content to /v2 and never to /v1 (AC2, AD-59)', async () => {
    const { transport, client } = makeHarness(
      [{ status: 304, headers: { ETag: ETAG } }],
      { getAccessToken: () => 'access-token-value' },
    );

    await client.getNoteContent({ noteId: NOTE_ID });

    const url = transport.requests[0]?.url ?? '';
    expect(url).toBe(CONTENT_URL);
    expect(url.split('/v2').length - 1).toBe(1);
    expect(url).not.toContain('/v1/');
  });

  it('keeps the token out of the query string (AC6)', async () => {
    const { transport, client } = makeHarness(
      [{ status: 304, headers: { ETag: ETAG } }],
      { getAccessToken: () => 'access-token-value' },
    );

    await client.getNoteContent({ noteId: NOTE_ID });

    const url = transport.requests[0]?.url ?? '';
    expect(url).toBe(CONTENT_URL);
    expect(url).not.toContain('?');
    expect(url).not.toContain('access-token-value');
  });

  it('never logs the token or the request body (AC3)', async () => {
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
      vi.spyOn(console, method as 'log'),
    );

    try {
      const { client } = makeHarness(
        [
          {
            status: 503,
            body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', traceId: 't' }),
          },
          {
            status: 409,
            body: JSON.stringify({ code: 'CONFLICT', traceId: 't2' }),
          },
        ],
        { getAccessToken: () => 'secret-token' },
      );

      await expect(
        client.getNoteContent({ noteId: NOTE_ID, etag: ETAG }),
      ).rejects.toMatchObject({ code: 'CONFLICT' });

      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('defaults note-scoped content to the pinned /v2 origin and retained API to /v1 (AD-45, AD-59)', async () => {
    const transport = new FakeTransport([
      { status: 304, headers: { ETag: ETAG } },
      {
        status: 200,
        body: JSON.stringify({
          id: 'u1',
          email: 'a@b.c',
          emailVerified: true,
          createdAt: '2026-12-16T00:00:00.000Z',
        }),
      },
    ]);
    const client = createApiClient({ transport, sleep: async () => {} });

    await client.getNoteContent({ noteId: NOTE_ID });
    await client.getCurrentUser();

    expect(transport.requests[0]?.url).toBe(
      `${API_V2_ORIGIN}/notes/${NOTE_ID}/content`,
    );
    expect(transport.requests[1]?.url).toBe(`${API_ORIGIN}/me`);
  });
});

/**
 * Чтение проекции (E2-S3, AC1, AC2): пути, размер страницы, разбор
 * `{ items, nextCursor }` и отказ на ответе не той формы.
 */
const PROJECTION_ORIGIN = 'https://api.test/v1';
const WORKSPACE = {
  id: '01M75ZGGNQ9419TA45QD8SFEFF',
  kind: 'PERSONAL',
  lifecycle: 'READY',
  name: 'Личное',
  role: 'OWNER',
  ownerId: '01M75ZGGNQ9419TA45QD8SFEFF-user',
  version: 1,
  createdAt: '2026-11-11T12:00:00.000Z',
  updatedAt: '2026-11-11T12:00:00.000Z',
};
const NOTE_METADATA = {
  id: '01M75ZGGNQ9419TA45QD8SFEEG',
  workspaceId: WORKSPACE.id,
  type: 'TEXT',
  lifecycle: 'READY',
  noteGeneration: 1,
  contentSchemaVersion: 1,
  version: 3,
  createdBy: WORKSPACE.ownerId,
  createdAt: '2026-11-11T12:00:00.000Z',
  updatedAt: '2026-11-11T12:05:00.000Z',
};

function projectionHarness(steps: ConstructorParameters<typeof FakeTransport>[0]) {
  const transport = new FakeTransport(steps);
  const client = createApiClient({
    transport,
    apiOrigin: PROJECTION_ORIGIN,
    apiV2Origin: API_V2_TEST_ORIGIN,
    getAccessToken: () => 'access-1',
  });

  return { transport, client };
}

describe('api client projection endpoints (E2-S3)', () => {
  it('lists workspaces with limit=100, a cursor and the Bearer token (AC1)', async () => {
    const { transport, client } = projectionHarness([
      { status: 200, body: JSON.stringify({ items: [WORKSPACE], nextCursor: 'c-2' }) },
    ]);

    const page = await client.listWorkspaces();

    expect(transport.requests[0]?.method).toBe('GET');
    expect(transport.requests[0]?.url).toBe(`${PROJECTION_ORIGIN}/workspaces?limit=100`);
    expect(transport.requests[0]?.headers['Authorization']).toBe('Bearer access-1');
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.kind).toBe('PERSONAL');
    expect(page.nextCursor).toBe('c-2');
  });

  it('keeps the cursor opaque and encodes query values (AC1)', async () => {
    const { transport, client } = projectionHarness([
      { status: 200, body: JSON.stringify({ items: [], nextCursor: null }) },
    ]);

    const page = await client.listWorkspaces({ cursor: 'a&b c', limit: 100 });

    expect(transport.requests[0]?.url).toBe(
      `${PROJECTION_ORIGIN}/workspaces?limit=100&cursor=a%26b%20c`,
    );
    expect(page.nextCursor).toBeNull();
  });

  it('lists note metadata for a workspace (AC2)', async () => {
    const { transport, client } = projectionHarness([
      { status: 200, body: JSON.stringify({ items: [NOTE_METADATA], nextCursor: null }) },
    ]);

    const page = await client.listNotes({ workspaceId: WORKSPACE.id });

    expect(transport.requests[0]?.url).toBe(
      `${API_V2_TEST_ORIGIN}/workspaces/${WORKSPACE.id}/notes?limit=100`,
    );
    expect(page.items[0]?.contentSchemaVersion).toBe(1);
    expect(page.items[0]?.createdBy).toBe(WORKSPACE.ownerId);
  });

  it('rejects a page whose items do not match the contract (AD-38)', async () => {
    const { client } = projectionHarness([
      { status: 200, body: JSON.stringify({ items: [{ id: 42 }], nextCursor: null }) },
    ]);

    await expect(client.listWorkspaces()).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  });

  it('rejects a page with a non-string cursor', async () => {
    const { client } = projectionHarness([
      { status: 200, body: JSON.stringify({ items: [WORKSPACE], nextCursor: 7 }) },
    ]);

    await expect(client.listNotes({ workspaceId: WORKSPACE.id })).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
    });
  });

  it('reports a typed problem for a missing workspace (AC1)', async () => {
    const { client } = projectionHarness([
      {
        status: 404,
        body: JSON.stringify({ code: 'NOT_FOUND', traceId: 't-404', status: 404, title: 'Not found' }),
      },
    ]);

    await expect(client.listNotes({ workspaceId: 'unknown' })).rejects.toMatchObject({
      kind: 'problem',
      code: 'NOT_FOUND',
      retryable: false,
    });
  });
});

/**
 * Отправка очереди намерения (E6-S3, AC1, AC2, AC7): путь, заголовки, тело из
 * сохранённых строк, форма ответа и отсутствие автоповтора POST.
 *
 * Тело сравнивается **побайтово** с `'{"commands":[' + payloads.join(',') + ']}'`:
 * именно это доказывает, что команда ушла теми байтами, которые сохранены, а не
 * пересобранным объектом (AD-29).
 */

const PUSH_ORIGIN = 'https://api.test/v1';
const PUSH_PAYLOADS = [
  '{"commandId":"01JCOMMAND0000000000000001","type":"DELETE_NOTE","noteId":"01JNOTE00000000000000000001","baseVersion":2}',
  '{"commandId":"01JCOMMAND0000000000000002","type":"RESTORE_NOTE","noteId":"01JNOTE00000000000000000002","baseVersion":5}',
];

const APPLIED_RESULT = {
  commandId: '01JCOMMAND0000000000000001',
  status: 'APPLIED',
  duplicate: false,
  entityId: '01JNOTE00000000000000000001',
  version: 3,
};

function pushHarness(
  steps: ConstructorParameters<typeof FakeTransport>[0],
  options: Partial<ApiClientOptions> = {},
) {
  const transport = new FakeTransport(steps);
  const client = createApiClient({
    transport,
    apiOrigin: PUSH_ORIGIN,
    apiV2Origin: API_V2_TEST_ORIGIN,
    getAccessToken: () => 'access-1',
    ...options,
  });

  return { transport, client };
}

describe('api client push (E6-S3)', () => {
  it('posts exactly the saved payload strings with the contract headers (AC1)', async () => {
    const { transport, client } = pushHarness([
      {
        status: 200,
        body: JSON.stringify({
          results: [
            APPLIED_RESULT,
            {
              commandId: '01JCOMMAND0000000000000002',
              status: 'APPLIED',
              duplicate: false,
              entityId: '01JNOTE00000000000000000002',
              version: 6,
            },
          ],
        }),
      },
    ]);

    const result = await client.pushSyncCommands({ payloads: PUSH_PAYLOADS });

    expect(transport.requests).toHaveLength(1);
    const request = transport.requests[0];

    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(`${API_V2_TEST_ORIGIN}/sync/push`);
    expect(request?.body).toBe(`{"commands":[${PUSH_PAYLOADS.join(',')}]}`);
    expect(request?.headers['Content-Type']).toBe('application/json');
    expect(request?.headers['Authorization']).toBe('Bearer access-1');
    // Идентичность несёт `commandId` внутри payload, а не заголовок.
    expect(
      Object.keys(request?.headers ?? {}).some((name) => name.toLowerCase() === 'idempotency-key'),
    ).toBe(false);
    expect(request?.url).not.toContain('access-1');

    expect(result.results).toHaveLength(2);
    expect(result.results[0]).toMatchObject({ status: 'APPLIED', version: 3 });
  });

  it('does not retry the POST on 503 and reports the typed problem (AC7)', async () => {
    const { transport, client } = pushHarness([
      {
        status: 503,
        headers: { 'Retry-After': '3' },
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Unavailable',
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          traceId: 'trace-503',
        }),
      },
    ]);

    await expect(client.pushSyncCommands({ payloads: PUSH_PAYLOADS })).rejects.toMatchObject({
      kind: 'problem',
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
      retryAfterMs: 3000,
    });

    // Один POST: повтор — решение движка синхронизации, а не клиента.
    expect(transport.requests).toHaveLength(1);
  });

  it('replays the same body once after a single-flight refresh (AC7)', async () => {
    const onUnauthorized = vi.fn(async () => undefined);
    const { transport, client } = pushHarness(
      [
        {
          status: 401,
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Unauthorized',
            status: 401,
            code: 'UNAUTHORIZED',
            traceId: 'trace-401',
          }),
        },
        { status: 200, body: JSON.stringify({ results: [APPLIED_RESULT] }) },
      ],
      { onUnauthorized },
    );

    await client.pushSyncCommands({ payloads: [PUSH_PAYLOADS[0] as string] });

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.body).toBe(transport.requests[0]?.body);
    expect(transport.requests[1]?.url).toBe(transport.requests[0]?.url);
  });

  it('rejects a result body that does not match the contract (AC2)', async () => {
    const { client } = pushHarness([
      {
        status: 200,
        body: JSON.stringify({
          results: [{ commandId: APPLIED_RESULT.commandId, status: 'UNKNOWN', duplicate: false }],
        }),
      },
    ]);

    await expect(client.pushSyncCommands({ payloads: [PUSH_PAYLOADS[0] as string] })).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  });

  it('passes an unknown problem code through instead of mapping it (AD-38)', async () => {
    const { client } = pushHarness([
      {
        status: 200,
        body: JSON.stringify({
          results: [
            {
              commandId: APPLIED_RESULT.commandId,
              status: 'REJECTED',
              duplicate: false,
              problem: {
                type: 'about:blank',
                title: 'Rejected',
                status: 422,
                code: 'SOME_FUTURE_CODE',
                traceId: 'trace-future',
              },
            },
          ],
        }),
      },
    ]);

    const result = await client.pushSyncCommands({ payloads: [PUSH_PAYLOADS[0] as string] });

    expect(result.results[0]).toMatchObject({
      status: 'REJECTED',
      problem: { code: 'SOME_FUTURE_CODE' },
    });
  });
});

/**
 * `GET /sync/pull` (E6-S4, AC1).
 *
 * Проверяется ровно транспорт: путь и query из контракта, `cursor` отсутствует
 * вовсе при initial sync, `limit` — константа `SYNC_PULL_PAGE_LIMIT`, ответ
 * валидируется как `SyncPullPage` до применения. Семантика страницы (watermark,
 * транзакция, generation) — в тестах движка.
 */

const PULL_ORIGIN = 'https://api.test/v1';

const PULL_CHANGE = {
  changeId: 'change-1',
  kind: 'NOTE_UPSERT',
  entityId: '01JNOTE00000000000000000001',
  version: 2,
  changedAt: '2026-11-14T10:00:00.000Z',
  data: {
    id: '01JNOTE00000000000000000001',
    workspaceId: '01JWORKSPACE0000000000000A',
    type: 'TEXT',
    lifecycle: 'READY',
    noteGeneration: 1,
    contentSchemaVersion: 1,
    version: 2,
    createdBy: '01JUSER000000000000000000A',
    createdAt: '2026-11-14T09:00:00.000Z',
    updatedAt: '2026-11-14T10:00:00.000Z',
    deletedAt: null,
  },
};

const PULL_PAGE_BODY = {
  changes: [PULL_CHANGE],
  nextCursor: 'cursor-2',
  hasMore: true,
  snapshot: false,
  watermark: 'watermark-1',
  authorizationGeneration: 3,
};

function pullHarness(
  steps: ConstructorParameters<typeof FakeTransport>[0],
  options: Partial<ApiClientOptions> = {},
) {
  const transport = new FakeTransport(steps);
  const client = createApiClient({
    transport,
    apiOrigin: PULL_ORIGIN,
    apiV2Origin: API_V2_TEST_ORIGIN,
    getAccessToken: () => 'access-pull',
    // Пауза между попытками инъектируется: тест не ждёт реального таймера (NFR2).
    random: () => 0.5,
    sleep: async () => undefined,
    ...options,
  });

  return { transport, client };
}

describe('api client pull (E6-S4)', () => {
  it('asks without a cursor for initial sync and sends the contract page size (AC1)', async () => {
    const { transport, client } = pullHarness([
      { status: 200, body: JSON.stringify(PULL_PAGE_BODY) },
    ]);

    const page = await client.pullSyncChanges();

    expect(transport.requests).toHaveLength(1);
    const request = transport.requests[0];

    expect(request?.method).toBe('GET');
    expect(request?.url).toBe(`${API_V2_TEST_ORIGIN}/sync/pull?limit=200`);
    expect(request?.url).not.toContain('cursor=');
    expect(request?.headers['Authorization']).toBe('Bearer access-pull');
    expect(request?.url).not.toContain('access-pull');

    expect(page.changes).toHaveLength(1);
    expect(page.nextCursor).toBe('cursor-2');
    expect(page.authorizationGeneration).toBe(3);
  });

  it('passes a saved cursor as one encoded query value', async () => {
    const cursor = 'cursor/with&special=chars+plus';
    const { transport, client } = pullHarness([
      { status: 200, body: JSON.stringify(PULL_PAGE_BODY) },
    ]);

    await client.pullSyncChanges({ cursor });

    expect(transport.requests[0]?.url).toBe(
      `${API_V2_TEST_ORIGIN}/sync/pull?limit=200&cursor=${encodeURIComponent(cursor)}`,
    );
  });

  it('uses the requested page size instead of the default (AC1)', async () => {
    const { transport, client } = pullHarness([
      { status: 200, body: JSON.stringify(PULL_PAGE_BODY) },
    ]);

    await client.pullSyncChanges({ limit: 500 });

    expect(transport.requests[0]?.url).toBe(`${API_V2_TEST_ORIGIN}/sync/pull?limit=500`);
  });

  it.each([
    ['missing changes', { ...PULL_PAGE_BODY, changes: undefined }],
    ['missing nextCursor', { ...PULL_PAGE_BODY, nextCursor: undefined }],
    ['empty nextCursor', { ...PULL_PAGE_BODY, nextCursor: '' }],
    ['nextCursor above maxLength', { ...PULL_PAGE_BODY, nextCursor: 'c'.repeat(2049) }],
    ['missing watermark', { ...PULL_PAGE_BODY, watermark: undefined }],
    ['empty watermark', { ...PULL_PAGE_BODY, watermark: '' }],
    ['missing hasMore', { ...PULL_PAGE_BODY, hasMore: undefined }],
    ['missing snapshot', { ...PULL_PAGE_BODY, snapshot: undefined }],
    ['generation below one', { ...PULL_PAGE_BODY, authorizationGeneration: 0 }],
    ['fractional generation', { ...PULL_PAGE_BODY, authorizationGeneration: 1.5 }],
    ['change without base fields', { ...PULL_PAGE_BODY, changes: [{ kind: 'NOTE_UPSERT' }] }],
    ['unknown kind with bad data', { ...PULL_PAGE_BODY, changes: [{ ...PULL_CHANGE, data: null }] }],
  ])('rejects a page with %s as INVALID_SYNC_PAGE (AC1)', async (_name, body) => {
    const { client } = pullHarness([{ status: 200, body: JSON.stringify(body) }]);

    await expect(client.pullSyncChanges()).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  });

  it('keeps an unknown change kind on the page for the engine to refuse (AD-38)', async () => {
    const body = {
      ...PULL_PAGE_BODY,
      changes: [{ ...PULL_CHANGE, kind: 'FUTURE_KIND' }],
    };
    const { client } = pullHarness([{ status: 200, body: JSON.stringify(body) }]);

    const page = await client.pullSyncChanges();

    expect((page.changes[0] as { kind: string }).kind).toBe('FUTURE_KIND');
  });

  it('does not retry a 400 and reports the typed problem (AC8)', async () => {
    const { transport, client } = pullHarness([
      {
        status: 400,
        headers: { 'Content-Type': 'application/problem+json' },
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Cursor rejected',
          status: 400,
          code: 'INITIAL_SYNC_REQUIRED',
          traceId: 'trace-400',
        }),
      },
    ]);

    await expect(client.pullSyncChanges({ cursor: 'cursor-1' })).rejects.toMatchObject({
      kind: 'problem',
      code: 'INITIAL_SYNC_REQUIRED',
      status: 400,
      retryable: false,
    });

    expect(transport.requests).toHaveLength(1);
  });

  it('retries a GET pull on 503 with the same request (AC8)', async () => {
    const { transport, client } = pullHarness([
      {
        status: 503,
        headers: { 'Retry-After': '2' },
        body: JSON.stringify({
          type: 'about:blank',
          title: 'Unavailable',
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          traceId: 'trace-503',
        }),
      },
      { status: 200, body: JSON.stringify(PULL_PAGE_BODY) },
    ]);

    const page = await client.pullSyncChanges({ cursor: 'cursor-1' });

    expect(page.nextCursor).toBe('cursor-2');
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.url).toBe(transport.requests[0]?.url);
  });
});

/**
 * Окно occurrence (E7-S6, AC2; AD-14, AD-24, AD-39, AD-54).
 *
 * Проверяется транспорт, а не применение: URL с обязательными `from`/`to`,
 * разбор `{ items }` и типизированные отказы. Применение и запись живут в
 * движке и сущности — здесь ни одной даты не вычисляется.
 */
describe('api client: occurrence window', () => {
  const SCHEDULE_ID = '01JSCHEDULE00000000000000A';
  const OCCURRENCE_URL = `${API_V2_TEST_ORIGIN}/notes/${NOTE_ID}/occurrences?from=2026-10-01&to=2026-10-31`;

  const ITEM = {
    id: `occ:v1:${SCHEDULE_ID}:1:2026-10-01`,
    noteId: NOTE_ID,
    scheduleId: SCHEDULE_ID,
    noteType: 'CHECKLIST',
    scheduleKind: 'RECURRING',
    localDate: '2026-10-01',
    status: 'ACTIVE',
    checklistState: { '01K8E9J6DGNQ4X2ZH4T7W3C5YM': false },
    version: 1,
  };

  it('запрашивает диапазон двумя обязательными параметрами и возвращает items', async () => {
    const { transport, client } = makeHarness(
      [{ status: 200, body: JSON.stringify({ items: [ITEM] }) }],
      { getAccessToken: () => 'access-1' },
    );

    const page = await client.listNoteOccurrences({
      noteId: NOTE_ID,
      from: '2026-10-01',
      to: '2026-10-31',
    });

    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.localDate).toBe('2026-10-01');
    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.method).toBe('GET');
    expect(transport.requests[0]?.url).toBe(OCCURRENCE_URL);
    expect(transport.requests[0]?.headers['Authorization']).toBe('Bearer access-1');
  });

  it('кодирует диапазон в query, не добавляя курсора', async () => {
    const { transport, client } = makeHarness([
      { status: 200, body: JSON.stringify({ items: [] }) },
    ]);

    await client.listNoteOccurrences({
      noteId: NOTE_ID,
      from: '2026-10-01',
      to: '2026-10-31',
    });

    expect(transport.requests[0]?.url).not.toContain('cursor=');
    expect(transport.requests[0]?.url).not.toContain('limit=');
  });

  it('тело не объект — INVALID_OCCURRENCE_PAGE как invalid-response', async () => {
    const { client } = makeHarness([{ status: 200, body: 'null' }]);

    await expect(
      client.listNoteOccurrences({ noteId: NOTE_ID, from: '2026-10-01', to: '2026-10-31' }),
    ).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('items не массив — INVALID_OCCURRENCE_PAGE', async () => {
    const { client } = makeHarness([
      { status: 200, body: JSON.stringify({ items: { '0': ITEM } }) },
    ]);

    await expect(
      client.listNoteOccurrences({ noteId: NOTE_ID, from: '2026-10-01', to: '2026-10-31' }),
    ).rejects.toMatchObject({
      kind: 'invalid-response',
      detail: expect.stringContaining('INVALID_OCCURRENCE_PAGE') as string,
    });
  });

  it('элемент без version — INVALID_OCCURRENCE_PAGE', async () => {
    const { version, ...withoutVersion } = ITEM;

    expect(version).toBe(1);

    const { client } = makeHarness([
      { status: 200, body: JSON.stringify({ items: [withoutVersion] }) },
    ]);

    await expect(
      client.listNoteOccurrences({ noteId: NOTE_ID, from: '2026-10-01', to: '2026-10-31' }),
    ).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('неизвестный enum доезжает до движка, а не отвергается разбором (AD-38)', async () => {
    const { client } = makeHarness([
      {
        status: 200,
        body: JSON.stringify({ items: [{ ...ITEM, status: 'POSTPONED' }] }),
      },
    ]);

    const page = await client.listNoteOccurrences({
      noteId: NOTE_ID,
      from: '2026-10-01',
      to: '2026-10-31',
    });

    expect((page.items[0] as { status: string }).status).toBe('POSTPONED');
  });

  it('не повторяет 404 и отдаёт типизированный отказ (AC2)', async () => {
    const { transport, client } = makeHarness([
      {
        status: 404,
        headers: { 'Content-Type': 'application/problem+json' },
        body: JSON.stringify({ code: 'NOT_FOUND', traceId: 't-404', status: 404 }),
      },
    ]);

    await expect(
      client.listNoteOccurrences({ noteId: NOTE_ID, from: '2026-10-01', to: '2026-10-31' }),
    ).rejects.toMatchObject({ kind: 'problem', code: 'NOT_FOUND', status: 404 });

    expect(transport.requests).toHaveLength(1);
  });

  it('повторяет GET на 503 с тем же запросом', async () => {
    const { transport, client } = makeHarness([
      {
        status: 503,
        headers: { 'Retry-After': '1' },
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', traceId: 't-503' }),
      },
      { status: 200, body: JSON.stringify({ items: [ITEM] }) },
    ]);

    const page = await client.listNoteOccurrences({
      noteId: NOTE_ID,
      from: '2026-10-01',
      to: '2026-10-31',
    });

    expect(page.items).toHaveLength(1);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.url).toBe(transport.requests[0]?.url);
  });

  it('401 — один refresh и одна переигровка того же запроса (AD-36)', async () => {
    let token = 'access-1';
    const onUnauthorized = vi.fn(async () => {
      token = 'access-2';
    });

    const { transport, client } = makeHarness(
      [
        {
          status: 401,
          body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401' }),
        },
        { status: 200, body: JSON.stringify({ items: [] }) },
      ],
      { getAccessToken: () => token, onUnauthorized },
    );

    await client.listNoteOccurrences({
      noteId: NOTE_ID,
      from: '2026-10-01',
      to: '2026-10-31',
    });

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.headers['Authorization']).toBe('Bearer access-2');
    expect(transport.requests[1]?.url).toBe(transport.requests[0]?.url);
  });
});

describe('api client workspaces (E8-S1)', () => {
  const WORKSPACE = {
    id: '01JWORKSPACE000000000000001',
    kind: 'SHARED',
    lifecycle: 'READY',
    name: 'Dacha',
    role: 'OWNER',
    ownerId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    version: 1,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
  };

  function workspacePage(items: readonly unknown[], nextCursor: string | null): string {
    return JSON.stringify({ items, nextCursor });
  }

  function workspaceClient(steps: ConstructorParameters<typeof FakeTransport>[0], options: Partial<ApiClientOptions> = {}) {
    return makeHarness(steps, {
      getAccessToken: () => 'access-1',
      ...options,
    });
  }

  describe('createWorkspace (AC3, AC4, AC6)', () => {
    it('posts the contract body with one Idempotency-Key (AC3)', async () => {
      const { transport, client } = workspaceClient([
        { status: 201, body: JSON.stringify(WORKSPACE) },
      ]);

      const result = await client.createWorkspace({
        id: WORKSPACE.id,
        name: 'Dacha',
        idempotencyKey: '01JIDEMPOTENCY0000000000001',
      });

      expect(result).toEqual({ applied: true, workspace: WORKSPACE });
      expect(transport.requests).toHaveLength(1);

      const request = transport.requests[0];
      expect(request?.method).toBe('POST');
      expect(request?.url).toBe('https://api.test/v1/workspaces');
      expect(request?.headers['Content-Type']).toBe('application/json');
      expect(request?.headers['Authorization']).toBe('Bearer access-1');
      expect(request?.headers['Idempotency-Key']).toBe('01JIDEMPOTENCY0000000000001');
      expect(JSON.parse(request?.body ?? '{}')).toEqual({ id: WORKSPACE.id, name: 'Dacha' });
    });

    it('does not retry the POST on 503 and reports the typed problem (AC5)', async () => {
      const { transport, client } = workspaceClient([
        {
          status: 503,
          headers: { 'Retry-After': '2' },
          body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', traceId: 't-503', status: 503 }),
        },
      ]);

      await expect(
        client.createWorkspace({
          id: WORKSPACE.id,
          name: 'Dacha',
          idempotencyKey: '01JIDEMPOTENCY0000000000001',
        }),
      ).rejects.toMatchObject({ kind: 'problem', code: 'SERVICE_UNAVAILABLE', retryable: true });

      expect(transport.requests).toHaveLength(1);
    });

    it('does not retry a network failure: exactly one attempt (AC5)', async () => {
      const { transport, client } = workspaceClient([{ fail: 'network' }]);

      await expect(
        client.createWorkspace({
          id: WORKSPACE.id,
          name: 'Dacha',
          idempotencyKey: '01JIDEMPOTENCY0000000000001',
        }),
      ).rejects.toMatchObject({ kind: 'network', retryable: true });

      expect(transport.requests).toHaveLength(1);
    });

    it('replays once after 401 with the same key and body (AC6)', async () => {
      let token = 'access-1';
      const onUnauthorized = vi.fn(async () => {
        token = 'access-2';
      });

      const { transport, client } = workspaceClient(
        [
          { status: 401, body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401' }) },
          { status: 201, body: JSON.stringify(WORKSPACE) },
        ],
        { getAccessToken: () => token, onUnauthorized },
      );

      await client.createWorkspace({
        id: WORKSPACE.id,
        name: 'Dacha',
        idempotencyKey: '01JIDEMPOTENCY0000000000001',
      });

      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(transport.requests).toHaveLength(2);
      expect(transport.requests[1]?.headers['Authorization']).toBe('Bearer access-2');
      expect(transport.requests[1]?.headers['Idempotency-Key']).toBe(
        transport.requests[0]?.headers['Idempotency-Key'],
      );
      expect(transport.requests[1]?.body).toBe(transport.requests[0]?.body);
    });

    it('stops at one replay: the second 401 is terminal (AC6)', async () => {
      const onUnauthorized = vi.fn(async () => undefined);
      const { transport, client } = workspaceClient(
        [
          { status: 401, body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401' }) },
          { status: 401, body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401-2' }) },
        ],
        { onUnauthorized },
      );

      await expect(
        client.createWorkspace({
          id: WORKSPACE.id,
          name: 'Dacha',
          idempotencyKey: '01JIDEMPOTENCY0000000000001',
        }),
      ).rejects.toMatchObject({ kind: 'problem', code: 'UNAUTHORIZED' });

      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(transport.requests).toHaveLength(2);
    });

    it('discards the response of a dead generation before parsing it (AC6)', async () => {
      // Поколение читается дважды: до запроса (7) и после ответа (8). Ответ
      // мёртвой сессии не разбирается вовсе — тело намеренно не `Workspace`.
      let reads = 0;
      const { client } = workspaceClient(
        [
          {
            status: 201,
            body: JSON.stringify({ id: 'not-a-workspace' }),
          },
        ],
        {
          getEpoch: () => {
            reads += 1;

            return reads === 1 ? 7 : 8;
          },
        },
      );

      const result = await client.createWorkspace({
        id: WORKSPACE.id,
        name: 'Dacha',
        idempotencyKey: '01JIDEMPOTENCY0000000000001',
      });

      expect(result).toEqual({ applied: false });
    });

    it('rejects a 201 body that does not match Workspace (AD-38)', async () => {
      const { client } = workspaceClient([
        { status: 201, body: JSON.stringify({ id: 'not-a-workspace', name: 'Dacha' }) },
      ]);

      await expect(
        client.createWorkspace({
          id: WORKSPACE.id,
          name: 'Dacha',
          idempotencyKey: '01JIDEMPOTENCY0000000000001',
        }),
      ).rejects.toMatchObject({ kind: 'invalid-response', code: 'INVALID_REQUEST' });
    });

    it('rejects 422 as a typed problem and does not retry (AC3)', async () => {      const { transport, client } = workspaceClient([
        {
          status: 422,
          body: JSON.stringify({ code: 'VALIDATION_FAILED', traceId: 't-422', status: 422 }),
        },
      ]);

      await expect(
        client.createWorkspace({
          id: WORKSPACE.id,
          name: '',
          idempotencyKey: '01JIDEMPOTENCY0000000000001',
        }),
      ).rejects.toMatchObject({ kind: 'problem', code: 'VALIDATION_FAILED', retryable: false });

      expect(transport.requests).toHaveLength(1);
    });
  });

  describe('listAllWorkspaces (AC1)', () => {
    it('reads every page with limit=100, keeps order and drops duplicates (AC1)', async () => {
      const first = { ...WORKSPACE, id: '01JWS000000000000000000000A', name: 'First' };
      const second = { ...WORKSPACE, id: '01JWS000000000000000000000B', name: 'Second' };
      const third = { ...WORKSPACE, id: '01JWS000000000000000000000C', name: 'Third' };

      const { transport, client } = workspaceClient([
        { status: 200, body: workspacePage([first, second], 'cursor-1') },
        { status: 200, body: workspacePage([second, third], null) },
      ]);

      const result = await client.listAllWorkspaces({ maxPages: 1000 });

      expect(result).toEqual({
        applied: true,
        list: { items: [first, second, third], pages: 2 },
      });

      expect(transport.requests).toHaveLength(2);
      expect(transport.requests[0]?.url).toBe(
        'https://api.test/v1/workspaces?limit=100',
      );
      expect(transport.requests[1]?.url).toBe(
        'https://api.test/v1/workspaces?limit=100&cursor=cursor-1',
      );
      expect(transport.requests.every((request) => request.method === 'GET')).toBe(true);
    });

    it('stops at the page limit with a typed refusal instead of looping (AC1)', async () => {
      const page = workspacePage([WORKSPACE], 'same-cursor');
      const steps = Array.from({ length: 1000 }, () => ({ status: 200, body: page }));

      const { transport, client } = workspaceClient(steps);

      await expect(client.listAllWorkspaces({ maxPages: 1000 })).rejects.toMatchObject({
        name: 'WorkspacePageLimitError',
        pages: 1000,
        maxPages: 1000,
        code: 'WORKSPACE_LIST_PAGE_LIMIT',
      });

      // Ровно тысяча запросов, а не бесконечный проход.
      expect(transport.requests).toHaveLength(1000);
      expect(transport.remaining).toBe(0);
    });

    it('discards the whole pass when the generation changes (AC6)', async () => {
      // Первое чтение — до запроса, второе — при разборе ответа.
      let reads = 0;
      const { transport, client } = workspaceClient(
        [
          {
            status: 200,
            body: workspacePage([WORKSPACE], null),
          },
        ],
        {
          getEpoch: () => {
            reads += 1;

            return reads === 1 ? 1 : 2;
          },
        },
      );

      const result = await client.listAllWorkspaces({ maxPages: 1000 });

      expect(result).toEqual({ applied: false });
      expect(transport.requests).toHaveLength(1);
    });

    it('encodes the cursor of the previous page as one value (AC1)', async () => {
      const { transport, client } = workspaceClient([
        { status: 200, body: workspacePage([WORKSPACE], 'a&b=c') },
        { status: 200, body: workspacePage([], null) },
      ]);

      await client.listAllWorkspaces({ maxPages: 10, pageSize: 2 });

      expect(transport.requests[0]?.url).toBe('https://api.test/v1/workspaces?limit=2');
      expect(transport.requests[1]?.url).toBe(
        'https://api.test/v1/workspaces?limit=2&cursor=a%26b%3Dc',
      );
    });

    it('rejects a page that does not match the contract (AD-38)', async () => {
      const { client } = workspaceClient([
        { status: 200, body: JSON.stringify({ items: [{ id: 1 }], nextCursor: null }) },
      ]);

      await expect(client.listAllWorkspaces({ maxPages: 10 })).rejects.toMatchObject({
        kind: 'invalid-response',
      });
    });
  });
});

describe('api client workspace lifecycle (E8-S2)', () => {
  const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
  const WORKSPACE_ID = '01JWORKSPACE000000000000001';
  const WORKSPACE_URL = `https://api.test/v1/workspaces/${WORKSPACE_ID}`;

  const WORKSPACE = {
    id: WORKSPACE_ID,
    kind: 'SHARED',
    lifecycle: 'READY',
    name: 'Dacha',
    role: 'OWNER',
    ownerId: OWNER_ID,
    version: 3,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
  };

  function bodyOf(overrides: Readonly<Record<string, unknown>> = {}): string {
    return JSON.stringify({ ...WORKSPACE, ...overrides });
  }

  function workspaceClient(
    steps: ConstructorParameters<typeof FakeTransport>[0],
    options: Partial<ApiClientOptions> = {},
  ) {
    return makeHarness(steps, { getAccessToken: () => 'access-1', ...options });
  }

  it('sends PATCH with merge-patch and exactly {name, version} (AC1)', async () => {
    const updated = { ...WORKSPACE, name: 'Dacha 2', version: 4 };
    const { transport, client } = workspaceClient([
      { status: 200, body: JSON.stringify(updated) },
    ]);

    const result = await client.updateWorkspace({
      workspaceId: WORKSPACE_ID,
      name: 'Dacha 2',
      version: 3,
    });

    expect(result).toEqual({ applied: true, workspace: updated });
    expect(transport.requests).toHaveLength(1);

    const request = transport.requests[0];
    expect(request?.method).toBe('PATCH');
    expect(request?.url).toBe(WORKSPACE_URL);
    expect(request?.headers['Content-Type']).toBe('application/merge-patch+json');
    expect(request?.headers['Authorization']).toBe('Bearer access-1');
    // Ни одного другого заголовка идемпотентности: контракт его здесь не объявляет.
    expect(request?.headers['Idempotency-Key']).toBeUndefined();
    // Тело сравнивается строкой: порядок ключей и отсутствие лишних полей видны
    // только так (`additionalProperties: false`).
    expect(request?.body).toBe('{"name":"Dacha 2","version":3}');
  });

  it('reads one workspace with GET and no Content-Type at all (AC6, AC1)', async () => {
    const { transport, client } = workspaceClient([
      { status: 200, body: bodyOf() },
    ]);

    const result = await client.getWorkspace({ workspaceId: WORKSPACE_ID });

    expect(result).toEqual({ applied: true, workspace: WORKSPACE });
    expect(transport.requests[0]?.method).toBe('GET');
    expect(transport.requests[0]?.url).toBe(WORKSPACE_URL);
    expect(transport.requests[0]?.headers['Content-Type']).toBeUndefined();
  });

  it('deletes with the mandatory ?version= and parses 202 as DELETING (AC3)', async () => {
    const deleting = { ...WORKSPACE, lifecycle: 'DELETING', version: 4 };
    const { transport, client } = workspaceClient([
      { status: 202, body: JSON.stringify(deleting) },
    ]);

    const result = await client.deleteWorkspace({
      workspaceId: WORKSPACE_ID,
      version: 3,
    });

    expect(result).toEqual({ applied: true, workspace: deleting });
    expect(transport.requests).toHaveLength(1);

    const request = transport.requests[0];
    expect(request?.method).toBe('DELETE');
    expect(request?.url).toBe(`${WORKSPACE_URL}?version=3`);
    expect(request?.body).toBeUndefined();
    // У DELETE нет тела — типа содержимого нет тоже (AC1).
    expect(request?.headers['Content-Type']).toBeUndefined();
  });

  it('does not retry DELETE on 503: one request and the typed problem (AC3)', async () => {
    const { transport, client } = workspaceClient([
      {
        status: 503,
        headers: { 'Retry-After': '2' },
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', traceId: 't-503', status: 503 }),
      },
    ]);

    await expect(
      client.deleteWorkspace({ workspaceId: WORKSPACE_ID, version: 3 }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', retryable: true });

    expect(transport.requests).toHaveLength(1);
  });

  it('does not retry PATCH on 409 CONFLICT: the caller decides, not the client (AC2)', async () => {
    const { transport, client } = workspaceClient([
      {
        status: 409,
        body: JSON.stringify({ code: 'CONFLICT', traceId: 't-409', status: 409 }),
      },
    ]);

    await expect(
      client.updateWorkspace({ workspaceId: WORKSPACE_ID, name: 'Dacha 2', version: 3 }),
    ).rejects.toMatchObject({ code: 'CONFLICT', retryable: false });

    expect(transport.requests).toHaveLength(1);
  });

  it('restores with {version}, an Idempotency-Key and JSON content type (AC5)', async () => {
    const restored = { ...WORKSPACE, version: 8 };
    const { transport, client } = workspaceClient([
      { status: 200, body: JSON.stringify(restored) },
    ]);

    const result = await client.restoreWorkspace({
      workspaceId: WORKSPACE_ID,
      version: 7,
      idempotencyKey: '01JIDEMPOTENCY0000000000001',
    });

    expect(result).toEqual({ applied: true, workspace: restored });

    const request = transport.requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(`${WORKSPACE_URL}/restore`);
    expect(request?.headers['Content-Type']).toBe('application/json');
    expect(request?.headers['Idempotency-Key']).toBe('01JIDEMPOTENCY0000000000001');
    expect(request?.body).toBe('{"version":7}');
  });

  it('passes 410 GONE through as a typed problem and does not retry (AC5)', async () => {
    const { transport, client } = workspaceClient([
      {
        status: 410,
        body: JSON.stringify({ code: 'GONE', traceId: 't-410', status: 410 }),
      },
    ]);

    await expect(
      client.restoreWorkspace({
        workspaceId: WORKSPACE_ID,
        version: 7,
        idempotencyKey: '01JIDEMPOTENCY0000000000001',
      }),
    ).rejects.toMatchObject({ code: 'GONE', retryable: false });

    expect(transport.requests).toHaveLength(1);
  });

  it('discards all four responses of a dead generation before parsing (AC6)', async () => {
    const calls: Array<() => Promise<unknown>> = [];
    const client = (() => {
      let reads = 0;
      const { client: built } = workspaceClient(
        [
          { status: 200, body: JSON.stringify({ id: 'not-a-workspace' }) },
          { status: 200, body: JSON.stringify({ id: 'not-a-workspace' }) },
          { status: 202, body: JSON.stringify({ id: 'not-a-workspace' }) },
          { status: 200, body: JSON.stringify({ id: 'not-a-workspace' }) },
        ],
        {
          getEpoch: () => {
            reads += 1;

            return reads % 2 === 1 ? 7 : 8;
          },
        },
      );

      return built;
    })();

    calls.push(() => client.getWorkspace({ workspaceId: WORKSPACE_ID }));
    calls.push(() =>
      client.updateWorkspace({ workspaceId: WORKSPACE_ID, name: 'Dacha 2', version: 3 }),
    );
    calls.push(() => client.deleteWorkspace({ workspaceId: WORKSPACE_ID, version: 3 }));
    calls.push(() =>
      client.restoreWorkspace({
        workspaceId: WORKSPACE_ID,
        version: 7,
        idempotencyKey: '01JIDEMPOTENCY0000000000001',
      }),
    );

    for (const call of calls) {
      await expect(call()).resolves.toEqual({ applied: false });
    }
  });

  it('keeps application/json for POST with a body (AC1)', async () => {
    const { transport, client } = workspaceClient([
      { status: 201, body: bodyOf({ version: 1 }) },
    ]);

    await client.createWorkspace({
      id: WORKSPACE_ID,
      name: 'Dacha',
      idempotencyKey: '01JIDEMPOTENCY0000000000001',
    });

    expect(transport.requests[0]?.headers['Content-Type']).toBe('application/json');
  });
});

describe('api client workspace members (E8-S3)', () => {
  const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
  const MEMBER_ID = '01KMEMBER0000000000000001';
  const WORKSPACE_ID = '01JWORKSPACE000000000000001';
  const MEMBERS_URL = `https://api.test/v1/workspaces/${WORKSPACE_ID}/members`;
  const MEMBER_URL = `${MEMBERS_URL}/${MEMBER_ID}`;

  const MEMBER = {
    workspaceId: WORKSPACE_ID,
    userId: MEMBER_ID,
    email: 'member@example.test',
    role: 'MEMBER',
    joinedAt: '2026-11-16T09:00:00Z',
  };

  function membersBody(items: readonly unknown[]): string {
    return JSON.stringify({ items });
  }

  function membersClient(
    steps: ConstructorParameters<typeof FakeTransport>[0],
    options: Partial<ApiClientOptions> = {},
  ) {
    return makeHarness(steps, { getAccessToken: () => 'access-1', ...options });
  }

  it('lists members with one GET and no query at all (AC1)', async () => {
    const { transport, client } = membersClient([
      { status: 200, body: membersBody([MEMBER, { ...MEMBER, userId: OWNER_ID, role: 'OWNER' }]) },
    ]);

    const result = await client.listWorkspaceMembers({ workspaceId: WORKSPACE_ID });

    expect(result).toEqual({
      applied: true,
      page: { items: [MEMBER, { ...MEMBER, userId: OWNER_ID, role: 'OWNER' }] },
    });
    expect(transport.requests).toHaveLength(1);

    const request = transport.requests[0];
    expect(request?.method).toBe('GET');
    // Пагинации у операции нет: ни limit, ни cursor, ни второго запроса.
    expect(request?.url).toBe(MEMBERS_URL);
    expect(request?.headers['Content-Type']).toBeUndefined();
    expect(request?.headers['Authorization']).toBe('Bearer access-1');
    expect(request?.body).toBeUndefined();
  });

  it('keeps an unknown role for the model instead of rejecting the page (AD-38)', async () => {
    const guest = { ...MEMBER, role: 'GUEST' };
    const { client } = membersClient([{ status: 200, body: membersBody([guest]) }]);

    const result = await client.listWorkspaceMembers({ workspaceId: WORKSPACE_ID });

    expect(result).toEqual({ applied: true, page: { items: [guest] } });
  });

  it('rejects an item without a required contract field (AC1)', async () => {
    const { client } = membersClient([
      { status: 200, body: membersBody([{ userId: MEMBER_ID }]) },
    ]);

    await expect(
      client.listWorkspaceMembers({ workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ kind: 'invalid-response', retryable: false });
  });

  it('rejects a body without items: {items} is required (AC1)', async () => {
    const { client } = membersClient([
      { status: 200, body: JSON.stringify({ items: null }) },
    ]);

    await expect(
      client.listWorkspaceMembers({ workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('passes 403 on read through instead of turning it into an empty list (AC2)', async () => {
    const { transport, client } = membersClient([
      { status: 403, body: JSON.stringify({ code: 'FORBIDDEN', traceId: 't-403', status: 403 }) },
    ]);

    await expect(
      client.listWorkspaceMembers({ workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', retryable: false });

    expect(transport.requests).toHaveLength(1);
  });

  it('does not retry the members GET on 404 and reports the typed problem', async () => {
    const { transport, client } = membersClient([
      { status: 404, body: JSON.stringify({ code: 'NOT_FOUND', traceId: 't-404', status: 404 }) },
    ]);

    await expect(
      client.listWorkspaceMembers({ workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(transport.requests).toHaveLength(1);
  });

  it('removes a member with one DELETE, no body and no Idempotency-Key (AC3)', async () => {
    const { transport, client } = membersClient([{ status: 204, body: '' }]);

    const result = await client.removeWorkspaceMember({
      workspaceId: WORKSPACE_ID,
      userId: MEMBER_ID,
    });

    expect(result).toEqual({ applied: true });
    expect(transport.requests).toHaveLength(1);

    const request = transport.requests[0];
    expect(request?.method).toBe('DELETE');
    expect(request?.url).toBe(MEMBER_URL);
    // Ни тела, ни ключа, ни типа содержимого: контракт их не объявляет.
    expect(request?.body).toBeUndefined();
    expect(request?.headers['Idempotency-Key']).toBeUndefined();
    expect(request?.headers['Content-Type']).toBeUndefined();
  });

  it('encodes the userId so a slash cannot change the endpoint (AC3)', async () => {
    const { transport, client } = membersClient([{ status: 204, body: '' }]);

    await client.removeWorkspaceMember({
      workspaceId: WORKSPACE_ID,
      userId: '../invitations',
    });

    expect(transport.requests[0]?.url).toBe(
      `${MEMBERS_URL}/${encodeURIComponent('../invitations')}`,
    );
  });

  it('does not retry DELETE on 503: one request and the typed problem (AC4)', async () => {
    const { transport, client } = membersClient([
      {
        status: 503,
        headers: { 'Retry-After': '2' },
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', traceId: 't-503', status: 503 }),
      },
    ]);

    await expect(
      client.removeWorkspaceMember({ workspaceId: WORKSPACE_ID, userId: MEMBER_ID }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', retryable: true });

    expect(transport.requests).toHaveLength(1);
  });

  it.each([
    ['FORBIDDEN', 403],
    ['NOT_FOUND', 404],
    ['CONFLICT', 409],
    ['WORKSPACE_DELETION_IN_PROGRESS', 409],
  ] as const)('does not retry DELETE on %s (%s)', async (code, status) => {
    const { transport, client } = membersClient([
      { status, body: JSON.stringify({ code, traceId: `t-${status}`, status }) },
    ]);

    await expect(
      client.removeWorkspaceMember({ workspaceId: WORKSPACE_ID, userId: MEMBER_ID }),
    ).rejects.toMatchObject({ code });

    expect(transport.requests).toHaveLength(1);
  });

  it('discards both responses of a dead generation before parsing (AD-36)', async () => {
    let reads = 0;
    const { client } = membersClient(
      [
        { status: 200, body: JSON.stringify({ items: 'not-an-array' }) },
        { status: 204, body: '' },
      ],
      {
        getEpoch: () => {
          reads += 1;

          return reads % 2 === 1 ? 7 : 8;
        },
      },
    );

    await expect(
      client.listWorkspaceMembers({ workspaceId: WORKSPACE_ID }),
    ).resolves.toEqual({ applied: false });
    await expect(
      client.removeWorkspaceMember({ workspaceId: WORKSPACE_ID, userId: MEMBER_ID }),
    ).resolves.toEqual({ applied: false });
  });
});

describe('api client workspace invitations (E8-S4)', () => {
  const WORKSPACE_ID = '01JWORKSPACE000000000000001';
  const INVITATION_ID = '01JINVITATION00000000000001';
  const INVITATIONS_URL = `https://api.test/v1/workspaces/${WORKSPACE_ID}/invitations`;
  const INVITATION_URL = `${INVITATIONS_URL}/${INVITATION_ID}`;
  const EMAIL = 'friend@example.test';
  const IDEMPOTENCY_KEY = '01JKEY0000000000000000001';

  const INVITATION = {
    id: INVITATION_ID,
    workspaceId: WORKSPACE_ID,
    email: EMAIL,
    status: 'PENDING',
    expiresAt: '2026-11-23T09:00:00Z',
    createdAt: '2026-11-16T09:00:00Z',
  };

  function invitationsBody(rows: readonly unknown[]): string {
    return JSON.stringify({ items: rows });
  }

  function invitationsClient(
    steps: ConstructorParameters<typeof FakeTransport>[0],
    options: Partial<ApiClientOptions> = {},
  ) {
    return makeHarness(steps, { getAccessToken: () => 'access-1', ...options });
  }

  it('lists invitations with one GET and no query at all (AC5)', async () => {
    const { transport, client } = invitationsClient([
      { status: 200, body: invitationsBody([INVITATION]) },
    ]);

    const result = await client.listWorkspaceInvitations({ workspaceId: WORKSPACE_ID });

    expect(result).toEqual({ applied: true, page: { items: [INVITATION] } });
    expect(transport.requests).toHaveLength(1);

    const request = transport.requests[0];
    expect(request?.method).toBe('GET');
    // Пагинации у операции нет: ни limit, ни cursor, ни второго запроса.
    expect(request?.url).toBe(INVITATIONS_URL);
    expect(request?.headers['Content-Type']).toBeUndefined();
    expect(request?.headers['Authorization']).toBe('Bearer access-1');
    expect(request?.body).toBeUndefined();
  });

  it('keeps an unknown status for the model instead of rejecting the page (AD-38)', async () => {
    const waiting = { ...INVITATION, status: 'WAITING' };
    const { client } = invitationsClient([
      { status: 200, body: invitationsBody([waiting]) },
    ]);

    const result = await client.listWorkspaceInvitations({ workspaceId: WORKSPACE_ID });

    expect(result).toEqual({ applied: true, page: { items: [waiting] } });
  });

  it('parses exactly the contract fields and synthesises no claim token (AC7)', async () => {
    const { client } = invitationsClient([
      { status: 200, body: invitationsBody([INVITATION]) },
    ]);

    const result = await client.listWorkspaceInvitations({ workspaceId: WORKSPACE_ID });
    expect(result.applied).toBe(true);
    if (!result.applied) return;

    // Ровно шесть полей контракта: ни `token`, ни ссылки клиент не добавляет.
    expect(Object.keys(result.page.items[0] ?? {}).sort()).toEqual([
      'createdAt',
      'email',
      'expiresAt',
      'id',
      'status',
      'workspaceId',
    ]);
  });

  it('rejects an item without a required contract field (AC5)', async () => {
    const { client } = invitationsClient([
      { status: 200, body: invitationsBody([{ id: INVITATION_ID }]) },
    ]);

    await expect(
      client.listWorkspaceInvitations({ workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ kind: 'invalid-response', retryable: false });
  });

  it('rejects a body without items: {items} is required (AC5)', async () => {
    const { client } = invitationsClient([
      { status: 200, body: JSON.stringify({ items: null }) },
    ]);

    await expect(
      client.listWorkspaceInvitations({ workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('passes 403 on read through instead of turning it into an empty list (AC5)', async () => {
    const { transport, client } = invitationsClient([
      { status: 403, body: JSON.stringify({ code: 'FORBIDDEN', traceId: 't-403', status: 403 }) },
    ]);

    await expect(
      client.listWorkspaceInvitations({ workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', retryable: false });

    expect(transport.requests).toHaveLength(1);
  });

  it('does not retry the invitations GET on 404 and reports the typed problem', async () => {
    const { transport, client } = invitationsClient([
      { status: 404, body: JSON.stringify({ code: 'NOT_FOUND', traceId: 't-404', status: 404 }) },
    ]);

    await expect(
      client.listWorkspaceInvitations({ workspaceId: WORKSPACE_ID }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(transport.requests).toHaveLength(1);
  });

  it('creates with exactly {email}, an Idempotency-Key and JSON content type (AC2)', async () => {
    const { transport, client } = invitationsClient([
      { status: 201, body: JSON.stringify(INVITATION) },
    ]);

    const result = await client.createWorkspaceInvitation({
      workspaceId: WORKSPACE_ID,
      email: EMAIL,
      idempotencyKey: IDEMPOTENCY_KEY,
    });

    expect(result).toEqual({ applied: true, invitation: INVITATION });
    expect(transport.requests).toHaveLength(1);

    const request = transport.requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(INVITATIONS_URL);
    // Тело — ровно одно поле: `additionalProperties: false` у requestBody.
    expect(request?.body).toBe(JSON.stringify({ email: EMAIL }));
    expect(request?.headers['Content-Type']).toBe('application/json');
    expect(request?.headers['Idempotency-Key']).toBe(IDEMPOTENCY_KEY);
  });

  it('does not rewrite the email it was given (AC1, AC2)', async () => {
    const { transport, client } = invitationsClient([
      { status: 201, body: JSON.stringify(INVITATION) },
    ]);

    await client.createWorkspaceInvitation({
      workspaceId: WORKSPACE_ID,
      email: 'Friend+Tag@Example.COM',
      idempotencyKey: IDEMPOTENCY_KEY,
    });

    expect(transport.requests[0]?.body).toBe(
      JSON.stringify({ email: 'Friend+Tag@Example.COM' }),
    );
  });

  it('requires 201 on create: another 2xx is a contract violation (AC2)', async () => {
    const { client } = invitationsClient([
      { status: 200, body: JSON.stringify(INVITATION) },
    ]);

    await expect(
      client.createWorkspaceInvitation({
        workspaceId: WORKSPACE_ID,
        email: EMAIL,
        idempotencyKey: IDEMPOTENCY_KEY,
      }),
    ).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('does not retry the POST on 503 and reports the typed problem (AC3)', async () => {
    const { transport, client } = invitationsClient([
      {
        status: 503,
        headers: { 'Retry-After': '2' },
        body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE', traceId: 't-503', status: 503 }),
      },
    ]);

    await expect(
      client.createWorkspaceInvitation({
        workspaceId: WORKSPACE_ID,
        email: EMAIL,
        idempotencyKey: IDEMPOTENCY_KEY,
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE', retryable: true });

    expect(transport.requests).toHaveLength(1);
  });

  it('replays the same body and the same key once after a single-flight refresh (AC3)', async () => {
    let refreshes = 0;
    const { transport, client } = invitationsClient(
      [
        { status: 401, body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401', status: 401 }) },
        { status: 201, body: JSON.stringify(INVITATION) },
      ],
      {
        onUnauthorized: async () => {
          refreshes += 1;
        },
      },
    );

    const result = await client.createWorkspaceInvitation({
      workspaceId: WORKSPACE_ID,
      email: EMAIL,
      idempotencyKey: IDEMPOTENCY_KEY,
    });

    expect(result.applied).toBe(true);
    expect(refreshes).toBe(1);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.body).toBe(transport.requests[0]?.body);
    expect(transport.requests[1]?.headers['Idempotency-Key']).toBe(IDEMPOTENCY_KEY);
  });

  it('revokes with one DELETE, no body and no Idempotency-Key (AC6)', async () => {
    const { transport, client } = invitationsClient([{ status: 204, body: '' }]);

    const result = await client.revokeWorkspaceInvitation({
      workspaceId: WORKSPACE_ID,
      invitationId: INVITATION_ID,
    });

    expect(result).toEqual({ applied: true });
    expect(transport.requests).toHaveLength(1);

    const request = transport.requests[0];
    expect(request?.method).toBe('DELETE');
    expect(request?.url).toBe(INVITATION_URL);
    // Ни тела, ни ключа, ни типа содержимого: контракт их не объявляет.
    expect(request?.body).toBeUndefined();
    expect(request?.headers['Idempotency-Key']).toBeUndefined();
    expect(request?.headers['Content-Type']).toBeUndefined();
  });

  it('requires 204 on revoke: another 2xx is not "revoked" (AC6)', async () => {
    const { client } = invitationsClient([{ status: 200, body: '' }]);

    await expect(
      client.revokeWorkspaceInvitation({
        workspaceId: WORKSPACE_ID,
        invitationId: INVITATION_ID,
      }),
    ).rejects.toMatchObject({ kind: 'invalid-response' });
  });

  it('encodes both identifiers so a slash cannot change the endpoint (AC6)', async () => {
    const { transport, client } = invitationsClient([{ status: 204, body: '' }]);

    await client.revokeWorkspaceInvitation({
      workspaceId: '../workspaces',
      invitationId: '../invitations',
    });

    expect(transport.requests[0]?.url).toBe(
      `https://api.test/v1/workspaces/${encodeURIComponent('../workspaces')}/invitations/${encodeURIComponent(
        '../invitations',
      )}`,
    );
  });

  it.each([
    ['FORBIDDEN', 403],
    ['NOT_FOUND', 404],
    ['CONFLICT', 409],
    ['WORKSPACE_DELETION_IN_PROGRESS', 409],
  ] as const)('does not retry DELETE on %s (%s)', async (code, status) => {
    const { transport, client } = invitationsClient([
      { status, body: JSON.stringify({ code, traceId: `t-${status}`, status }) },
    ]);

    await expect(
      client.revokeWorkspaceInvitation({
        workspaceId: WORKSPACE_ID,
        invitationId: INVITATION_ID,
      }),
    ).rejects.toMatchObject({ code });

    expect(transport.requests).toHaveLength(1);
  });

  it('passes IDEMPOTENCY_KEY_REUSED through without a retry (AC3)', async () => {
    const { transport, client } = invitationsClient([
      {
        status: 409,
        body: JSON.stringify({
          code: 'IDEMPOTENCY_KEY_REUSED',
          traceId: 't-409',
          status: 409,
        }),
      },
    ]);

    await expect(
      client.createWorkspaceInvitation({
        workspaceId: WORKSPACE_ID,
        email: EMAIL,
        idempotencyKey: IDEMPOTENCY_KEY,
      }),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED', retryable: false });

    expect(transport.requests).toHaveLength(1);
  });

  it('discards all three responses of a dead generation before parsing (AD-36)', async () => {
    let reads = 0;
    const { client } = invitationsClient(
      [
        { status: 200, body: JSON.stringify({ items: 'not-an-array' }) },
        { status: 201, body: '{"id":"not-an-invitation"}' },
        { status: 204, body: '' },
      ],
      {
        getEpoch: () => {
          reads += 1;

          return reads % 2 === 1 ? 7 : 8;
        },
      },
    );

    await expect(
      client.listWorkspaceInvitations({ workspaceId: WORKSPACE_ID }),
    ).resolves.toEqual({ applied: false });
    await expect(
      client.createWorkspaceInvitation({
        workspaceId: WORKSPACE_ID,
        email: EMAIL,
        idempotencyKey: IDEMPOTENCY_KEY,
      }),
    ).resolves.toEqual({ applied: false });
    await expect(
      client.revokeWorkspaceInvitation({
        workspaceId: WORKSPACE_ID,
        invitationId: INVITATION_ID,
      }),
    ).resolves.toEqual({ applied: false });
  });
});

/**
 * Приём приглашения (E8-S5, AC3, AC4, AC5; AD-13, AD-36, AD-38, AD-48).
 *
 * Доказывается ровно то, что решает клиент: тело из одного поля, отсутствие
 * ключа идемпотентности, обязательный `200`, терминальность `403`/`409`/`410`,
 * один refresh на `401` и отказ от разбора ответа мёртвой сессии. Токен в
 * сообщениях отказа не появляется — это отдельный тест с маркерным значением.
 */
describe('accept invitation (E8-S5)', () => {
  const ACCEPT_URL = 'https://api.test/v1/invitations/accept';
  const TOKEN = 'MarkerToken0123456789abcdefghijklmnop';
  const WORKSPACE_ID = '01JWORKSPACE000000000000001';
  const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

  const ACCEPTED: Workspace = {
    id: WORKSPACE_ID,
    kind: 'SHARED',
    lifecycle: 'READY',
    name: 'Дача',
    role: 'MEMBER',
    ownerId: OWNER_ID,
    version: 3,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
  };

  function acceptClient(
    steps: ConstructorParameters<typeof FakeTransport>[0],
    options: Partial<ApiClientOptions> = {},
  ) {
    return makeHarness(steps, {
      getAccessToken: () => 'access-1',
      ...options,
    });
  }

  it('sends exactly {token} with JSON content type and no Idempotency-Key (AC3)', async () => {
    const { transport, client } = acceptClient([
      { status: 200, body: JSON.stringify(ACCEPTED) },
    ]);

    const result = await client.acceptInvitation({ token: TOKEN });

    expect(result).toEqual({ applied: true, workspace: ACCEPTED });
    expect(transport.requests).toHaveLength(1);

    const request = transport.requests[0];
    expect(request?.method).toBe('POST');
    // Токена в URL нет: путь — литерал, а значение уходит телом (AC3).
    expect(request?.url).toBe(ACCEPT_URL);
    expect(request?.body).toBe(JSON.stringify({ token: TOKEN }));
    expect(request?.headers['Content-Type']).toBe('application/json');
    expect(request?.headers['Authorization']).toBe('Bearer access-1');
    // Ключа идемпотентности у операции нет: контракт его не объявляет.
    expect(request?.headers['Idempotency-Key']).toBeUndefined();
  });

  it('does not rewrite the token it was given (AC3)', async () => {
    const { transport, client } = acceptClient([
      { status: 200, body: JSON.stringify(ACCEPTED) },
    ]);

    await client.acceptInvitation({ token: `  ${TOKEN}  ` });

    expect(transport.requests[0]?.body).toBe(
      JSON.stringify({ token: `  ${TOKEN}  ` }),
    );
  });

  it('requires 200: another 2xx is a contract violation (AC3)', async () => {
    const { client } = acceptClient([
      { status: 201, body: JSON.stringify(ACCEPTED) },
    ]);

    await expect(client.acceptInvitation({ token: TOKEN })).rejects.toMatchObject({
      kind: 'invalid-response',
    });
  });

  it('rejects a 200 that does not match Workspace (AD-38)', async () => {
    const { client } = acceptClient([
      { status: 200, body: JSON.stringify({ id: WORKSPACE_ID }) },
    ]);

    await expect(client.acceptInvitation({ token: TOKEN })).rejects.toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
    });
  });

  it('does not retry the POST on a network failure (AC4, AD-48)', async () => {
    const { transport, client } = acceptClient([{ fail: 'network' }]);

    await expect(client.acceptInvitation({ token: TOKEN })).rejects.toMatchObject({
      kind: 'network',
    });

    // Ровно одна попытка: онлайн-мутация не повторяется автоматически.
    expect(transport.requests).toHaveLength(1);
    expect(transport.remaining).toBe(0);
  });

  it.each([
    ['FORBIDDEN', 403],
    ['EMAIL_NOT_VERIFIED', 403],
    ['CONFLICT', 409],
    ['WORKSPACE_DELETION_IN_PROGRESS', 409],
    ['GONE', 410],
  ] as const)('does not retry the POST on %s (%s)', async (code, status) => {
    const { transport, client } = acceptClient([
      { status, body: JSON.stringify({ code, traceId: `t-${status}`, status }) },
    ]);

    await expect(client.acceptInvitation({ token: TOKEN })).rejects.toMatchObject({
      code,
      retryable: false,
    });

    expect(transport.requests).toHaveLength(1);
  });

  it('does not retry the POST on 503 and reports the typed problem (AC4)', async () => {
    const { transport, client } = acceptClient([
      {
        status: 503,
        headers: { 'Retry-After': '2' },
        body: JSON.stringify({
          code: 'SERVICE_UNAVAILABLE',
          traceId: 't-503',
          status: 503,
        }),
      },
    ]);

    await expect(client.acceptInvitation({ token: TOKEN })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
    });

    // `shouldRetry('POST', …)` ложно при любом отказе: повтор — жест (AD-48).
    expect(transport.requests).toHaveLength(1);
  });

  it('401 — one refresh and exactly one replay with the same body (AC4)', async () => {
    let refreshed = 0;
    const { transport, client } = acceptClient(
      [
        { status: 401, body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401', status: 401 }) },
        { status: 200, body: JSON.stringify(ACCEPTED) },
      ],
      {
        onUnauthorized: async () => {
          refreshed += 1;
        },
      },
    );

    const result = await client.acceptInvitation({ token: TOKEN });

    expect(result).toEqual({ applied: true, workspace: ACCEPTED });
    expect(refreshed).toBe(1);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.body).toBe(transport.requests[0]?.body);
    expect(transport.requests[1]?.url).toBe(transport.requests[0]?.url);
  });

  it('a second 401 is terminal: no third attempt (AC4)', async () => {
    let refreshed = 0;
    const { transport, client } = acceptClient(
      [
        { status: 401, body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-401', status: 401 }) },
        { status: 401, body: JSON.stringify({ code: 'UNAUTHORIZED', traceId: 't-402', status: 401 }) },
      ],
      {
        onUnauthorized: async () => {
          refreshed += 1;
        },
      },
    );

    await expect(client.acceptInvitation({ token: TOKEN })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });

    expect(refreshed).toBe(1);
    expect(transport.requests).toHaveLength(2);
  });

  it('discards a dead-generation response before parsing (AD-36)', async () => {
    let reads = 0;
    const { transport, client } = acceptClient(
      [{ status: 200, body: JSON.stringify({ id: 'not-a-workspace' }) }],
      {
        getEpoch: () => {
          reads += 1;

          return reads % 2 === 1 ? 7 : 8;
        },
      },
    );

    // Даже «битое» тело не разбирается: ответ принадлежит мёртвой сессии.
    await expect(client.acceptInvitation({ token: TOKEN })).resolves.toEqual({
      applied: false,
    });
    expect(transport.requests).toHaveLength(1);
  });

  it('never puts the token into an error message or detail (AC5, AD-39)', async () => {
    const { client } = acceptClient([
      {
        status: 403,
        body: JSON.stringify({
          code: 'FORBIDDEN',
          traceId: 't-403',
          status: 403,
          detail: 'invitation belongs to another account',
        }),
      },
    ]);

    const caught = await client.acceptInvitation({ token: TOKEN }).catch((error) => error);

    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).not.toContain(TOKEN);
    expect((caught as ApiError).detail ?? '').not.toContain(TOKEN);
    expect(JSON.stringify((caught as ApiError).raw ?? {})).not.toContain(TOKEN);
  });
});

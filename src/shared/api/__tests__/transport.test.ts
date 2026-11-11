import { describe, expect, it, vi } from 'vitest';

import {
  createFetchTransport,
  delay,
  getHeader,
  parseRetryAfterMs,
  TransportError,
  type HttpRequest,
} from '../transport';

/**
 * Транспорт: `{ status, headers, text }`, таймаут и `AbortSignal` (AC3).
 *
 * Никакой сети: `fetch` подставляется фейком, а таймаут проверяется на
 * подставленных часах (`vi.useFakeTimers`) — реальных ожиданий в тестах нет.
 */

interface ResponseLike {
  status: number;
  headers: { forEach(callback: (value: string, key: string) => void): void };
  text(): Promise<string>;
}

function responseLike(
  status: number,
  body: string,
  headers: Record<string, string> = {},
  onText?: () => Promise<string>,
): ResponseLike {
  return {
    status,
    headers: {
      forEach: (callback) => {
        for (const [key, value] of Object.entries(headers)) callback(value, key);
      },
    },
    text: onText ?? (async () => body),
  };
}

function fakeFetch(
  reply: (url: string, init: RequestInit) => ResponseLike | Promise<ResponseLike>,
): { fetch: typeof globalThis.fetch; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];

  const fetchImpl = async (url: string, init: RequestInit = {}): Promise<Response> => {
    calls.push({ url, init });
    return (await reply(url, init)) as unknown as Response;
  };

  return { fetch: fetchImpl as unknown as typeof globalThis.fetch, calls };
}

describe('fetch transport', () => {
  it('returns status, lowercased headers and text without parsing the body (AC3)', async () => {
    const { fetch } = fakeFetch(() =>
      responseLike(200, '{"ok":true}', { ETag: '"ncb1.x"', 'Content-Type': 'application/json' }),
    );

    const response = await createFetchTransport({ fetch }).request({
      method: 'GET',
      url: 'https://api.example/v1/notes/01JN/content',
    });

    expect(response.status).toBe(200);
    expect(response.text).toBe('{"ok":true}');
    expect(getHeader(response.headers, 'ETag')).toBe('"ncb1.x"');
    expect(getHeader(response.headers, 'content-type')).toBe('application/json');
  });

  it('distinguishes 304 from 200 without reading a body (AC3)', async () => {
    const readBody = vi.fn(async () => {
      throw new Error('304 must not be read as a body');
    });
    const { fetch } = fakeFetch(() =>
      responseLike(304, '', { ETag: '"ncb1.x"' }, readBody),
    );

    const response = await createFetchTransport({ fetch }).request({
      method: 'GET',
      url: 'https://api.example/v1/notes/01JN/content',
      headers: { 'If-None-Match': '"ncb1.x"' },
    });

    expect(response.status).toBe(304);
    expect(response.text).toBe('');
    expect(readBody).not.toHaveBeenCalled();
  });

  it('passes method, headers and body through unchanged', async () => {
    const { fetch, calls } = fakeFetch(() => responseLike(201, '{}'));

    await createFetchTransport({ fetch }).request({
      method: 'POST',
      url: 'https://api.example/v1/workspaces',
      headers: { Authorization: 'Bearer secret' },
      body: '{"name":"x"}',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBe('{"name":"x"}');
    expect(calls[0]?.init.headers).toEqual({ Authorization: 'Bearer secret' });
  });

  it('rejects with an aborted error when the caller aborts (AC5)', async () => {
    const { fetch } = fakeFetch(
      () =>
        new Promise<ResponseLike>((_resolve, reject) => {
          setTimeout(() => reject(new Error('aborted')), 0);
        }),
    );

    const controller = new AbortController();
    const transport = createFetchTransport({ fetch });

    const promise = transport.request({
      method: 'GET',
      url: 'https://api.example/v1/me',
      signal: controller.signal,
    });

    controller.abort();

    await expect(promise).rejects.toBeInstanceOf(TransportError);
    await expect(promise).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('rejects an already aborted request without calling fetch', async () => {
    const { fetch, calls } = fakeFetch(() => responseLike(200, '{}'));
    const controller = new AbortController();
    controller.abort();

    await expect(
      createFetchTransport({ fetch }).request({
        method: 'GET',
        url: 'https://api.example/v1/me',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ kind: 'aborted' });

    expect(calls).toHaveLength(0);
  });

  it('times out on the injected clock and reports a timeout error (AC3)', async () => {
    vi.useFakeTimers();
    try {
      const { fetch } = fakeFetch(
        (_url, init) =>
          new Promise<ResponseLike>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              reject(new Error('aborted by the transport'));
            });
          }),
      );

      const transport = createFetchTransport({ fetch, timeoutMs: 50 });
      const promise = transport.request({
        method: 'GET',
        url: 'https://api.example/v1/me',
      });
      const assertion = expect(promise).rejects.toMatchObject({ kind: 'timeout' });

      await vi.advanceTimersByTimeAsync(50);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a network failure as a retryable transport error', async () => {
    const { fetch } = fakeFetch(() => {
      throw new TypeError('fetch failed');
    });

    await expect(
      createFetchTransport({ fetch }).request({
        method: 'GET',
        url: 'https://api.example/v1/me',
      }),
    ).rejects.toMatchObject({ kind: 'network' });
  });

  it('parses Retry-After seconds into milliseconds (AC5)', () => {
    expect(parseRetryAfterMs({ 'retry-after': '2' })).toBe(2000);
    expect(parseRetryAfterMs({ 'retry-after': '0' })).toBe(0);
    expect(parseRetryAfterMs({})).toBeUndefined();
    expect(parseRetryAfterMs({ 'retry-after': 'Wed, 21 Oct 2015 07:28:00 GMT' })).toBeUndefined();
  });

  it('exposes an abortable delay for retries (AC5)', async () => {
    const controller = new AbortController();
    const promise = delay(1000, controller.signal);
    controller.abort();

    await expect(promise).rejects.toMatchObject({ kind: 'aborted' });

    await expect(delay(0)).resolves.toBeUndefined();
  });

  it('never logs the request body or credentials (AC3)', async () => {
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
      vi.spyOn(console, method as 'log'),
    );

    try {
      const { fetch } = fakeFetch(() => responseLike(200, '{}'));

      await createFetchTransport({ fetch }).request({
        method: 'POST',
        url: 'https://api.example/v1/workspaces',
        headers: { Authorization: 'Bearer secret-token' },
        body: '{"secret":"payload"}',
      });

      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('keeps the request factory typed for GET only call sites', () => {
    const request: HttpRequest = {
      method: 'GET',
      url: 'https://api.example/v1/notes/01JN/content',
    };

    expect(request.method).toBe('GET');
  });
});

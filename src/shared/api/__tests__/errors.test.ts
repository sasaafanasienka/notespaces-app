import { describe, expect, it } from 'vitest';

import {
  ApiError,
  classifyApiError,
  classifyProblemCode,
  isProblemCode,
  parseProblemResponse,
  PROBLEM_CODES,
  readEtag,
  type ProblemCode,
  type ProblemResponse,
} from '../errors';

/**
 * `application/problem+json` → типизированная ошибка (AC4, AD-38).
 *
 * Требование «на каждый `Problem.code` из сгенерированного enum есть тест»
 * выполнено механически: таблица строится из `PROBLEM_CODES`, а отдельный тест
 * доказывает, что массив покрывает весь union контракта и не содержит лишних
 * значений. Тест на неизвестный код проверяет главное: он не маппится в
 * существующий, а становится `UNSUPPORTED`.
 */

function problemResponse(
  code: string,
  extra: { status?: number; traceId?: string; detail?: string; headers?: Record<string, string> } = {},
): ProblemResponse {
  const body: Record<string, unknown> = {
    type: 'https://notespaces.example/problems/request',
    title: 'Request failed',
    status: extra.status ?? 400,
    code,
    traceId: extra.traceId ?? 'trace-1',
  };
  if (extra.detail !== undefined) body['detail'] = extra.detail;

  return {
    status: extra.status ?? 400,
    headers: extra.headers ?? { 'content-type': 'application/problem+json' },
    text: JSON.stringify(body),
  };
}

describe('problem parsing', () => {
  it('covers every generated Problem code exactly once (AC4)', () => {
    // Компилятор доказывает покрытие: если в контракте появится код, которого
    // нет в PROBLEM_CODES, `Missing` перестанет быть `never` и присваивание
    // `true` перестанет компилироваться.
    type Missing = Exclude<ProblemCode, (typeof PROBLEM_CODES)[number]>;
    type Extra = Exclude<(typeof PROBLEM_CODES)[number], ProblemCode>;
    const coversEveryCode: Missing extends never ? true : false = true;
    const hasNoExtraCodes: Extra extends never ? true : false = true;

    expect(coversEveryCode).toBe(true);
    expect(hasNoExtraCodes).toBe(true);
    expect(new Set(PROBLEM_CODES).size).toBe(PROBLEM_CODES.length);
    expect(PROBLEM_CODES.length).toBe(36);
  });

  it.each(PROBLEM_CODES.map((code) => [code]))(
    'parses the %s problem code',
    (code) => {
      const error = parseProblemResponse(problemResponse(code));

      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({
        kind: 'problem',
        code,
        status: 400,
        traceId: 'trace-1',
      });
    },
  );

  it('turns an unknown code into UNSUPPORTED instead of mapping it (AC4)', () => {
    const error = parseProblemResponse(
      problemResponse('QUOTA_EXHAUSTED', { status: 409 }),
    );

    expect(error.kind).toBe('problem');
    expect(error.code).toBe('UNSUPPORTED');
    expect(error.status).toBe(409);
    expect(error.raw?.['code']).toBe('QUOTA_EXHAUSTED');
    expect(isProblemCode(error.raw?.['code'])).toBe(false);
  });

  it('turns an unparsable body into UNSUPPORTED and keeps the status', () => {
    const error = parseProblemResponse({
      status: 502,
      headers: {},
      text: '<html>bad gateway</html>',
    });

    expect(error).toMatchObject({
      kind: 'problem',
      code: 'UNSUPPORTED',
      status: 502,
      traceId: '',
    });
    expect(error.detail).toContain('502');
  });

  it('marks 404 and 409 as not retryable, 429 and 503 as retryable (AC4)', () => {
    expect(
      parseProblemResponse(problemResponse('NOT_FOUND', { status: 404 })),
    ).toMatchObject({ kind: 'problem', code: 'NOT_FOUND', retryable: false });

    expect(
      parseProblemResponse(problemResponse('CONFLICT', { status: 409 })),
    ).toMatchObject({ kind: 'problem', code: 'CONFLICT', retryable: false });

    expect(
      parseProblemResponse(problemResponse('RATE_LIMITED', { status: 429 })),
    ).toMatchObject({ kind: 'problem', code: 'RATE_LIMITED', retryable: true });

    expect(
      parseProblemResponse(
        problemResponse('SERVICE_UNAVAILABLE', { status: 503 }),
      ),
    ).toMatchObject({
      kind: 'problem',
      code: 'SERVICE_UNAVAILABLE',
      retryable: true,
    });
  });

  it('reads Retry-After from headers, not from the body (AC5)', () => {
    const error = parseProblemResponse(
      problemResponse('RATE_LIMITED', {
        status: 429,
        headers: { 'retry-after': '2' },
      }),
    );

    expect(error.retryAfterMs).toBe(2000);
  });

  it('keeps unknown problem fields in raw (AD-38)', () => {
    const error = parseProblemResponse({
      status: 422,
      headers: {},
      text: JSON.stringify({
        code: 'VALIDATION_FAILED',
        traceId: 'trace-2',
        errors: [{ path: 'email', code: 'INVALID', message: 'bad' }],
        futureField: 'kept',
      }),
    });

    expect(error.raw?.['futureField']).toBe('kept');
    expect(error.raw?.['errors']).toEqual([
      { path: 'email', code: 'INVALID', message: 'bad' },
    ]);
  });

  it('carries detail only when the server sent it', () => {
    expect(
      parseProblemResponse(problemResponse('FORBIDDEN', { status: 403 })).detail,
    ).toBeUndefined();

    expect(
      parseProblemResponse(
        problemResponse('FORBIDDEN', { status: 403, detail: 'no access' }),
      ).detail,
    ).toBe('no access');
  });
});

describe('ApiError factories', () => {
  it('builds a retryable network error', () => {
    const error = ApiError.network(new Error('offline'));

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ kind: 'network', retryable: true });
    expect(error.origin).toBeInstanceOf(Error);
  });

  it('builds a non-retryable aborted error', () => {
    expect(ApiError.aborted()).toMatchObject({
      kind: 'aborted',
      retryable: false,
    });
  });

  it('builds an INVALID_REQUEST-class error for a contract violation (AC7)', () => {
    expect(ApiError.invalidResponse(200, '200 response without ETag')).toMatchObject({
      kind: 'invalid-response',
      code: 'INVALID_REQUEST',
      status: 200,
      retryable: false,
    });
  });

  it('exposes no ETag as undefined, not as an empty string (AC7)', () => {
    expect(readEtag({ etag: '"ncb1.x"' })).toBe('"ncb1.x"');
    expect(readEtag({ etag: '  ' })).toBeUndefined();
    expect(readEtag({})).toBeUndefined();
  });
});

describe('typed failure classes for 2.0.0 (E11-S1, AC5; FR11)', () => {
  it('classifies lease, saved-version, lifecycle, auth, upgrade and limit codes', () => {
    expect(classifyProblemCode('LEASE_BUSY')).toBe('lease-busy');
    expect(classifyProblemCode('LEASE_EXPIRED')).toBe('lease-lost');
    expect(classifyProblemCode('LEASE_STALE_FENCE')).toBe('lease-lost');
    expect(classifyProblemCode('SAVED_REVISION_CONFLICT')).toBe('saved-revision-conflict');
    expect(classifyProblemCode('NOTE_BUSY')).toBe('delete-busy');
    expect(classifyProblemCode('NOTE_GENERATION_STALE')).toBe('lifecycle');
    expect(classifyProblemCode('ACCESS_REVOKED')).toBe('auth');
    expect(classifyProblemCode('UPGRADE_REQUIRED')).toBe('upgrade');
    expect(classifyProblemCode('UNSUPPORTED_PROTOCOL')).toBe('protocol');
    expect(classifyProblemCode('DOCUMENT_SCHEMA_INVALID')).toBe('schema');
    expect(classifyProblemCode('MESSAGE_TOO_LARGE')).toBe('limit');
    expect(classifyProblemCode('SERVICE_UNAVAILABLE')).toBe('retryable');
    expect(classifyProblemCode('IDEMPOTENCY_KEY_REUSED')).toBe('idempotency');
    expect(classifyProblemCode('UNSUPPORTED')).toBe('unsupported');
  });

  it('classifies transport failures separately from problem codes', () => {
    expect(classifyApiError(ApiError.network())).toBe('network');
    expect(classifyApiError(ApiError.aborted())).toBe('aborted');
    expect(classifyApiError(ApiError.invalidResponse(200, 'bad'))).toBe('invalid-response');
    expect(
      classifyApiError(
        ApiError.problem({ code: 'LEASE_BUSY', status: 409, traceId: 'trace' }),
      ),
    ).toBe('lease-busy');
    expect(
      classifyApiError(
        ApiError.problem({ code: 'UPGRADE_REQUIRED', status: 426, traceId: 'trace' }),
      ),
    ).toBe('upgrade');
  });
});

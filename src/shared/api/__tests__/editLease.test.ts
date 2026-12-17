import { describe, expect, it } from 'vitest';

import { createApiClient, type ApiClientOptions } from '../client';
import { ApiError } from '../errors';
import { FakeTransport } from './fakeTransport';

/**
 * Онлайн-операции edit lease (E11-S2; AD-56): acquire и release идут на `/v2`,
 * не в outbox; `LEASE_BUSY` остаётся типизированным `Problem` с держателем.
 */

const NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const EDIT_SESSION_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5Y1';
const REQUEST_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5Y2';
const ACQUIRE_URL = `https://api.test/v2/notes/${NOTE_ID}/lease/acquire`;
const RELEASE_URL = `https://api.test/v2/notes/${NOTE_ID}/lease/release`;

const LEASE = {
  noteId: NOTE_ID,
  fence: 1,
  holderUserId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y3',
  editSessionId: EDIT_SESSION_ID,
  noteGeneration: 1,
  workspaceAuthorizationEpoch: 1,
  acquiredAt: '2026-12-16T00:00:00.000Z',
  expiresAt: '2026-12-16T00:00:30.000Z',
};

function makeHarness(
  steps: ConstructorParameters<typeof FakeTransport>[0],
  options: Partial<ApiClientOptions> = {},
) {
  const transport = new FakeTransport(steps);
  const client = createApiClient({
    transport,
    apiOrigin: 'https://api.test/v1',
    apiV2Origin: 'https://api.test/v2',
    getAccessToken: () => 'access-1',
    sleep: async () => undefined,
    random: () => 0.5,
    ...options,
  });

  return { transport, client };
}

describe('edit lease acquire/release (E11-S2)', () => {
  it('acquires on /v2 with editSessionId/requestId and parses the grant', async () => {
    const { transport, client } = makeHarness([
      { status: 200, body: JSON.stringify({ lease: LEASE, duplicate: false }) },
    ]);

    const result = await client.acquireNoteLease({
      noteId: NOTE_ID,
      editSessionId: EDIT_SESSION_ID,
      requestId: REQUEST_ID,
    });

    expect(transport.requests).toHaveLength(1);
    const request = transport.requests[0];
    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(ACQUIRE_URL);
    expect(request?.headers['Authorization']).toBe('Bearer access-1');
    expect(request?.body).toBe(
      JSON.stringify({ editSessionId: EDIT_SESSION_ID, requestId: REQUEST_ID }),
    );
    expect(result).toEqual({ lease: LEASE, duplicate: false });
  });

  it('omits requestId when the caller did not pass one', async () => {
    const { transport, client } = makeHarness([
      { status: 200, body: JSON.stringify({ lease: LEASE, duplicate: true }) },
    ]);

    await client.acquireNoteLease({ noteId: NOTE_ID, editSessionId: EDIT_SESSION_ID });

    expect(transport.requests[0]?.body).toBe(
      JSON.stringify({ editSessionId: EDIT_SESSION_ID }),
    );
  });

  it('rejects a grant body that does not match LeaseGrantResult', async () => {
    const { client } = makeHarness([
      { status: 200, body: JSON.stringify({ lease: { ...LEASE, fence: 0 }, duplicate: false }) },
    ]);

    await expect(
      client.acquireNoteLease({ noteId: NOTE_ID, editSessionId: EDIT_SESSION_ID }),
    ).rejects.toMatchObject({ kind: 'invalid-response', retryable: false });
  });

  it('keeps LEASE_BUSY typed and never retries the POST', async () => {
    const body = JSON.stringify({
      type: 'about:blank',
      title: 'Busy',
      status: 409,
      code: 'LEASE_BUSY',
      traceId: 'trace-lease-1',
      details: { currentHolder: LEASE },
    });
    const { transport, client } = makeHarness([{ status: 409, body }]);

    const error = await client
      .acquireNoteLease({ noteId: NOTE_ID, editSessionId: EDIT_SESSION_ID })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'problem', code: 'LEASE_BUSY', status: 409 });
    expect((error as ApiError).raw).toMatchObject({ details: { currentHolder: LEASE } });
    expect(transport.requests).toHaveLength(1);
  });

  it('releases with the current editSessionId/fence on /v2 and expects 204', async () => {
    const { transport, client } = makeHarness([{ status: 204, body: '' }]);

    await client.releaseNoteLease({
      noteId: NOTE_ID,
      editSessionId: EDIT_SESSION_ID,
      fence: 1,
    });

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.method).toBe('POST');
    expect(transport.requests[0]?.url).toBe(RELEASE_URL);
    expect(transport.requests[0]?.body).toBe(
      JSON.stringify({ editSessionId: EDIT_SESSION_ID, fence: 1 }),
    );
  });

  it('rejects a release response other than 204 as a contract violation', async () => {
    const { client } = makeHarness([{ status: 200, body: '{}' }]);

    await expect(
      client.releaseNoteLease({ noteId: NOTE_ID, editSessionId: EDIT_SESSION_ID, fence: 1 }),
    ).rejects.toMatchObject({ kind: 'invalid-response', retryable: false });
  });

  it('does not automatically retry a network failure on acquire', async () => {
    const { transport, client } = makeHarness([{ fail: 'network' }]);

    await expect(
      client.acquireNoteLease({ noteId: NOTE_ID, editSessionId: EDIT_SESSION_ID }),
    ).rejects.toMatchObject({ kind: 'network' });
    expect(transport.requests).toHaveLength(1);
  });
});

describe('edit lease renew and observation (E11-S3)', () => {
  const OBSERVATION = {
    noteId: NOTE_ID,
    state: 'BUSY',
    lease: LEASE,
    savedRevision: 3,
    noteGeneration: 1,
    serverTime: '2026-12-16T00:00:05.000Z',
  };

  it('renews on /v2 with editSessionId/fence/requestId and parses the new grant', async () => {
    const { transport, client } = makeHarness([
      {
        status: 200,
        body: JSON.stringify({
          lease: { ...LEASE, expiresAt: '2026-12-16T00:00:40.000Z' },
          duplicate: false,
        }),
      },
    ]);

    const result = await client.renewNoteLease({
      noteId: NOTE_ID,
      editSessionId: EDIT_SESSION_ID,
      fence: 1,
      requestId: REQUEST_ID,
    });

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.method).toBe('POST');
    expect(transport.requests[0]?.url).toBe(
      `https://api.test/v2/notes/${NOTE_ID}/lease/renew`,
    );
    expect(transport.requests[0]?.body).toBe(
      JSON.stringify({
        editSessionId: EDIT_SESSION_ID,
        fence: 1,
        requestId: REQUEST_ID,
      }),
    );
    expect(result.lease.expiresAt).toBe('2026-12-16T00:00:40.000Z');
  });

  it('keeps a typed LEASE_EXPIRED rejection on renew without retrying', async () => {
    const body = JSON.stringify({
      type: 'about:blank',
      title: 'Expired',
      status: 409,
      code: 'LEASE_EXPIRED',
      traceId: 'trace-lease-2',
    });
    const { transport, client } = makeHarness([{ status: 409, body }]);

    await expect(
      client.renewNoteLease({
        noteId: NOTE_ID,
        editSessionId: EDIT_SESSION_ID,
        fence: 1,
        requestId: REQUEST_ID,
      }),
    ).rejects.toMatchObject({ code: 'LEASE_EXPIRED', status: 409 });
    expect(transport.requests).toHaveLength(1);
  });

  it('observes the lease with GET and parses LeaseObservation', async () => {
    const { transport, client } = makeHarness([
      { status: 200, body: JSON.stringify(OBSERVATION) },
    ]);

    const result = await client.observeNoteLease({ noteId: NOTE_ID });

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]?.method).toBe('GET');
    expect(transport.requests[0]?.url).toBe(
      `https://api.test/v2/notes/${NOTE_ID}/lease`,
    );
    expect(result).toEqual(OBSERVATION);
  });

  it('rejects an observation body that violates the contract', async () => {
    const { client } = makeHarness([
      {
        status: 200,
        body: JSON.stringify({ ...OBSERVATION, state: 'MAYBE', serverTime: undefined }),
      },
    ]);

    await expect(client.observeNoteLease({ noteId: NOTE_ID })).rejects.toMatchObject({
      kind: 'invalid-response',
      retryable: false,
    });
  });
});

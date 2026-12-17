import { describe, expect, it } from 'vitest';

import { createApiClient, type ApiClientOptions } from '../client';
import { ApiError } from '../errors';
import { FakeTransport } from './fakeTransport';

const NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const EDIT_SESSION_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5Y1';
const REQUEST_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5Y2';
const URL = `https://api.test/v2/notes/${NOTE_ID}/first-saved-version`;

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

const NOTE = {
  id: NOTE_ID,
  workspaceId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y4',
  type: 'TEXT',
  lifecycle: 'READY',
  noteGeneration: 1,
  contentSchemaVersion: 1,
  version: 2,
  createdBy: '01K8E9J6DGNQ4X2ZH4T7W3C5Y3',
  createdAt: '2026-12-16T00:00:00.000Z',
  updatedAt: '2026-12-16T00:00:00.000Z',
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

describe('first-saved-version API (E11-S6)', () => {
  it('posts editSessionId/requestId/update to the v2 barrier and parses the result', async () => {
    const result = {
      note: NOTE,
      lease: LEASE,
      savedRevision: 1,
      stateVector: 'AQID',
      duplicate: false,
    };
    const { transport, client } = makeHarness([
      { status: 200, body: JSON.stringify(result) },
    ]);

    const received = await client.saveFirstNoteVersion({
      noteId: NOTE_ID,
      editSessionId: EDIT_SESSION_ID,
      requestId: REQUEST_ID,
      update: 'AQEC',
    });

    expect(transport.requests).toHaveLength(1);
    expect(transport.requests[0]).toMatchObject({
      method: 'POST',
      url: URL,
      headers: { Authorization: 'Bearer access-1' },
    });
    expect(transport.requests[0]?.body).toBe(
      JSON.stringify({
        editSessionId: EDIT_SESSION_ID,
        requestId: REQUEST_ID,
        update: 'AQEC',
      }),
    );
    expect(received).toEqual(result);
  });

  it('rejects an invalid FirstSavedVersionResult', async () => {
    const { client } = makeHarness([
      {
        status: 200,
        body: JSON.stringify({
          note: NOTE,
          lease: LEASE,
          savedRevision: 0,
          stateVector: 'AQID',
          duplicate: false,
        }),
      },
    ]);

    await expect(
      client.saveFirstNoteVersion({
        noteId: NOTE_ID,
        editSessionId: EDIT_SESSION_ID,
        requestId: REQUEST_ID,
        update: 'AQEC',
      }),
    ).rejects.toMatchObject({ kind: 'invalid-response', retryable: false });
  });

  it('keeps NOTE_NOT_READY typed and does not retry the POST', async () => {
    const body = JSON.stringify({
      type: 'about:blank',
      title: 'Not ready',
      status: 409,
      code: 'NOTE_NOT_READY',
      traceId: 'trace-first-version-1',
    });
    const { transport, client } = makeHarness([{ status: 409, body }]);

    const error = await client
      .saveFirstNoteVersion({
        noteId: NOTE_ID,
        editSessionId: EDIT_SESSION_ID,
        requestId: REQUEST_ID,
        update: 'AQEC',
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind: 'problem', code: 'NOTE_NOT_READY', status: 409 });
    expect(transport.requests).toHaveLength(1);
  });
});

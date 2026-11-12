/**
 * Загрузка контента целиком: `GET` → guard'ы → снапшот → заголовок (AC3–AC6).
 *
 * Здесь проверяется склейка, а не части: настоящая база (`openTestDatabase`),
 * настоящий `shared/api`-клиент поверх `FakeTransport`, настоящий писатель
 * заголовка. Сеть не нужна и запрещена: ответы объявляет тест.
 *
 * Покрытые правила AC3: `If-None-Match` уходит сохранённым strong-валидатором;
 * `304` не применяет контент и обновляет только `last_used_at`; `200`
 * применяется и сохраняет новый ETag; `404`/`409` терминальны и типизированы;
 * `429`/`503` не становятся «недоступностью» (их повторяет клиент); ответ
 * сверх лимита отвергается до декодирования.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { ApiError, createApiClient, type ApiClient } from '@/shared/api';
import { EMPTY_DOCUMENTS, ETAG_VECTORS } from '@/shared/api/__tests__/contractFixtures';
import { FakeTransport, type FakeStep } from '@/shared/api/__tests__/fakeTransport';
import { CONTENT_MAX_BASE64_CHARS } from '@/shared/config';
import type { Db } from '@/shared/lib/storage';
import { insertMany } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { ContentError, loadNoteContent } from '../bootstrap';
import { Base64Error, decodeBase64, encodeBase64 } from '../codec/base64';
import { readSnapshot, readSnapshotMeta, writeSnapshot } from '../snapshot/snapshotRepository';
import { readNoteContentState, resetContentAvailability } from '../state';
import { createTitleWriter, type TitleWriter } from '../title/titleWriter';

const NOTE_ID = ETAG_VECTORS[0]?.noteId ?? '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const GENERATION = 3;
const STRONG_ETAG = ETAG_VECTORS[0]?.etag ?? '"ncb1.placeholder"';
const FRESH_ETAG = ETAG_VECTORS[1]?.etag ?? '"ncb1.fresh"';
const TEXT_UPDATE = decodeBase64(EMPTY_DOCUMENTS[0]?.updateBase64 ?? '');

let db: Db | undefined;
let writer: TitleWriter | undefined;
let clock = 1_000;

afterEach(async () => {
  resetContentAvailability();
  writer?.dispose();
  writer = undefined;
  await db?.close();
  db = undefined;
  clock = 1_000;
});

async function setup(): Promise<Db> {
  db = await openTestDatabase();
  await insertMany(db.driver, [
    {
      id: NOTE_ID,
      workspaceId: 'ws-test',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: GENERATION,
      version: 1,
      updatedAt: '2026-11-12T00:00:00.000Z',
    },
  ]);
  writer = createTitleWriter({
    openDatabase: async () => ({ driver: (db as Db).driver }),
  });

  return db;
}

function makeClient(steps: readonly FakeStep[]): { transport: FakeTransport; client: ApiClient } {
  const transport = new FakeTransport(steps);
  const client = createApiClient({
    transport,
    apiOrigin: 'https://staging.invalid/v1',
    sleep: async () => undefined,
    random: () => 0,
  });

  return { transport, client };
}

/** Полный state update документа с заголовком. */
function updateWithTitle(title: string): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, TEXT_UPDATE);
  if (title.length > 0) {
    doc.getText('title').insert(0, title);
  }
  doc.getXmlFragment('body');

  return encodeBase64(Y.encodeStateAsUpdate(doc));
}

function contentBody(
  overrides: {
    readonly update?: string;
    readonly noteGeneration?: number;
    readonly schemaVersion?: number;
    readonly noteType?: 'TEXT' | 'CHECKLIST';
  } = {},
): string {
  const noteType = overrides.noteType ?? 'TEXT';
  const fixture = noteType === 'CHECKLIST' ? EMPTY_DOCUMENTS[1] : EMPTY_DOCUMENTS[0];

  return JSON.stringify({
    noteId: NOTE_ID,
    noteGeneration: overrides.noteGeneration ?? GENERATION,
    schemaVersion: overrides.schemaVersion ?? 1,
    stateVector: fixture?.stateVectorBase64 ?? 'AQEC',
    update: overrides.update ?? fixture?.updateBase64 ?? '',
  });
}

function problemBody(code: string, status: number): string {
  return JSON.stringify({
    type: 'about:blank',
    title: code,
    status,
    code,
    traceId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
  });
}

async function readTitle(database: Db): Promise<string | null> {
  const rows = await database.driver.getAll<{ title: string | null }>(
    'SELECT title FROM notes WHERE id = ?',
    [NOTE_ID],
  );

  return rows[0]?.title ?? null;
}

describe('loadNoteContent: 200 applies content and writes the snapshot (AC3, AC5)', () => {
  it('writes (note_id, generation, state, applied_seq 0, etag, last_used_at)', async () => {
    const database = await setup();
    const { client, transport } = makeClient([
      {
        status: 200,
        headers: { etag: STRONG_ETAG },
        body: contentBody({ update: updateWithTitle('Контент из staging') }),
      },
    ]);

    const result = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer, now: () => clock },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    expect(result).toMatchObject({
      kind: 'applied',
      etag: STRONG_ETAG,
      title: 'Контент из staging',
    });

    const snapshot = await readSnapshot(database.driver, NOTE_ID, GENERATION);

    expect(snapshot?.appliedSeq).toBe(0);
    expect(snapshot?.etag).toBe(STRONG_ETAG);
    expect(snapshot?.lastUsedAt).toBe(clock);
    expect(snapshot?.state.length).toBeGreaterThan(0);

    if (result.kind === 'applied') {
      expect(snapshot?.state.length).toBe(result.stateBytes);
    }

    // Первая загрузка: условного заголовка нет — валидатора ещё не было.
    expect(transport.requests[0]?.headers['if-none-match']).toBeUndefined();

    await writer?.flush();
    expect(await readTitle(database)).toBe('Контент из staging');
    expect(await readNoteContentState(database.driver, NOTE_ID, GENERATION)).toBe('loaded');
  });
});

describe('loadNoteContent: conditional GET (AC3)', () => {
  it('sends the stored validator in strong form, applies no content and restores a missing title', async () => {
    const database = await setup();
    const storedState = decodeBase64(updateWithTitle('Старый заголовок'));

    await writeSnapshot(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      state: storedState,
      etag: STRONG_ETAG,
      lastUsedAt: 10,
    });

    const { client, transport } = makeClient([
      { status: 304, headers: { etag: STRONG_ETAG } },
    ]);

    clock = 5_000;
    const result = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer, now: () => clock },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    expect(result).toEqual({ kind: 'not-modified', etag: STRONG_ETAG });
    expect(transport.requests[0]?.headers['If-None-Match']).toBe(STRONG_ETAG);

    const snapshot = await readSnapshot(database.driver, NOTE_ID, GENERATION);

    expect(snapshot?.lastUsedAt).toBe(5_000);
    expect(Array.from(snapshot?.state ?? new Uint8Array(0))).toEqual(Array.from(storedState));
    expect(snapshot?.etag).toBe(STRONG_ETAG);

    await writer?.flush();
    // Контент не применён (байты снапшота те же), но заголовок — производная
    // колонка, и он доводится из снапшота: без этого строка с потерянной когда-то
    // записью навсегда осталась бы с плейсхолдером (E2-S5, AC5, AD-47).
    expect(await readTitle(database)).toBe('Старый заголовок');
  });

  it('keeps an already written title on 304 instead of overwriting it', async () => {
    const database = await setup();
    await writeSnapshot(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      state: decodeBase64(updateWithTitle('Заголовок из снапшота')),
      etag: STRONG_ETAG,
      lastUsedAt: 10,
    });
    await database.driver.run('UPDATE notes SET title = ? WHERE id = ?', [
      'Заголовок из базы',
      NOTE_ID,
    ]);

    const { client } = makeClient([{ status: 304, headers: { etag: STRONG_ETAG } }]);

    await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer, now: () => clock },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );
    await writer?.flush();

    expect(await readTitle(database)).toBe('Заголовок из базы');
  });

  it('stores the new validator after a 200 so the next request is conditional', async () => {
    const database = await setup();
    await writeSnapshot(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      state: decodeBase64(updateWithTitle('Старый')),
      etag: STRONG_ETAG,
      lastUsedAt: 10,
    });

    const { client } = makeClient([
      {
        status: 200,
        headers: { etag: FRESH_ETAG },
        body: contentBody({ update: updateWithTitle('Новый') }),
      },
    ]);

    await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer, now: () => clock },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    expect((await readSnapshotMeta(database.driver, NOTE_ID, GENERATION))?.etag).toBe(
      FRESH_ETAG,
    );
  });
});

describe('loadNoteContent: terminal refusals (AC3, AD-38)', () => {
  it('marks the content unavailable on 404 and writes nothing', async () => {
    const database = await setup();
    const { client } = makeClient([
      {
        status: 404,
        headers: { 'content-type': 'application/problem+json' },
        body: problemBody('NOT_FOUND', 404),
      },
    ]);

    const result = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    expect(result).toEqual({
      kind: 'unavailable',
      reason: 'NOT_FOUND',
      code: 'NOT_FOUND',
    });
    expect(await readSnapshotMeta(database.driver, NOTE_ID, GENERATION)).toBeNull();
    expect(await readNoteContentState(database.driver, NOTE_ID, GENERATION)).toBe('unavailable');

    await writer?.flush();
    expect(await readTitle(database)).toBeNull();
  });

  it('marks the content unavailable on 409 and writes nothing', async () => {
    const database = await setup();
    const { client } = makeClient([
      {
        status: 409,
        headers: { 'content-type': 'application/problem+json' },
        body: problemBody('CONFLICT', 409),
      },
    ]);

    const result = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    expect(result).toEqual({ kind: 'unavailable', reason: 'CONFLICT', code: 'CONFLICT' });
    expect(await readSnapshotMeta(database.driver, NOTE_ID, GENERATION)).toBeNull();
  });

  it('keeps retryable failures retryable instead of marking the content unavailable (AC3)', async () => {
    const database = await setup();
    const { client, transport } = makeClient([
      {
        status: 503,
        headers: { 'content-type': 'application/problem+json' },
        body: problemBody('SERVICE_UNAVAILABLE', 503),
      },
      {
        status: 503,
        headers: { 'content-type': 'application/problem+json' },
        body: problemBody('SERVICE_UNAVAILABLE', 503),
      },
      {
        status: 503,
        headers: { 'content-type': 'application/problem+json' },
        body: problemBody('SERVICE_UNAVAILABLE', 503),
      },
    ]);

    const failure = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).retryable).toBe(true);
    // Клиент повторил запрос сам (E2-S1), и только потом отказ дошёл сюда.
    expect(transport.requests).toHaveLength(3);
    expect(await readSnapshotMeta(database.driver, NOTE_ID, GENERATION)).toBeNull();
    expect(await readNoteContentState(database.driver, NOTE_ID, GENERATION)).toBe('missing');
  });
});

describe('loadNoteContent: generation and schema guards (AC4, AD-35, AD-43)', () => {
  it('rejects a content generation that differs from the projection', async () => {
    const database = await setup();
    const { client } = makeClient([
      {
        status: 200,
        headers: { etag: STRONG_ETAG },
        body: contentBody({ noteGeneration: GENERATION + 1 }),
      },
    ]);

    const result = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    expect(result).toEqual({
      kind: 'unavailable',
      reason: 'GENERATION_MISMATCH',
      code: null,
    });
    expect(await readSnapshotMeta(database.driver, NOTE_ID, GENERATION)).toBeNull();
    await writer?.flush();
    expect(await readTitle(database)).toBeNull();
  });

  it('rejects a note type that differs from the projection', async () => {
    const database = await setup();
    const { client } = makeClient([
      {
        status: 200,
        headers: { etag: STRONG_ETAG },
        body: contentBody({ noteType: 'CHECKLIST' }),
      },
    ]);

    const result = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    expect(result).toMatchObject({ kind: 'unavailable', reason: 'TYPE_MISMATCH' });
    expect(await readSnapshotMeta(database.driver, NOTE_ID, GENERATION)).toBeNull();
  });

  it('rejects an unsupported schema version', async () => {
    const database = await setup();
    const { client } = makeClient([
      {
        status: 200,
        headers: { etag: STRONG_ETAG },
        body: contentBody({ schemaVersion: 2 }),
      },
    ]);

    const result = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    expect(result).toMatchObject({ kind: 'unavailable', reason: 'SCHEMA_UNSUPPORTED' });
    expect(await readSnapshotMeta(database.driver, NOTE_ID, GENERATION)).toBeNull();
  });
});

describe('loadNoteContent: contract limits (AC3)', () => {
  it('rejects a base64 body above CONTENT_MAX_BASE64_CHARS before decoding', async () => {
    const database = await setup();
    const { client } = makeClient([
      {
        status: 200,
        headers: { etag: STRONG_ETAG },
        body: contentBody({ update: 'A'.repeat(CONTENT_MAX_BASE64_CHARS + 1) }),
      },
    ]);

    const failure = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ContentError);
    expect((failure as ContentError).code).toBe('CONTENT_TOO_LARGE');
    expect(await readSnapshotMeta(database.driver, NOTE_ID, GENERATION)).toBeNull();
    // Отказ лимита — не «контент недоступен»: состояние остаётся «не скачано».
    expect(await readNoteContentState(database.driver, NOTE_ID, GENERATION)).toBe('missing');
  });

  it('rejects non-canonical base64 with the codec error', async () => {
    const database = await setup();
    const { client } = makeClient([
      {
        status: 200,
        headers: { etag: STRONG_ETAG },
        body: contentBody({ update: 'AQ-E' }),
      },
    ]);

    const failure = await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Base64Error);
    expect((failure as Base64Error).code).toBe('INVALID_ALPHABET');
    expect(await readSnapshotMeta(database.driver, NOTE_ID, GENERATION)).toBeNull();
  });
});

describe('content availability registry (AC7)', () => {
  it('forgets every terminal mark when the store is wiped', async () => {
    const database = await setup();
    const { client } = makeClient([
      {
        status: 404,
        headers: { 'content-type': 'application/problem+json' },
        body: problemBody('NOT_FOUND', 404),
      },
    ]);

    await loadNoteContent(
      { client, openDatabase: async () => ({ driver: database.driver }), titleWriter: writer },
      { noteId: NOTE_ID, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    expect(await readNoteContentState(database.driver, NOTE_ID, GENERATION)).toBe(
      'unavailable',
    );

    resetContentAvailability();

    expect(await readNoteContentState(database.driver, NOTE_ID, GENERATION)).toBe('missing');
  });

  it('tells "loaded" from "missing" by the snapshot row alone, without network', async () => {
    const database = await setup();

    expect(await readNoteContentState(database.driver, NOTE_ID, GENERATION)).toBe('missing');

    await writeSnapshot(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      state: TEXT_UPDATE,
      etag: STRONG_ETAG,
      lastUsedAt: 1,
    });

    expect(await readNoteContentState(database.driver, NOTE_ID, GENERATION)).toBe('loaded');
    // Другая generation — другая строка: контент для неё ещё не скачан (AD-35).
    expect(await readNoteContentState(database.driver, NOTE_ID, GENERATION + 1)).toBe(
      'missing',
    );
  });
});

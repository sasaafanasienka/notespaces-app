/**
 * Локальный hydrate первой страницы: seed previews без сети после уже
 * сохранённого снапшота (через публичный `loadNoteContent`, без deep-import
 * репозитория — AD-50).
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createApiClient,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from '@/shared/api';
import { loadNoteContent, resetContentAvailability } from '@/shared/lib/content';
import { insertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  buildFirstPageHydrateTargets,
  clearLocalHydrateSession,
  hydrateLocalNotePreviews,
  joinHydrateTargetsKey,
  mergeLocalHydratePreviews,
  mergePrefetchSeedIds,
  resolveLocalHydrateReady,
} from '../contentLocalHydrate';
import { NOTES_PAGE_SIZE } from '../types';

const NOTE_A = '01JHYDRATE000000000000000A';
const NOTE_B = '01JHYDRATE000000000000000B';
const GENERATION = 2;
const ETAG = '"ncb1.hydrate"';

let db: Db | undefined;

afterEach(async () => {
  resetContentAvailability();
  await db?.close();
  db = undefined;
});

function documentWithBody(text: string): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = 1;
  const meta = doc.getMap<unknown>('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'TEXT');
  doc.getText('title').insert(0, 'T');
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);

  return doc;
}

function contentBody(noteId: string, text: string): string {
  const doc = documentWithBody(text);

  return JSON.stringify({
    noteId,
    noteGeneration: GENERATION,
    schemaVersion: 1,
    stateVector: Buffer.from(Y.encodeStateVector(doc)).toString('base64'),
    update: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
    savedRevision: 1,
  });
}

class OneShotTransport implements HttpTransport {
  constructor(
    private readonly status: number,
    private readonly body: string,
  ) {}

  async request(_request: HttpRequest): Promise<HttpResponse> {
    return {
      status: this.status,
      headers: { etag: ETAG },
      text: this.body,
    };
  }
}

function note(id: string, generation = GENERATION) {
  return { id, noteGeneration: generation };
}

describe('buildFirstPageHydrateTargets / joinHydrateTargetsKey', () => {
  it('ключ стабилен к перестановке того же множества', () => {
    const a = [{ noteId: NOTE_A, noteGeneration: 1 }, { noteId: NOTE_B, noteGeneration: 2 }];
    const b = [{ noteId: NOTE_B, noteGeneration: 2 }, { noteId: NOTE_A, noteGeneration: 1 }];

    expect(joinHydrateTargetsKey(a)).toBe(joinHydrateTargetsKey(b));
  });

  it('ключ меняется при смене id или generation', () => {
    expect(
      joinHydrateTargetsKey([{ noteId: NOTE_A, noteGeneration: 1 }]),
    ).not.toBe(joinHydrateTargetsKey([{ noteId: NOTE_A, noteGeneration: 2 }]));
    expect(joinHydrateTargetsKey([])).toBe('');
  });

  it('loadMore не меняет hydrate-цели первой страницы', () => {
    const drafts = [note('draft-1')];
    const firstPage = Array.from({ length: NOTES_PAGE_SIZE }, (_, index) =>
      note(`page-${String(index).padStart(2, '0')}`),
    );
    const afterLoadMore = [...firstPage, note('page-extra-1'), note('page-extra-2')];

    const before = buildFirstPageHydrateTargets(drafts, firstPage, NOTES_PAGE_SIZE);
    const after = buildFirstPageHydrateTargets(drafts, afterLoadMore, NOTES_PAGE_SIZE);

    expect(before).toEqual(after);
    expect(joinHydrateTargetsKey(before)).toBe(joinHydrateTargetsKey(after));
    expect(before).toHaveLength(1 + NOTES_PAGE_SIZE);
  });
});

describe('resolveLocalHydrateReady / mergeLocalHydratePreviews / clear', () => {
  it('ready: пустые targets / null workspace; после первого hydrate — и при смене ключа (delete)', () => {
    const targets = [{ noteId: NOTE_A, noteGeneration: 1 }];
    const key = joinHydrateTargetsKey(targets);
    const afterDelete = [{ noteId: NOTE_B, noteGeneration: 1 }];

    expect(
      resolveLocalHydrateReady({
        workspaceId: null,
        hydrateTargets: targets,
        hydratedKey: null,
      }),
    ).toBe(true);

    expect(
      resolveLocalHydrateReady({
        workspaceId: 'ws',
        hydrateTargets: [],
        hydratedKey: null,
      }),
    ).toBe(true);

    expect(
      resolveLocalHydrateReady({
        workspaceId: 'ws',
        hydrateTargets: targets,
        hydratedKey: null,
      }),
    ).toBe(false);

    expect(
      resolveLocalHydrateReady({
        workspaceId: 'ws',
        hydrateTargets: targets,
        hydratedKey: key,
      }),
    ).toBe(true);

    // Delete меняет first-page key — скелетоны не включаем, re-seed в фоне.
    expect(
      resolveLocalHydrateReady({
        workspaceId: 'ws',
        hydrateTargets: afterDelete,
        hydratedKey: key,
      }),
    ).toBe(true);
  });

  it('merge не затирает non-empty preview пустой строкой', () => {
    const previous = new Map([[NOTE_A, 'from-network'], [NOTE_B, '']]);
    const seeded = new Map([[NOTE_A, ''], [NOTE_B, 'from-local'], ['c', 'new']]);

    const merged = mergeLocalHydratePreviews(previous, seeded);

    expect(merged.get(NOTE_A)).toBe('from-network');
    expect(merged.get(NOTE_B)).toBe('from-local');
    expect(merged.get('c')).toBe('new');
  });

  it('clearLocalHydrateSession обнуляет карту и ключ — ready снова false на targets', () => {
    const targets = [{ noteId: NOTE_A, noteGeneration: 1 }];
    const cleared = clearLocalHydrateSession();

    expect(cleared.previews.size).toBe(0);
    expect(cleared.hydratedKey).toBeNull();
    expect(
      resolveLocalHydrateReady({
        workspaceId: 'ws-next',
        hydrateTargets: targets,
        hydratedKey: cleared.hydratedKey,
      }),
    ).toBe(false);
  });
});

describe('mergePrefetchSeedIds', () => {
  it('seed окна: first-page, затем visible без дублей', () => {
    expect(mergePrefetchSeedIds(['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c']);
    expect(mergePrefetchSeedIds([], ['x'])).toEqual(['x']);
    expect(mergePrefetchSeedIds(['x'], [])).toEqual(['x']);
  });
});

describe('hydrateLocalNotePreviews', () => {
  it('сидит preview из локального снапшота без повторного HTTP', async () => {
    db = await openTestDatabase();
    await insertMany(db.driver, [
      {
        id: NOTE_A,
        workspaceId: 'ws-hydrate',
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: GENERATION,
        version: 1,
        updatedAt: '2026-11-19T00:00:00.000Z',
      },
      {
        id: NOTE_B,
        workspaceId: 'ws-hydrate',
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: GENERATION,
        version: 1,
        updatedAt: '2026-11-19T00:00:01.000Z',
      },
    ]);

    const client = createApiClient({
      transport: new OneShotTransport(200, contentBody(NOTE_A, 'Hydrated locally')),
      apiOrigin: 'https://staging.invalid/v1',
      sleep: async () => undefined,
      random: () => 0,
    });
    const openDatabase = async () => db as Db;

    await loadNoteContent(
      { client, openDatabase },
      { noteId: NOTE_A, noteType: 'TEXT', noteGeneration: GENERATION },
    );

    const map = await hydrateLocalNotePreviews(openDatabase, [
      { noteId: NOTE_A, noteGeneration: GENERATION },
      { noteId: NOTE_B, noteGeneration: GENERATION },
    ]);

    expect(map.get(NOTE_A)).toBe('Hydrated locally');
    expect(map.get(NOTE_B)).toBe('');
  });

  it('пустые targets → пустая карта; отказ openDatabase → пустая карта', async () => {
    await expect(hydrateLocalNotePreviews(async () => db as Db, [])).resolves.toEqual(
      new Map(),
    );

    await expect(
      hydrateLocalNotePreviews(
        async () => {
          throw new Error('db down');
        },
        [{ noteId: NOTE_A, noteGeneration: GENERATION }],
      ),
    ).resolves.toEqual(new Map());
  });
});

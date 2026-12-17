import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '../../db/driver';
import { openNodeDatabase } from '../../db/nodeDriver';
import { openDatabase } from '../../db/openDatabase';
import * as storageApi from '../../index';
import { toNoteProjection, type NoteRow } from '../noteMapping';
import {
  count,
  countTrash,
  insertMany,
  listAfter,
  listByIds,
  listByWorkspace,
  listTrash,
  upsertMany,
} from '../notesRepository';
import type { ListNotesOptions, NoteInput } from '../types';

/**
 * Тесты репозитория заметок на настоящем SQLite через `nodeDriver` (AC1–AC5,
 * AC9): без устройства, `expo-sqlite`, нативного модуля и сети.
 *
 * База — файл во временном каталоге: у `:memory:` другой режим журнала, а
 * поведение должно совпадать с приложением (WAL на файле).
 */

const WORKSPACE_A = 'ws-a';
const WORKSPACE_B = 'ws-b';
const BASE_UPDATED_AT = '2026-01-01T00:00:00.000Z';
const MINUTE_MS = 60_000;
const FAKE_UNSUPPORTED_ROW: NoteRow = {
  id: 'note-unknown-enums',
  workspace_id: WORKSPACE_A,
  title: null,
  type: 'AUDIO',
  lifecycle: 'ZOMBIE',
  note_generation: 1,
  version: 3,
  raw_json: '{"id":"note-unknown-enums"}',
  updated_at: BASE_UPDATED_AT,
};

const openedDatabases: Db[] = [];
const temporaryDirectories: string[] = [];

async function openTestDatabase(): Promise<Db> {
  const directory = await mkdtemp(join(tmpdir(), 'notespaces-notes-'));
  temporaryDirectories.push(directory);

  const handle = await openNodeDatabase(join(directory, 'notespaces.db'));
  const db = await openDatabase(handle);
  openedDatabases.push(db);

  return db;
}

afterEach(async () => {
  while (openedDatabases.length > 0) {
    const db = openedDatabases.pop();
    await db?.close();
  }
  while (temporaryDirectories.length > 0) {
    const directory = temporaryDirectories.pop();
    if (directory !== undefined) {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

function updatedAtBefore(minutes: number): string {
  return new Date(Date.parse(BASE_UPDATED_AT) - minutes * MINUTE_MS).toISOString();
}

function makeNote(overrides: Partial<NoteInput> & { id: string }): NoteInput {
  return {
    workspaceId: WORKSPACE_A,
    type: 'TEXT',
    lifecycle: 'READY',
    noteGeneration: 1,
    version: 1,
    updatedAt: BASE_UPDATED_AT,
    title: null,
    ...overrides,
  };
}

/** Ожидаемый порядок списка: `updated_at DESC, id DESC`. */
function compareKeysDescending(
  left: { updatedAt: string; id: string },
  right: { updatedAt: string; id: string },
): number {
  if (left.updatedAt !== right.updatedAt) {
    return left.updatedAt < right.updatedAt ? 1 : -1;
  }
  if (left.id === right.id) {
    return 0;
  }
  return left.id < right.id ? 1 : -1;
}

interface Walk {
  readonly ids: string[];
  readonly pages: number;
  readonly cursors: Array<string | null>;
}

/** Проходит список до `nextCursor === null` — так же, как это делает UI. */
async function walkAllPages(
  db: Db,
  workspaceId: string,
  options: ListNotesOptions = {},
): Promise<Walk> {
  const ids: string[] = [];
  const cursors: Array<string | null> = [];
  let cursor: string | null = null;
  let pages = 0;

  do {
    const page = await listByWorkspace(db.driver, workspaceId, { ...options, cursor });
    pages += 1;
    ids.push(...page.rows.map((row) => row.id));
    cursors.push(page.nextCursor);
    cursor = page.nextCursor;

    if (pages > 100) {
      throw new Error('Pagination does not terminate');
    }
  } while (cursor !== null);

  return { ids, pages, cursors };
}

describe('listByWorkspace', () => {
  it('returns the first page of 50 rows in updated_at DESC, id DESC order (AC1)', async () => {
    const db = await openTestDatabase();
    const notes = Array.from({ length: 120 }, (_, index) =>
      makeNote({ id: `note-${index}`, updatedAt: updatedAtBefore(index) }),
    );
    await insertMany(db.driver, notes);

    const page = await listByWorkspace(db.driver, WORKSPACE_A);
    const expected = [...notes].sort(compareKeysDescending).slice(0, 50);

    expect(page.rows).toHaveLength(50);
    expect(page.rows.map((row) => row.id)).toEqual(expected.map((note) => note.id));
    expect(page.nextCursor).not.toBeNull();
  });

  it('walks 1000 rows in 20 pages of 50 without duplicates or gaps (AC2)', async () => {
    const db = await openTestDatabase();
    const notes = Array.from({ length: 1000 }, (_, index) =>
      makeNote({ id: `note-${index}`, updatedAt: updatedAtBefore(index) }),
    );
    await insertMany(db.driver, notes);

    const expectedIds = [...notes].sort(compareKeysDescending).map((note) => note.id);
    const firstPass = await walkAllPages(db, WORKSPACE_A, { limit: 50 });

    expect(firstPass.pages).toBe(20);
    expect(firstPass.ids).toHaveLength(1000);
    expect(new Set(firstPass.ids).size).toBe(1000);
    expect(firstPass.ids).toEqual(expectedIds);
    expect(firstPass.cursors.at(-1)).toBeNull();

    const secondPass = await walkAllPages(db, WORKSPACE_A, { limit: 50 });
    expect(secondPass.ids).toEqual(firstPass.ids);
    expect(await count(db.driver, WORKSPACE_A)).toBe(firstPass.ids.length);
  });

  it('resolves rows with equal updated_at by id and never repeats them (AC2)', async () => {
    const db = await openTestDatabase();
    const notes = Array.from({ length: 30 }, (_, index) =>
      makeNote({ id: `same-${String(index).padStart(2, '0')}` }),
    );
    await insertMany(db.driver, notes);

    const walk = await walkAllPages(db, WORKSPACE_A, { limit: 7 });
    const expectedIds = [...notes].sort(compareKeysDescending).map((note) => note.id);

    expect(walk.pages).toBe(5);
    expect(walk.ids).toEqual(expectedIds);
    expect(new Set(walk.ids).size).toBe(30);
    expect(walk.cursors.at(-1)).toBeNull();
  });

  it('defaults limit to 50 and clamps it to 1…200 (AC1)', async () => {
    const db = await openTestDatabase();
    const notes = Array.from({ length: 300 }, (_, index) =>
      makeNote({ id: `note-${index}`, updatedAt: updatedAtBefore(index) }),
    );
    await insertMany(db.driver, notes);

    expect((await listByWorkspace(db.driver, WORKSPACE_A)).rows).toHaveLength(50);
    expect((await listByWorkspace(db.driver, WORKSPACE_A, { limit: 500 })).rows).toHaveLength(200);
    expect((await listByWorkspace(db.driver, WORKSPACE_A, { limit: 201 })).rows).toHaveLength(200);
    expect((await listByWorkspace(db.driver, WORKSPACE_A, { limit: 0 })).rows).toHaveLength(1);
    expect((await listByWorkspace(db.driver, WORKSPACE_A, { limit: -5 })).rows).toHaveLength(1);
    expect((await listByWorkspace(db.driver, WORKSPACE_A, { limit: Number.NaN })).rows).toHaveLength(
      50,
    );
  });

  it('returns an opaque cursor and rejects a tampered one (AC1)', async () => {
    const db = await openTestDatabase();
    const notes = Array.from({ length: 5 }, (_, index) =>
      makeNote({ id: `note-${index}`, updatedAt: updatedAtBefore(index) }),
    );
    await insertMany(db.driver, notes);

    const page = await listByWorkspace(db.driver, WORKSPACE_A, { limit: 2 });
    const cursor = page.nextCursor;

    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(cursor).not.toContain(BASE_UPDATED_AT);
    expect(cursor).not.toContain('note-0');
    expect(() => JSON.parse(cursor ?? '')).toThrow();

    await expect(listByWorkspace(db.driver, WORKSPACE_A, { cursor: '!!!' })).rejects.toThrow(
      'Invalid notes page cursor',
    );
    await expect(listByWorkspace(db.driver, WORKSPACE_A, { cursor: 'YWJj' })).rejects.toThrow(
      'Invalid notes page cursor',
    );
  });

  it('round-trips cursors for non-ASCII ids (AC1)', async () => {
    const db = await openTestDatabase();
    const ids = ['заметка-1', 'note-ü', 'note-🙂-1'];
    await insertMany(
      db.driver,
      ids.map((id, index) => makeNote({ id, updatedAt: updatedAtBefore(index) })),
    );

    const walk = await walkAllPages(db, WORKSPACE_A, { limit: 1 });

    expect(walk.ids).toEqual(ids);
    expect(walk.ids).toHaveLength(await count(db.driver, WORKSPACE_A));
  });

  it('returns an empty page with no cursor for an empty workspace (AC1)', async () => {
    const db = await openTestDatabase();

    const page = await listByWorkspace(db.driver, WORKSPACE_A);

    expect(page.rows).toHaveLength(0);
    expect(page.nextCursor).toBeNull();
    expect(await count(db.driver, WORKSPACE_A)).toBe(0);
  });
});

describe('count', () => {
  it('scopes reading and counting to one workspace and agrees on totals (AC3)', async () => {
    const db = await openTestDatabase();
    await insertMany(db.driver, [
      makeNote({ id: 'a-1', updatedAt: updatedAtBefore(0) }),
      makeNote({ id: 'a-2', updatedAt: updatedAtBefore(1) }),
      makeNote({ id: 'a-3', updatedAt: updatedAtBefore(2) }),
      makeNote({ id: 'b-1', workspaceId: WORKSPACE_B, updatedAt: updatedAtBefore(0) }),
      makeNote({ id: 'b-2', workspaceId: WORKSPACE_B, updatedAt: updatedAtBefore(1) }),
    ]);

    const workspaceA = await walkAllPages(db, WORKSPACE_A, { limit: 2 });
    const workspaceB = await walkAllPages(db, WORKSPACE_B, { limit: 1 });

    expect(workspaceA.ids).toEqual(['a-1', 'a-2', 'a-3']);
    expect(workspaceB.ids).toEqual(['b-1', 'b-2']);
    expect(await count(db.driver, WORKSPACE_A)).toBe(3);
    expect(await count(db.driver, WORKSPACE_B)).toBe(2);
    expect(workspaceA.ids).toHaveLength(await count(db.driver, WORKSPACE_A));
    expect(workspaceB.ids).toHaveLength(await count(db.driver, WORKSPACE_B));
  });

  it('defaults to READY and supports an explicit TOMBSTONED filter (AC4)', async () => {
    const db = await openTestDatabase();
    await insertMany(db.driver, [
      makeNote({ id: 'ready-1', updatedAt: updatedAtBefore(0) }),
      makeNote({ id: 'ready-2', updatedAt: updatedAtBefore(1) }),
      makeNote({ id: 'tombstone-1', lifecycle: 'TOMBSTONED', updatedAt: updatedAtBefore(2) }),
      makeNote({ id: 'tombstone-2', lifecycle: 'TOMBSTONED', updatedAt: updatedAtBefore(3) }),
      makeNote({ id: 'purging-1', lifecycle: 'PURGING', updatedAt: updatedAtBefore(4) }),
    ]);

    const ready = await walkAllPages(db, WORKSPACE_A);
    expect(ready.ids).toEqual(['ready-1', 'ready-2']);
    expect(await count(db.driver, WORKSPACE_A)).toBe(2);

    const tombstones = await walkAllPages(db, WORKSPACE_A, { lifecycle: 'TOMBSTONED' });
    expect(tombstones.ids).toEqual(['tombstone-1', 'tombstone-2']);
    expect(await count(db.driver, WORKSPACE_A, { lifecycle: 'TOMBSTONED' })).toBe(2);

    const purging = await listByWorkspace(db.driver, WORKSPACE_A, { lifecycle: 'PURGING' });
    expect(purging.rows.map((row) => row.id)).toEqual(['purging-1']);
  });
});

describe('listTrash / countTrash (E6-S8, AC6)', () => {
  it('reads TOMBSTONED of every workspace in one page (TRASH_GLOBAL)', async () => {
    const db = await openTestDatabase();
    await insertMany(db.driver, [
      makeNote({ id: 'a-live', workspaceId: WORKSPACE_A, updatedAt: updatedAtBefore(0) }),
      makeNote({
        id: 'a-trash-1',
        workspaceId: WORKSPACE_A,
        lifecycle: 'TOMBSTONED',
        updatedAt: updatedAtBefore(1),
      }),
      makeNote({
        id: 'b-trash-1',
        workspaceId: WORKSPACE_B,
        lifecycle: 'TOMBSTONED',
        updatedAt: updatedAtBefore(2),
      }),
      makeNote({
        id: 'a-trash-2',
        workspaceId: WORKSPACE_A,
        lifecycle: 'TOMBSTONED',
        updatedAt: updatedAtBefore(3),
      }),
      makeNote({
        id: 'a-purging',
        workspaceId: WORKSPACE_A,
        lifecycle: 'PURGING',
        updatedAt: updatedAtBefore(4),
      }),
      makeNote({
        id: 'b-purged',
        workspaceId: WORKSPACE_B,
        lifecycle: 'PURGED',
        updatedAt: updatedAtBefore(5),
      }),
    ]);

    const page = await listTrash(db.driver);

    expect(page.rows.map((row) => row.id)).toEqual(['a-trash-1', 'b-trash-1', 'a-trash-2']);
    expect(page.rows.map((row) => row.workspaceId)).toEqual([
      WORKSPACE_A,
      WORKSPACE_B,
      WORKSPACE_A,
    ]);
    expect(page.nextCursor).toBeNull();
    expect(await countTrash(db.driver)).toBe(3);
  });

  it('pages 120 tombstoned notes from two workspaces without duplicates or gaps (TRASH_PAGE)', async () => {
    const db = await openTestDatabase();
    const notes = Array.from({ length: 120 }, (_, index) =>
      makeNote({
        id: `trash-${String(index).padStart(3, '0')}`,
        workspaceId: index % 2 === 0 ? WORKSPACE_A : WORKSPACE_B,
        lifecycle: 'TOMBSTONED',
        updatedAt: updatedAtBefore(index),
      }),
    );
    await insertMany(db.driver, notes);

    const expected = [...notes].sort(compareKeysDescending).map((note) => note.id);
    const ids: string[] = [];
    const cursors: Array<string | null> = [];
    let cursor: string | null = null;

    do {
      const page = await listTrash(db.driver, { cursor, limit: 50 });
      ids.push(...page.rows.map((row) => row.id));
      cursors.push(page.nextCursor);
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(ids).toHaveLength(120);
    expect(new Set(ids).size).toBe(120);
    expect(ids).toEqual(expected);
    expect(cursors).toHaveLength(3);
    expect(cursors.at(-1)).toBeNull();
    expect(await countTrash(db.driver)).toBe(ids.length);
  });

  it('returns an empty page and zero for an empty trash', async () => {
    const db = await openTestDatabase();

    expect(await listTrash(db.driver)).toEqual({ rows: [], nextCursor: null });
    expect(await countTrash(db.driver)).toBe(0);
  });
});

describe('insertMany', () => {  it('maps camelCase fields to snake_case columns and keeps raw_json intact (AC5)', async () => {
    const db = await openTestDatabase();
    const note = makeNote({
      id: 'mapped-1',
      title: 'Заголовок',
      type: 'CHECKLIST',
      noteGeneration: 4,
      version: 7,
      updatedAt: updatedAtBefore(0),
      futureField: { enabled: true, count: 2 },
    });
    const untitled = makeNote({ id: 'mapped-2', title: null, updatedAt: updatedAtBefore(1) });

    await insertMany(db.driver, [note, untitled]);

    const page = await listByWorkspace(db.driver, WORKSPACE_A);
    const [first, second] = page.rows;

    expect(first).toMatchObject({
      id: 'mapped-1',
      workspaceId: WORKSPACE_A,
      type: 'CHECKLIST',
      lifecycle: 'READY',
      noteGeneration: 4,
      version: 7,
      title: 'Заголовок',
      updatedAt: updatedAtBefore(0),
    });
    expect(JSON.parse(first?.rawJson ?? '')).toEqual(note);
    expect(first?.rawJson).toBe(JSON.stringify(note));
    expect(second?.title).toBeNull();
    expect(second?.rawJson).toContain('"title":null');
  });

  it('keeps unknown fields and the stored row when the same id is written again (AC5, AD-38)', async () => {
    const db = await openTestDatabase();
    const note = makeNote({
      id: 'kept-1',
      title: 'Было',
      updatedAt: updatedAtBefore(0),
      futureField: 'must survive',
    });
    await insertMany(db.driver, [note]);

    const before = await listByWorkspace(db.driver, WORKSPACE_A);
    await insertMany(db.driver, [
      makeNote({ id: 'kept-1', title: 'Стало', updatedAt: updatedAtBefore(9) }),
    ]);
    const after = await listByWorkspace(db.driver, WORKSPACE_A);

    expect(after.rows).toHaveLength(1);
    expect(after.rows[0]?.rawJson).toBe(before.rows[0]?.rawJson);
    expect(after.rows[0]?.title).toBe('Было');
    expect(after.rows[0]?.updatedAt).toBe(updatedAtBefore(0));
    expect(JSON.parse(after.rows[0]?.rawJson ?? '')).toMatchObject({
      futureField: 'must survive',
    });
    expect(await count(db.driver, WORKSPACE_A)).toBe(1);
  });

  it('writes more than one chunk inside the same transaction (AC6)', async () => {
    const db = await openTestDatabase();
    const notes = Array.from({ length: 450 }, (_, index) =>
      makeNote({ id: `chunk-${index}`, updatedAt: updatedAtBefore(index) }),
    );

    await insertMany(db.driver, notes);

    expect(await count(db.driver, WORKSPACE_A)).toBe(450);
  });

  it('writes nothing at all when a row of the batch is invalid (AC6)', async () => {
    const db = await openTestDatabase();
    const broken = { ...makeNote({ id: 'broken' }), id: null as unknown as string };

    await expect(
      insertMany(db.driver, [makeNote({ id: 'valid-1' }), broken]),
    ).rejects.toThrow('Note id must be a non-empty string');

    expect(await count(db.driver, WORKSPACE_A)).toBe(0);
  });

  it('does nothing for an empty batch', async () => {
    const db = await openTestDatabase();

    await insertMany(db.driver, []);

    expect(await count(db.driver, WORKSPACE_A)).toBe(0);
  });

  it('keeps the first row when one batch repeats an id (AC6)', async () => {
    const db = await openTestDatabase();

    await insertMany(db.driver, [
      makeNote({ id: 'repeated', title: 'Первая', updatedAt: updatedAtBefore(0) }),
      makeNote({ id: 'repeated', title: 'Вторая', updatedAt: updatedAtBefore(1) }),
    ]);

    const page = await listByWorkspace(db.driver, WORKSPACE_A);

    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.title).toBe('Первая');
    expect(page.rows[0]?.updatedAt).toBe(updatedAtBefore(0));
  });
});

describe('upsertMany', () => {
  it('inserts rows that the projection does not have yet (AC2)', async () => {
    const db = await openTestDatabase();

    await upsertMany(db.driver, [
      makeNote({ id: 'new-1', title: 'Заголовок', updatedAt: updatedAtBefore(0) }),
      makeNote({ id: 'new-2', updatedAt: updatedAtBefore(1) }),
    ]);

    const page = await listByWorkspace(db.driver, WORKSPACE_A);
    expect(page.rows.map((row) => row.id)).toEqual(['new-1', 'new-2']);
    expect(page.rows[0]?.title).toBe('Заголовок');
    expect(await count(db.driver, WORKSPACE_A)).toBe(2);
  });

  it('updates every column except id and title (AC3, AD-26)', async () => {
    const db = await openTestDatabase();
    await insertMany(db.driver, [
      makeNote({ id: 'note-1', title: 'Было', version: 1, updatedAt: updatedAtBefore(9) }),
    ]);

    await upsertMany(db.driver, [
      makeNote({
        id: 'note-1',
        title: 'Стало',
        type: 'CHECKLIST',
        lifecycle: 'TOMBSTONED',
        noteGeneration: 4,
        version: 7,
        updatedAt: updatedAtBefore(0),
        futureField: 'из ответа',
      }),
    ]);

    const page = await listByWorkspace(db.driver, WORKSPACE_A, { lifecycle: 'TOMBSTONED' });
    const [row] = page.rows;

    expect(page.rows).toHaveLength(1);
    expect(row).toMatchObject({
      id: 'note-1',
      type: 'CHECKLIST',
      lifecycle: 'TOMBSTONED',
      noteGeneration: 4,
      version: 7,
      updatedAt: updatedAtBefore(0),
    });
    // `title` — производная колонка с единственным писателем (AD-26):
    // серверный upsert её не трогает, иначе обновление заметки стирало бы
    // заголовок, посчитанный из Yjs.
    expect(row?.title).toBe('Было');
    expect(row?.rawJson).toContain('"futureField":"из ответа"');
    expect(await count(db.driver, WORKSPACE_A, { lifecycle: 'TOMBSTONED' })).toBe(1);
  });

  it('keeps the whole server answer in raw_json, including unknown fields (AC4, AD-38)', async () => {
    const db = await openTestDatabase();
    const note = makeNote({
      id: 'note-schedule',
      updatedAt: updatedAtBefore(0),
      contentSchemaVersion: 1,
      createdBy: 'user-1',
      createdAt: updatedAtBefore(5),
      schedule: { id: 'schedule-1', timezone: 'Europe/Minsk' },
      serverOnlyField: { nested: [1, 2, 3] },
    });

    await upsertMany(db.driver, [note]);

    const page = await listByWorkspace(db.driver, WORKSPACE_A);
    const [row] = page.rows;

    expect(row?.rawJson).toBe(JSON.stringify(note));
    expect(JSON.parse(row?.rawJson ?? '')).toMatchObject({
      contentSchemaVersion: 1,
      createdBy: 'user-1',
      schedule: { id: 'schedule-1', timezone: 'Europe/Minsk' },
      serverOnlyField: { nested: [1, 2, 3] },
    });
    // `title` сервер не присылает (AD-47): колонка остаётся пустой и читается
    // как «контент не скачан», а не как пустой заголовок.
    expect(row?.title).toBeNull();
  });

  it('stores unknown enum values as they are and reads them as UNSUPPORTED (AC4, AD-38)', async () => {
    const db = await openTestDatabase();

    await upsertMany(db.driver, [
      makeNote({ id: 'unknown-enums', type: 'AUDIO', lifecycle: 'ZOMBIE' }),
    ]);

    const stored = await db.driver.getAll<{ type: string; lifecycle: string }>(
      'SELECT type, lifecycle FROM notes WHERE id = ?',
      ['unknown-enums'],
    );
    const rows = await db.driver.getAll<NoteRow>('SELECT * FROM notes WHERE id = ?', [
      'unknown-enums',
    ]);
    const projection = toNoteProjection(rows[0] as NoteRow);

    // В SQLite — исходные строки: подменять их известным значением запрещено.
    expect(stored[0]).toEqual({ type: 'AUDIO', lifecycle: 'ZOMBIE' });
    // В проекции — `UNSUPPORTED`: приложение не решает, что это `TEXT`.
    expect(projection.type).toBe('UNSUPPORTED');
    expect(projection.lifecycle).toBe('UNSUPPORTED');
    expect(projection.rawJson).toContain('"type":"AUDIO"');
  });

  it('writes nothing at all when a row of the batch is invalid (AC2, AD-25)', async () => {
    const db = await openTestDatabase();
    const broken = { ...makeNote({ id: 'broken' }), id: null as unknown as string };

    await expect(
      upsertMany(db.driver, [makeNote({ id: 'valid-1' }), broken]),
    ).rejects.toThrow('Note id must be a non-empty string');

    expect(await count(db.driver, WORKSPACE_A)).toBe(0);
  });

  it('does nothing for an empty batch', async () => {
    const db = await openTestDatabase();

    await upsertMany(db.driver, []);

    expect(await count(db.driver, WORKSPACE_A)).toBe(0);
  });

  it('keeps one row per id when a batch repeats it (AC2)', async () => {
    const db = await openTestDatabase();

    await upsertMany(db.driver, [
      makeNote({ id: 'repeated', version: 1 }),
      makeNote({ id: 'repeated', version: 2 }),
    ]);

    const page = await listByWorkspace(db.driver, WORKSPACE_A);

    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.version).toBe(2);
    expect(await count(db.driver, WORKSPACE_A)).toBe(1);
  });
});

describe('listByIds (E2-S5, AC1)', () => {
  it('reads exactly the requested rows and nothing else', async () => {
    const db = await openTestDatabase();
    await insertMany(db.driver, [
      makeNote({ id: 'note-1' }),
      makeNote({ id: 'note-2', updatedAt: updatedAtBefore(1) }),
      makeNote({ id: 'note-3', updatedAt: updatedAtBefore(2) }),
    ]);

    const rows = await listByIds(db.driver, ['note-1', 'note-3']);

    expect(rows.map((row) => row.id).sort()).toEqual(['note-1', 'note-3']);
    expect(rows.every((row) => typeof row.noteGeneration === 'number')).toBe(true);
  });

  it('returns nothing for an empty list without touching the database', async () => {
    const db = await openTestDatabase();

    expect(await listByIds(db.driver, [])).toEqual([]);
  });

  it('ignores unknown ids instead of throwing', async () => {
    const db = await openTestDatabase();
    await insertMany(db.driver, [makeNote({ id: 'note-1' })]);

    const rows = await listByIds(db.driver, ['note-1', 'ghost']);

    expect(rows.map((row) => row.id)).toEqual(['note-1']);
  });
});

describe('listAfter (E2-S5, AC1)', () => {
  it('starts right after the anchor row in list order', async () => {
    const db = await openTestDatabase();
    await insertMany(db.driver, [
      makeNote({ id: 'note-1' }),
      makeNote({ id: 'note-2', updatedAt: updatedAtBefore(1) }),
      makeNote({ id: 'note-3', updatedAt: updatedAtBefore(2) }),
      makeNote({ id: 'note-4', updatedAt: updatedAtBefore(3) }),
    ]);

    const page = await listAfter(
      db.driver,
      WORKSPACE_A,
      { updatedAt: updatedAtBefore(1), id: 'note-2' },
      { limit: 2 },
    );

    expect(page.rows.map((row) => row.id)).toEqual(['note-3', 'note-4']);
    expect(page.nextCursor).toBeNull();
  });

  it('returns an empty page when the anchor row is the last one', async () => {
    const db = await openTestDatabase();
    await insertMany(db.driver, [
      makeNote({ id: 'note-1' }),
      makeNote({ id: 'note-2', updatedAt: updatedAtBefore(1) }),
    ]);

    const page = await listAfter(
      db.driver,
      WORKSPACE_A,
      { updatedAt: updatedAtBefore(1), id: 'note-2' },
      { limit: 8 },
    );

    expect(page.rows).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });

  it('keeps the READY filter and the workspace scope', async () => {
    const db = await openTestDatabase();
    await insertMany(db.driver, [
      makeNote({ id: 'note-1' }),
      makeNote({ id: 'note-2', updatedAt: updatedAtBefore(1), lifecycle: 'TOMBSTONED' }),
      makeNote({ id: 'note-3', updatedAt: updatedAtBefore(2) }),
      makeNote({ id: 'note-4', workspaceId: WORKSPACE_B, updatedAt: updatedAtBefore(3) }),
    ]);

    const page = await listAfter(
      db.driver,
      WORKSPACE_A,
      { updatedAt: BASE_UPDATED_AT, id: 'note-1' },
      { limit: 8 },
    );

    expect(page.rows.map((row) => row.id)).toEqual(['note-3']);
  });
});

describe('note mapping', () => {  it('marks unknown enum values as UNSUPPORTED instead of coercing them (AC5, AD-38)', () => {
    const projection = toNoteProjection(FAKE_UNSUPPORTED_ROW);

    expect(projection.type).toBe('UNSUPPORTED');
    expect(projection.lifecycle).toBe('UNSUPPORTED');
    expect(projection.rawJson).toBe(FAKE_UNSUPPORTED_ROW.raw_json);
    expect(projection.noteGeneration).toBe(1);
    expect(projection.version).toBe(3);
  });

  it('keeps known enum values as they are (AC5)', () => {
    const projection = toNoteProjection({
      ...FAKE_UNSUPPORTED_ROW,
      type: 'CHECKLIST',
      lifecycle: 'TOMBSTONED',
    });

    expect(projection.type).toBe('CHECKLIST');
    expect(projection.lifecycle).toBe('TOMBSTONED');
  });
});

describe('storage public API', () => {
  it('exposes the repository functions and nothing "for the future" (AC9, AD-50)', () => {
    // Переписано в E6-S4: применение страницы change feed требует двух писателей
    // строки (`upsertProjectionNote` с version-guard, `applyTombstone`) и чистого
    // слияния полей tombstone (`mergeTombstone`). Это не «на будущее»: у каждого
    // есть потребитель в `shared/lib/sync/changes.ts`, а страница и курсор
    // обязаны писаться одной транзакцией.
    //
    // Переписано в E6-S8: корзина одна на все папки и читается глобальной
    // выборкой `TOMBSTONED` (`listTrash`/`countTrash`) — области у неё нет,
    // поэтому `workspace_id` в этих запросах отсутствует (spec-trash-global).
    // Очистка по сигналу сервера пишет строку и удаляет контент в транзакции
    // страницы pull (`applyPurgeInTransaction`), а `UNSUPPORTED` нужен списку,
    // чтобы тип черновика из outbox не подменялся известным значением (AD-38).
    // Переписано в E7-S1: у расписания и occurrence появились свои таблицы, и
    // публичный API среза вырос ровно на три читателя — `readScheduleByNote`,
    // `listOccurrencesInRange`, `readOccurrence`. У каждого есть потребитель
    // (экраны E7-S5/S6) и тест; писателей в S1 нет намеренно: строки пишет
    // подтверждение сервера (E7-S2/S6), а не оптимистичная запись (AD-24).
    // Переписано в E7-S2: у писателей появился потребитель — страница pull
    // (`SCHEDULE_UPSERT`/`OCCURRENCE_UPSERT`/`TOMBSTONE`, E7-S2) и барьер
    // авторизации (`ACCESS_REVOKED` с `invalidates: SCHEDULE|OCCURRENCE`, AD-32).
    // Список вырос по существу: `upsertSchedule`/`upsertOccurrence` (guard по
    // версии), четыре удаления (TOMBSTONE и purge), чтение по `id` (tombstone
    // называет только `scheduleId`) и приведение `raw_json.schedule` к
    // подтверждённому расписанию. Ни одной функции «на будущее» нет: каждая
    // вызывается из `shared/lib/sync`.
    // Переписано в v8 (справочник папок): у справочника ровно два
    // потребителя — проход проекции и экран областей, — и оба идут публичной
    // дверью среза: `listWorkspaceDirectory`, `upsertWorkspaceDirectory`.
    // Одиночная запись (`upsertOne`) остаётся внутренней деталью `upsertMany`:
    // второго способа записи «на будущее» в публичном API нет.
    // Уточнено в «Справочник папок: жизненный цикл, прунинг и один перевод»:
    // экран областей пишет авторитетным списком с прунингом
    // (`replaceWorkspaceDirectory`), а перевод контрактной папки во вход
    // справочника один и живёт в хранилище (`toDirectoryInputs`). Обе функции
    // вызываются — «на будущее» здесь ничего не появилось.
    // Переписано в стори 1 календаря: добавился ровно один читатель —
    // `listCalendarRange`, диапазон по всем заметкам с заголовком из `notes`.
    // Его потребитель — лента `entities/occurrence`; второго читателя «на
    // будущее» нет, а `toCalendarNoteEntry` остаётся внутренним переводом строки,
    // поэтому наружу не выходит.
    // Стори 2 календаря добавила второго: `listCalendarScheduleTargets` — цели
    // автодогрузки дат окна. Его потребитель тот же срез, а `toCalendarScheduleTarget`
    // так же остаётся внутренним переводом строки.
    // Переписано в стори 3 редизайна страниц заметок: наружу вышел
    // `toNoteTypeValue` — тот самый перевод `type` строки `notes` в значение
    // проекции, которым уже подписана `NoteProjection.type` (AD-38: незнакомое
    // значение остаётся `UNSUPPORTED`). Его потребитель один — `entities/note`
    // переиздаёт функцию экрану заметки, у которого `noteType` пришёл строкой из
    // снимка сессии: второй список `TEXT`/`CHECKLIST` в разметке был бы вторым
    // источником правды. Функция вызывается, «на будущее» здесь ничего нет.
    expect(Object.keys(storageApi).sort()).toEqual([
      'SchemaNewerThanAppError',
      'UNSUPPORTED',
      'applyPurgeInTransaction',
      'applyTombstone',
      'count',
      'countTrash',
      'deleteOccurrence',
      'deleteOccurrencesBySchedule',
      'deleteOccurrencesByWorkspace',
      'deleteScheduleById',
      'deleteScheduleByNote',
      'deleteSchedulesByWorkspace',
      'forgetRejectedAppDatabase',
      'insertMany',
      'isSchemaNewerThanAppError',
      'listAfter',
      'listByIds',
      'listByWorkspace',
      'listCalendarRange',
      'listCalendarScheduleTargets',
      'listOccurrencesInRange',
      'listTrash',
      'listWorkspaceDirectory',
      'mergeTombstone',
      'openAppDatabase',
      'readOccurrence',
      'readSavedRevision',
      'readScheduleById',
      'readScheduleByNote',
      'replaceWorkspaceDirectory',
      'toDirectoryInputs',
      'toNoteTypeValue',
      'upsertMany',
      'upsertOccurrence',
      'upsertProjectionNote',
      'upsertSchedule',
      'upsertWorkspaceDirectory',
      'writeNoteScheduleFieldInTransaction',
      'writeSavedRevision',
      'writeSavedRevisionInTransaction',
    ]);
  });
});

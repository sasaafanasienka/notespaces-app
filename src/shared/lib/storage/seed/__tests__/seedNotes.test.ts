import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '../../db/driver';
import { openNodeDatabase } from '../../db/nodeDriver';
import { openDatabase } from '../../db/openDatabase';
import { count, listByWorkspace } from '../../repositories/notesRepository';
import type { NoteProjection } from '../../repositories/types';
import {
  SEED_BASE_UPDATED_AT,
  SEED_NOTE_COUNT,
  SEED_SECONDARY_NOTE_COUNT,
  SEED_SECONDARY_WORKSPACE_ID,
  SEED_WORKSPACE_ID,
  buildSeedNotes,
  seedNoteId,
} from '../fixtures';
import { seedDevFixture, seedNotes } from '../seedNotes';

/**
 * Тесты детерминированного сида на настоящем SQLite через `nodeDriver`
 * (AC6, AC7, AC9): без устройства, сети и нативного модуля.
 */

const openedDatabases: Db[] = [];
const temporaryDirectories: string[] = [];

async function openTestDatabase(): Promise<Db> {
  const directory = await mkdtemp(join(tmpdir(), 'notespaces-seed-'));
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

async function readAllNotes(db: Db, workspaceId: string): Promise<NoteProjection[]> {
  const notes: NoteProjection[] = [];
  let cursor: string | null = null;
  let pages = 0;

  do {
    const page = await listByWorkspace(db.driver, workspaceId, { limit: 50, cursor });
    notes.push(...page.rows);
    cursor = page.nextCursor;
    pages += 1;

    if (pages > 100) {
      throw new Error('Pagination does not terminate');
    }
  } while (cursor !== null);

  return notes;
}

describe('seedDevFixture', () => {
  it('seeds 1000 READY notes into workspace A and 10 into workspace B (AC6)', async () => {
    const db = await openTestDatabase();

    const result = await seedDevFixture(db.driver);

    expect(result.rows).toBe(SEED_NOTE_COUNT + SEED_SECONDARY_NOTE_COUNT);
    expect(await count(db.driver, SEED_WORKSPACE_ID)).toBe(1000);
    expect(await count(db.driver, SEED_SECONDARY_WORKSPACE_ID)).toBe(10);

    const secondary = await readAllNotes(db, SEED_SECONDARY_WORKSPACE_ID);
    expect(secondary).toHaveLength(10);
    expect(secondary.every((note) => note.lifecycle === 'READY')).toBe(true);
    expect(secondary.every((note) => note.workspaceId === SEED_SECONDARY_WORKSPACE_ID)).toBe(true);
  });

  it('walks the seeded workspace in 20 pages of 50 whose sum equals count (AC2, AC6)', async () => {
    const db = await openTestDatabase();
    await seedDevFixture(db.driver);

    const notes = await readAllNotes(db, SEED_WORKSPACE_ID);

    expect(notes).toHaveLength(1000);
    expect(new Set(notes.map((note) => note.id)).size).toBe(1000);
    expect(notes).toHaveLength(await count(db.driver, SEED_WORKSPACE_ID));
  });

  it('is deterministic: two fresh databases hold identical rows (AC6)', async () => {
    const first = await openTestDatabase();
    const second = await openTestDatabase();

    await seedDevFixture(first.driver);
    await seedDevFixture(second.driver);

    const firstNotes = await readAllNotes(first, SEED_WORKSPACE_ID);
    const secondNotes = await readAllNotes(second, SEED_WORKSPACE_ID);

    expect(secondNotes.map((note) => note.id)).toEqual(firstNotes.map((note) => note.id));
    expect(secondNotes.map((note) => note.rawJson)).toEqual(firstNotes.map((note) => note.rawJson));
    expect(secondNotes.map((note) => note.updatedAt)).toEqual(
      firstNotes.map((note) => note.updatedAt),
    );
  });

  it('is idempotent: a second run keeps 1000 and 10 rows without duplicates (AC6)', async () => {
    const db = await openTestDatabase();

    await seedDevFixture(db.driver);
    const before = await readAllNotes(db, SEED_WORKSPACE_ID);
    await seedDevFixture(db.driver);
    const after = await readAllNotes(db, SEED_WORKSPACE_ID);

    expect(await count(db.driver, SEED_WORKSPACE_ID)).toBe(1000);
    expect(await count(db.driver, SEED_SECONDARY_WORKSPACE_ID)).toBe(10);
    expect(after.map((note) => note.id)).toEqual(before.map((note) => note.id));
    expect(after.map((note) => note.rawJson)).toEqual(before.map((note) => note.rawJson));
  });

  it('sets title on every third note and leaves the rest NULL (AC7)', async () => {
    const db = await openTestDatabase();
    await seedDevFixture(db.driver);

    const primary = await readAllNotes(db, SEED_WORKSPACE_ID);
    const secondary = await readAllNotes(db, SEED_SECONDARY_WORKSPACE_ID);

    expect(primary.filter((note) => note.title !== null)).toHaveLength(Math.ceil(1000 / 3));
    expect(secondary.filter((note) => note.title !== null)).toHaveLength(Math.ceil(10 / 3));
    expect(primary.some((note) => note.title === '')).toBe(false);
    expect(primary.every((note) => note.title === null || typeof note.title === 'string')).toBe(true);
  });

  it('produces ULID-like 26-character ids and updated_at values below the fixed base (AC6)', async () => {
    const db = await openTestDatabase();
    await seedDevFixture(db.driver);

    const notes = await readAllNotes(db, SEED_WORKSPACE_ID);
    const base = Date.parse(SEED_BASE_UPDATED_AT);

    expect(notes.every((note) => /^[0-9A-HJKMNP-TV-Z]{26}$/.test(note.id))).toBe(true);
    expect(notes[0]?.updatedAt).toBe(SEED_BASE_UPDATED_AT);
    expect(notes.every((note) => Date.parse(note.updatedAt) < base + 1)).toBe(true);
    expect(new Set(notes.map((note) => note.updatedAt)).size).toBe(1000);
  });

  it('keeps workspace B ids distinct from workspace A ids (AC3, AC6)', async () => {
    const db = await openTestDatabase();
    await seedDevFixture(db.driver);

    const primary = await readAllNotes(db, SEED_WORKSPACE_ID);
    const secondary = await readAllNotes(db, SEED_SECONDARY_WORKSPACE_ID);
    const primaryIds = new Set(primary.map((note) => note.id));

    expect(secondary.every((note) => !primaryIds.has(note.id))).toBe(true);
  });
});

describe('seedNotes', () => {
  it('seeds the requested number of notes into the requested workspace (AC6)', async () => {
    const db = await openTestDatabase();

    const result = await seedNotes(db.driver, { workspaceId: 'custom-ws', count: 5 });

    expect(result.rows).toBe(5);
    expect(await count(db.driver, 'custom-ws')).toBe(5);
    expect(await count(db.driver, SEED_WORKSPACE_ID)).toBe(0);
  });

  it('gives two workspaces distinct ids for the same sequence numbers (AC6)', async () => {
    const db = await openTestDatabase();

    await seedNotes(db.driver, { workspaceId: 'workspace-one', count: 5 });
    await seedNotes(db.driver, { workspaceId: 'workspace-two', count: 5 });

    const first = await readAllNotes(db, 'workspace-one');
    const second = await readAllNotes(db, 'workspace-two');
    const firstIds = new Set(first.map((note) => note.id));

    expect(first).toHaveLength(5);
    expect(second).toHaveLength(5);
    expect(second.every((note) => !firstIds.has(note.id))).toBe(true);
  });

  it('writes nothing for a zero count', async () => {
    const db = await openTestDatabase();

    const result = await seedNotes(db.driver, { workspaceId: 'custom-ws', count: 0 });

    expect(result.rows).toBe(0);
    expect(await count(db.driver, 'custom-ws')).toBe(0);
  });

  it('is idempotent for the same workspace and count (AC6)', async () => {
    const db = await openTestDatabase();

    await seedNotes(db.driver, { workspaceId: 'custom-ws', count: 12 });
    await seedNotes(db.driver, { workspaceId: 'custom-ws', count: 12 });

    expect(await count(db.driver, 'custom-ws')).toBe(12);
  });
});

describe('buildSeedNotes', () => {
  it('builds the same fixture twice without Math.random or clock input (AC6)', () => {
    const first = buildSeedNotes({ workspaceId: 'custom-ws', count: 20 });
    const second = buildSeedNotes({ workspaceId: 'custom-ws', count: 20 });

    expect(second).toEqual(first);
    expect(first.map((note) => note.id)).toEqual(
      Array.from({ length: 20 }, (_, index) => seedNoteId('custom-ws', index)),
    );
  });
});

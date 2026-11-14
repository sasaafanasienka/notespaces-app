/**
 * Корзина: только `TOMBSTONED`, число, пустое состояние, `purgeAfter`
 * (E6-S8, AC3, AC5, AC6; AD-46).
 *
 * Корзина читается из той же локальной SQLite, что и список: сети здесь нет, и
 * `PURGING`/`PURGED` не показываются ни в одном из режимов. Тест идёт через
 * `createWorkspaceNotesList` — ту же сборку, что и экран.
 */

import { describe, expect, it } from 'vitest';

import { listByLifecycle, upsertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { createWorkspaceNotesList } from '../notesListState';

const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const PURGE_AFTER = '2026-12-14T11:00:00.000Z';

function noteInput(noteId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: noteId,
    workspaceId: WORKSPACE_ID,
    type: 'TEXT',
    lifecycle: 'TOMBSTONED',
    noteGeneration: 1,
    version: 2,
    updatedAt: '2026-11-14T11:00:00.000Z',
    purgeAfter: undefined,
    ...overrides,
  };
}

function trashController(db: Db) {
  return createWorkspaceNotesList(WORKSPACE_ID, 'trash', async () => db);
}

describe('режим корзины (AC3, AC5, AC6)', () => {
  it('показывает только TOMBSTONED, с purgeAfter из изменения и числом', async () => {
    const db = await openTestDatabase();

    try {
      const trashedId = '01JNOTE00000000000000TR1';
      const controller = trashController(db);

      await upsertMany(db.driver, [
        noteInput('01JNOTE00000000000000RDY', { lifecycle: 'READY', version: 1 }),
        noteInput(trashedId, {
          purgeAfter: PURGE_AFTER,
        }),
        noteInput('01JNOTE00000000000000PRG', { lifecycle: 'PURGING', version: 3 }),
        noteInput('01JNOTE00000000000000PGD', { lifecycle: 'PURGED', version: 4 }),
      ]);

      await controller.loadFirst();

      const state = controller.getState();
      expect(state.rows.map((row) => row.id)).toEqual([trashedId]);
      expect(state.total).toBe(1);
      expect(state.drafts).toEqual([]);

      const row = state.rows[0];
      expect(row).toBeDefined();
      if (row !== undefined) {
        const raw = JSON.parse(row.rawJson) as { purgeAfter?: string; lifecycle?: string };
        expect(raw.purgeAfter).toBe(PURGE_AFTER);
      }

      controller.dispose();
    } finally {
      await db.close();
    }
  });

  it('пустая корзина — пустой список, а не ошибка', async () => {
    const db = await openTestDatabase();

    try {
      const controller = trashController(db);
      await controller.loadFirst();

      const state = controller.getState();
      expect(state.status).toBe('empty');
      expect(state.error).toBeNull();
      expect(state.rows).toEqual([]);
      expect(state.total).toBe(0);

      controller.dispose();
    } finally {
      await db.close();
    }
  });

  it('PURGING/PURGED не показываются в корзине вовсе', async () => {
    const db = await openTestDatabase();

    try {
      await upsertMany(db.driver, [
        noteInput('01JNOTE00000000000000PU1', { lifecycle: 'PURGING', version: 3 }),
        noteInput('01JNOTE00000000000000PU2', { lifecycle: 'PURGED', version: 4 }),
      ]);

      const page = await listByLifecycle(db.driver, WORKSPACE_ID, 'TOMBSTONED');
      expect(page.rows).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('обычный список не показывает корзину', async () => {
    const db = await openTestDatabase();

    try {
      await upsertMany(db.driver, [
        noteInput('01JNOTE00000000000000TR3'),
        noteInput('01JNOTE00000000000000RD3', { lifecycle: 'READY', version: 1 }),
      ]);

      const list = createWorkspaceNotesList(WORKSPACE_ID, 'list', async () => db);
      await list.loadFirst();

      const state = list.getState();
      expect(state.rows.map((row) => row.id)).toEqual(['01JNOTE00000000000000RD3']);
      expect(state.total).toBe(1);

      list.dispose();
    } finally {
      await db.close();
    }
  });
});

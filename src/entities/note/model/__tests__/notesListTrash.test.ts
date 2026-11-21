/**
 * Корзина: одна на все папки, только `TOMBSTONED`, число, пустое состояние,
 * `purgeAfter` и пагинация (E6-S8, AC3, AC5, AC6; AD-46).
 *
 * Корзина читается из той же локальной SQLite, что и список: сети здесь нет, и
 * `PURGING`/`PURGED` не показываются ни в одном из режимов. Тест идёт через
 * `createNotesList` — ту же сборку, что и экран.
 */

import { describe, expect, it } from 'vitest';

import { listTrash, upsertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { createNotesList } from '../notesListState';

const WORKSPACE_A = '01JWORKSPACE0000000000000A';
const WORKSPACE_B = '01JWORKSPACE0000000000000B';
const PURGE_AFTER = '2026-12-14T11:00:00.000Z';
const BASE_UPDATED_AT = '2026-11-14T11:00:00.000Z';
const MINUTE_MS = 60_000;

function updatedAtBefore(minutes: number): string {
  return new Date(Date.parse(BASE_UPDATED_AT) - minutes * MINUTE_MS).toISOString();
}

function noteInput(noteId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: noteId,
    workspaceId: WORKSPACE_A,
    type: 'TEXT',
    lifecycle: 'TOMBSTONED',
    noteGeneration: 1,
    version: 2,
    updatedAt: BASE_UPDATED_AT,
    purgeAfter: undefined,
    ...overrides,
  };
}

/** Контроллер корзины: область ей не передаётся вовсе (E6-S8, AC6). */
function trashController(db: Db) {
  return createNotesList({ mode: 'trash' }, async () => db);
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

  it('одна корзина на все папки: строки двух областей в порядке updated_at DESC, id DESC', async () => {
    const db = await openTestDatabase();

    try {
      await upsertMany(db.driver, [
        noteInput('01JNOTE00000000000000A2', {
          workspaceId: WORKSPACE_A,
          updatedAt: updatedAtBefore(0),
        }),
        noteInput('01JNOTE00000000000000B1', {
          workspaceId: WORKSPACE_B,
          updatedAt: updatedAtBefore(1),
        }),
        noteInput('01JNOTE00000000000000A1', {
          workspaceId: WORKSPACE_A,
          updatedAt: updatedAtBefore(2),
        }),
        // Живые строки обеих областей в корзину не попадают.
        noteInput('01JNOTE00000000000000LIV', {
          workspaceId: WORKSPACE_B,
          lifecycle: 'READY',
          updatedAt: updatedAtBefore(3),
        }),
      ]);

      const controller = trashController(db);
      await controller.loadFirst();

      const state = controller.getState();
      expect(state.rows.map((row) => row.id)).toEqual([
        '01JNOTE00000000000000A2',
        '01JNOTE00000000000000B1',
        '01JNOTE00000000000000A1',
      ]);
      expect(state.rows.map((row) => row.workspaceId)).toEqual([WORKSPACE_A, WORKSPACE_B, WORKSPACE_A]);
      expect(state.total).toBe(3);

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

      const page = await listTrash(db.driver);
      expect(page.rows).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('120 удалённых заметок листаются страницами по 50 без дублей и пропусков', async () => {
    const db = await openTestDatabase();

    try {
      const notes = Array.from({ length: 120 }, (_, index) =>
        noteInput(`01JNOTE${String(index).padStart(17, '0')}`, {
          // Каждая вторая строка — из соседней папки: пагинация не должна
          // зависеть от области.
          workspaceId: index % 2 === 0 ? WORKSPACE_A : WORKSPACE_B,
          updatedAt: updatedAtBefore(index),
        }),
      );
      await upsertMany(db.driver, notes);

      const controller = trashController(db);
      await controller.loadFirst();

      const pageSizes: number[] = [];
      const collected: string[] = [];

      let previous = 0;
      for (;;) {
        const state = controller.getState();
        pageSizes.push(state.rows.length - previous);
        previous = state.rows.length;
        collected.push(...state.rows.slice(collected.length).map((row) => row.id));

        if (!state.hasMore) {
          break;
        }

        await controller.loadMore();
      }

      const expected = [...notes]
        .sort((left, right) =>
          left.updatedAt === right.updatedAt
            ? (left.id < right.id ? 1 : -1)
            : left.updatedAt < right.updatedAt
              ? 1
              : -1,
        )
        .map((note) => note.id);

      expect(pageSizes).toEqual([50, 50, 20]);
      expect(collected).toEqual(expected);
      expect(new Set(collected).size).toBe(120);
      expect(controller.getState().total).toBe(120);

      controller.dispose();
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

      const list = createNotesList({ workspaceId: WORKSPACE_A, mode: 'list' }, async () => db);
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

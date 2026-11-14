/**
 * Список показывает черновик из outbox (E6-S8, AC1, AC7; AD-24, AD-28, AD-54).
 *
 * Тест идёт через **ту же** сборку, что и приложение (`createWorkspaceNotesList`),
 * только с подставленным открытием базы: `openAppDatabase` — синглтон процесса, а
 * тест обязан видеть временный файл. Поэтому проверяется поведение композиции, а
 * не её копия в тесте.
 *
 * Сеть не нужна: черновик читается из outbox и `yjs_snapshot`, список — из
 * `notes` (AD-24).
 */

import { describe, expect, it } from 'vitest';

import { createNote, deleteNote } from '@/shared/lib/sync';
import { listByIds, upsertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { createWorkspaceNotesList } from '../notesListState';
import { collectPrefetchTargets } from '../contentPrefetch';

const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const NOW = 1_760_000_000_000;

function noteInput(noteId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: noteId,
    workspaceId: WORKSPACE_ID,
    type: 'TEXT',
    lifecycle: 'READY',
    noteGeneration: 1,
    version: 1,
    updatedAt: '2026-11-14T10:00:00.000Z',
    ...overrides,
  };
}

/** Контроллер с настоящей базой: та же дверь, что у хука. */
function listController(db: Db) {
  return createWorkspaceNotesList(WORKSPACE_ID, 'list', async () => db);
}

describe('черновик в обычном списке (AC1)', () => {
  it('показывает черновик из outbox с плейсхолдером «тип и дата» и без заголовка', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000DR1';
      const controller = listController(db);

      await createNote(db.driver, { workspaceId: WORKSPACE_ID, noteId, now: () => NOW });
      await controller.loadFirst();

      const state = controller.getState();
      expect(state.status).toBe('ready');
      expect(state.rows).toEqual([]);
      expect(state.drafts.map((draft) => draft.id)).toEqual([noteId]);
      expect(state.drafts[0]?.title).toBeNull();
      expect(state.drafts[0]?.type).toBe('TEXT');
      expect(state.drafts[0]?.updatedAt).toBe(new Date(NOW).toISOString());
      // В проекции черновика нет — `total` считает подтверждённое.
      expect(state.total).toBe(0);

      controller.dispose();
    } finally {
      await db.close();
    }
  });

  it('показывает подтверждённую заметку и не дублирует её черновиком', async () => {
    const db = await openTestDatabase();

    try {
      const confirmedId = '01JNOTE00000000000000CNF';
      const draftId = '01JNOTE00000000000000DR2';
      const controller = listController(db);

      await upsertMany(db.driver, [noteInput(confirmedId)]);
      await createNote(db.driver, { workspaceId: WORKSPACE_ID, noteId: draftId, now: () => NOW });
      await controller.loadFirst();

      const state = controller.getState();
      expect(state.rows.map((row) => row.id)).toEqual([confirmedId]);
      expect(state.drafts.map((draft) => draft.id)).toEqual([draftId]);
      expect(state.total).toBe(1);

      // `NOTE_UPSERT` создал строку: черновик исчез, а заметка осталась одна.
      await upsertMany(db.driver, [noteInput(draftId, { updatedAt: '2026-11-14T11:00:00.000Z' })]);
      await controller.reload();

      const after = controller.getState();
      expect(after.drafts).toEqual([]);
      expect(after.rows.map((row) => row.id).sort()).toEqual([draftId, confirmedId].sort());

      controller.dispose();
    } finally {
      await db.close();
    }
  });

  it('скрывает заметку, пока DELETE_NOTE не завершён, и не считает её в итоге', async () => {
    const db = await openTestDatabase();

    try {
      const visibleId = '01JNOTE00000000000000VIS';
      const removedId = '01JNOTE00000000000000REM';
      const controller = listController(db);

      await upsertMany(db.driver, [
        noteInput(visibleId),
        noteInput(removedId, { updatedAt: '2026-11-14T09:00:00.000Z' }),
      ]);
      await deleteNote(db.driver, { noteId: removedId });
      await controller.loadFirst();

      const state = controller.getState();
      expect(state.rows.map((row) => row.id)).toEqual([visibleId]);
      // Скрытая строка ещё `READY`, но в подписи «Всего» её нет.
      expect(state.total).toBe(1);

      controller.dispose();
    } finally {
      await db.close();
    }
  });

  it('черновик не попадает в окно prefetch и не скачивается (AC7)', async () => {
    const db = await openTestDatabase();

    try {
      const confirmedId = '01JNOTE00000000000000PF2';
      const draftId = '01JNOTE00000000000000PF3';

      await upsertMany(db.driver, [noteInput(confirmedId)]);
      await createNote(db.driver, { workspaceId: WORKSPACE_ID, noteId: draftId, now: () => NOW });

      const targets = await collectPrefetchTargets({
        driver: db.driver,
        workspaceId: WORKSPACE_ID,
        visibleIds: [draftId, confirmedId],
      });

      // Окно строится по проекции: черновика в ней нет, поэтому он не цель.
      expect(targets.map((target) => target.noteId)).toEqual([confirmedId]);

      const rows = await listByIds(db.driver, [draftId]);
      expect(rows).toEqual([]);
    } finally {
      await db.close();
    }
  });
});

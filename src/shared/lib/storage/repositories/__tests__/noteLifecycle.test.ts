import { describe, expect, it } from 'vitest';

import { listByWorkspace, listTrash } from '../notesRepository';
import { toNoteLifecycleValue, toNoteProjection, toNoteRow } from '../noteMapping';
import { openTestDatabase } from '@/test/database';

/**
 * `CREATING` из контракта 2.0.0 (E11-S1, AC5): маппинг его знает и не
 * превращает в `UNSUPPORTED`, но обычный список/корзина показывают только
 * `READY`/`TOMBSTONED` (заметка создаётся скрытой до первой версии).
 */
describe('note lifecycle CREATING (E11-S1)', () => {
  it('maps CREATING to itself, not to UNSUPPORTED', () => {
    expect(toNoteLifecycleValue('CREATING')).toBe('CREATING');
    expect(toNoteLifecycleValue('READY')).toBe('READY');
    expect(toNoteLifecycleValue('FUTURE')).toBe('UNSUPPORTED');
  });

  it('keeps CREATING out of the READY list and TOMBSTONED trash', async () => {
    const db = await openTestDatabase();

    try {
      const base = {
        workspaceId: 'workspace-1',
        type: 'TEXT' as const,
        noteGeneration: 1,
        version: 1,
        updatedAt: '2026-12-16T00:00:00.000Z',
      };

      for (const lifecycle of ['CREATING', 'READY', 'TOMBSTONED'] as const) {
        const note = toNoteRow({ ...base, id: `note-${lifecycle}`, lifecycle });
        await db.driver.run(
          `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            note.id,
            note.workspace_id,
            note.title,
            note.type,
            note.lifecycle,
            note.note_generation,
            note.version,
            note.raw_json,
            note.updated_at,
          ],
        );
      }

      const listed = await listByWorkspace(db.driver, 'workspace-1', { lifecycle: 'READY' });
      const trash = await listTrash(db.driver);

      expect(listed.rows.map((note) => note.id)).toEqual(['note-READY']);
      expect(trash.rows.map((note) => note.id)).toEqual(['note-TOMBSTONED']);
    } finally {
      await db.close();
    }
  });

  it('round-trips a CREATING note through the projection', () => {
    const row = toNoteRow({
      id: 'note-creating',
      workspaceId: 'workspace-1',
      type: 'TEXT',
      lifecycle: 'CREATING',
      noteGeneration: 1,
      version: 1,
      updatedAt: '2026-12-16T00:00:00.000Z',
    });

    expect(toNoteProjection(row).lifecycle).toBe('CREATING');
  });
});

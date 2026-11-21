/**
 * Две папки на настоящей SQLite: чтение не пересекается, а смена папки ничего не
 * пишет (E8-S7, AC1, AC2; AD-24, AD-37).
 *
 * Тест идёт через ту же сборку, что и экран (`createNotesList`), и через
 * настоящую базу (`openTestDatabase`), а не подделку. Что доказывается:
 * - строки двух папок видит только свой контроллер — пересечения нет;
 * - после чтения обеих папок и возврата в первую ни `notes`, ни `outbox`, ни
 *   `sync_state` не изменились: ни одна строка, ни значение (COUNT и дайджест).
 *
 * Сети здесь нет и быть не может (`src/test/setup.ts` бросает `fetch`).
 */

import { describe, expect, it } from 'vitest';

import { upsertMany, type Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { createNotesList } from '../notesListState';

const PERSONAL = '01JPERSONAL000000000000001';
const SHARED = '01JSHAREDA0000000000000001';

const TABLES = ['notes', 'outbox', 'sync_state'] as const;

type TableName = (typeof TABLES)[number];

function noteInput(id: string, workspaceId: string, updatedAt: string) {
  return {
    id,
    workspaceId,
    type: 'TEXT',
    lifecycle: 'READY',
    noteGeneration: 1,
    version: 1,
    updatedAt,
  };
}

/** Снимок таблиц: количество строк и их значения (дайджест), а не «на глаз». */
async function snapshot(
  db: Db,
): Promise<Readonly<Record<TableName, { readonly count: number; readonly digest: string }>>> {
  const result: Record<string, { readonly count: number; readonly digest: string }> = {};

  for (const table of TABLES) {
    const rows = await db.driver.getAll<Readonly<Record<string, unknown>>>(
      `SELECT * FROM ${table}`,
    );

    result[table] = { count: rows.length, digest: JSON.stringify(rows) };
  }

  return result as Readonly<
    Record<TableName, { readonly count: number; readonly digest: string }>
  >;
}

/** Читает папку той же сборкой, что и экран, и убирает контроллер. */
async function rowsOf(db: Db, workspaceId: string): Promise<readonly string[]> {
  const controller = createNotesList({ workspaceId, mode: 'list' }, async () => db);

  try {
    await controller.loadFirst();

    return controller.getState().rows.map((row) => row.id);
  } finally {
    controller.dispose();
  }
}

describe('две папки на одной SQLite (AC1, AC2)', () => {
  it('разные контроллеры читают только свои строки', async () => {
    const db = await openTestDatabase();

    try {
      await upsertMany(db.driver, [
        noteInput('01JNOTE000000000000PERS1', PERSONAL, '2026-11-16T09:00:00.000Z'),
        noteInput('01JNOTE000000000000A0001', SHARED, '2026-11-16T09:00:00.000Z'),
        noteInput('01JNOTE000000000000A0002', SHARED, '2026-11-16T10:00:00.000Z'),
      ]);

      const personal = createNotesList({ workspaceId: PERSONAL, mode: 'list' }, async () => db);
      const shared = createNotesList({ workspaceId: SHARED, mode: 'list' }, async () => db);

      try {
        await Promise.all([personal.loadFirst(), shared.loadFirst()]);

        expect(personal.getState().rows.map((row) => row.id)).toEqual([
          '01JNOTE000000000000PERS1',
        ]);
        expect(shared.getState().rows.map((row) => row.id)).toEqual([
          '01JNOTE000000000000A0002',
          '01JNOTE000000000000A0001',
        ]);

        // Ни одна строка не видна обеим папкам сразу.
        const personalIds = new Set(personal.getState().rows.map((row) => row.id));
        expect(shared.getState().rows.every((row) => !personalIds.has(row.id))).toBe(true);
      } finally {
        personal.dispose();
        shared.dispose();
      }
    } finally {
      await db.close();
    }
  });

  it('смена папки не меняет notes, outbox и sync_state: COUNT и дайджест', async () => {
    const db = await openTestDatabase();

    try {
      await upsertMany(db.driver, [
        noteInput('01JNOTE000000000000PERS1', PERSONAL, '2026-11-16T09:00:00.000Z'),
        noteInput('01JNOTE000000000000A0001', SHARED, '2026-11-16T09:00:00.000Z'),
      ]);

      // Непустые курсор и очередь: чтение папки не смеет их тронуть.
      await db.driver.run(
        `INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation)
         VALUES (?, ?, ?, ?)`,
        ['01K8E9J6DGNQ4X2ZH4T7W3C5YM', 'cursor-1', 'watermark-1', 1],
      );
      await db.driver.run(
        `INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          '01JCOMMAND000000000000001',
          '01JNOTE000000000000DRF1',
          'CREATE_NOTE',
          '{"commandId":"01JCOMMAND000000000000001","type":"CREATE_NOTE","workspaceId":"01JOTHER0000000000000001","note":{"id":"01JNOTE000000000000DRF1","type":"TEXT"}}',
          'PENDING',
          0,
        ],
      );

      const before = await snapshot(db);

      // Сравнение не пустое: строки, курсор и команда действительно есть.
      expect(before.notes.count).toBe(2);
      expect(before.outbox.count).toBe(1);
      expect(before.sync_state.count).toBe(1);

      // Пользователь открывает одну папку, другую и возвращается в первую.
      expect(await rowsOf(db, SHARED)).toEqual(['01JNOTE000000000000A0001']);
      expect(await rowsOf(db, PERSONAL)).toEqual(['01JNOTE000000000000PERS1']);
      expect(await rowsOf(db, SHARED)).toEqual(['01JNOTE000000000000A0001']);

      const after = await snapshot(db);

      expect(after).toEqual(before);
      // Курсор и команда — те же значения, а не только то же число строк.
      expect(
        await db.driver.getAll(
          'SELECT cursor, watermark, authorization_generation FROM sync_state',
        ),
      ).toEqual([{ cursor: 'cursor-1', watermark: 'watermark-1', authorization_generation: 1 }]);
      expect(await db.driver.getAll('SELECT state, attempts FROM outbox')).toEqual([
        { state: 'PENDING', attempts: 0 },
      ]);
    } finally {
      await db.close();
    }
  });
});

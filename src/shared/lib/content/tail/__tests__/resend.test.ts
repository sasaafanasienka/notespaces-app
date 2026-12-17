/**
 * Переотправка неподтверждённого хвоста в контракте 2.0.0 (E11-S1, AD-59).
 *
 * В 1.1.0 модуль отправлял строки `yjs_updates` SYNC-кадрами. С 2.0.0 запись
 * идёт только save-пакетом (`SAVE`), поэтому переотправка SYNC отключена:
 * функция лишь честно считает неподтверждённый хвост и ничего не шлёт и не
 * подтверждает. Здесь доказывается именно это, а не старый поток.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import type { Db, SqlDriver } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { resendPendingTail } from '../resend';
import { appendUpdate, markAcked, quarantine } from '../tailRepository';

const NOTE_ID = 'note-e9-s5';
const GENERATION = 3;
const OTHER_GENERATION = 4;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

function updateBytes(label: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText('title').insert(0, label);

  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();

  return bytes;
}

async function append(
  database: Db,
  label: string,
  options: { readonly generation?: number } = {},
): Promise<{ readonly seq: number; readonly update: Uint8Array }> {
  const update = updateBytes(label);

  const seq = await appendUpdate(database.driver, {
    noteId: NOTE_ID,
    generation: options.generation ?? GENERATION,
    update,
  });

  return { seq, update };
}

async function rowsOf(
  database: Db,
): Promise<readonly { seq: number; acked: number; quarantined: number; bytes: number }[]> {
  return database.driver.getAll(
    `SELECT seq, acked, quarantined, length("update") AS bytes
     FROM yjs_updates ORDER BY seq ASC`,
  );
}

function openWith(driver: SqlDriver): { openDatabase: () => Promise<{ driver: SqlDriver }> } {
  return { openDatabase: async () => ({ driver }) };
}

describe('resendPendingTail: SYNC-переотправка отключена (E11-S1)', () => {
  it('never calls the sender and reports the pending remainder', async () => {
    const database = await openDatabase();
    await append(database, 'one');
    await append(database, 'two');
    await append(database, 'three');
    let sends = 0;

    const outcome = await resendPendingTail(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        send: () => {
          sends += 1;
          return true;
        },
      },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(outcome).toEqual({ ok: true, sent: 0, remaining: 3 });
    expect(sends).toBe(0);
  });

  it('counts only unacked non-quarantined rows of the current generation', async () => {
    const database = await openDatabase();
    const acked = await append(database, 'acked');
    const quarantined = await append(database, 'quarantined');
    await append(database, 'live');
    await append(database, 'other generation', { generation: OTHER_GENERATION });

    await markAcked(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      seqs: [acked.seq],
    });
    await quarantine(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      seqs: [quarantined.seq],
      reason: 'GENERATION_MISMATCH',
    });

    const outcome = await resendPendingTail(
      { noteId: NOTE_ID, generation: GENERATION, send: () => true },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(outcome).toEqual({ ok: true, sent: 0, remaining: 1 });
  });

  it('does not mutate rows: no acked flag, no deletion, no new seq', async () => {
    const database = await openDatabase();
    await append(database, 'one');
    await append(database, 'two');

    const before = await rowsOf(database);

    await resendPendingTail(
      { noteId: NOTE_ID, generation: GENERATION, send: () => true },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(await rowsOf(database)).toEqual(before);
  });

  it('returns TAIL_READ_FAILED without throwing and sends nothing', async () => {
    const failing: SqlDriver = {
      exec: async () => undefined,
      run: async () => undefined,
      getAll: async () => {
        throw new Error('disk I/O error');
      },
      withExclusiveTransaction: async (task) => task(failing),
    };
    let sends = 0;

    const outcome = await resendPendingTail(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        send: () => {
          sends += 1;
          return true;
        },
      },
      openWith(failing),
    );

    expect(outcome).toEqual({ ok: false, code: 'TAIL_READ_FAILED' });
    expect(sends).toBe(0);
  });

  it('an empty tail is a successful no-op', async () => {
    const database = await openDatabase();

    const outcome = await resendPendingTail(
      { noteId: NOTE_ID, generation: GENERATION, send: () => true },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(outcome).toEqual({ ok: true, sent: 0, remaining: 0 });
  });
});

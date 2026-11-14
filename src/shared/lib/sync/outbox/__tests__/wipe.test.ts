/**
 * Wipe чистит очередь намерения (E6-S2, AC1; AD-37).
 *
 * `outbox` — такие же пользовательские данные, как проекция и контент: оставить
 * её живой после logout значило бы отправить после входа другого пользователя
 * чужие команды. Проверяется на настоящей базе и настоящих строках очереди, а не
 * на списке констант: список — единственный источник wipe, но доказательство —
 * пустая таблица после вызова.
 *
 * Тесты без сети (NFR2): только SQLite на временном файле.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import { wipeSessionData } from '@/shared/lib/session';
import { openTestDatabase } from '@/test/database';

import { enqueueCommand, markInFlight, nextBatch, recoverInFlight } from '..';
import { commandIds, countRows, createNoteInput, deleteNoteInput } from './support';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

describe('outbox в скоупе сессии (AC1, AD-37)', () => {
  it('is listed as a session-scoped table', () => {
    expect(SESSION_SCOPED_TABLES).toContain('outbox');
  });

  it('is emptied by the wipe together with the rest of the user data', async () => {
    const database = await openDatabase();
    const nextCommandId = commandIds();

    await enqueueCommand(database.driver, deleteNoteInput('01JNOTE'), {
      createCommandId: nextCommandId,
    });
    const inFlight = await enqueueCommand(database.driver, createNoteInput('01JNOTE-2'), {
      createCommandId: nextCommandId,
    });
    await markInFlight(database.driver, [inFlight.commandId]);

    expect(await countRows(database)).toBe(2);

    await wipeSessionData(database);

    expect(await countRows(database)).toBe(0);
    // Очередь пуста и с точки зрения потребителя: ни батча, ни рестарта.
    expect(await nextBatch(database.driver)).toEqual({ commands: [] });
    expect(await recoverInFlight(database.driver)).toBe(0);
  });

  it('keeps the table after the wipe: schema stays, rows go', async () => {
    const database = await openDatabase();

    await wipeSessionData(database);

    const tables = await database.driver.getAll<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    expect(tables.map(({ name }) => name)).toContain('outbox');
    expect(await countRows(database)).toBe(0);
  });
});

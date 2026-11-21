/**
 * Справочник имён областей на настоящем SQLite (миграция v8, AD-24, AD-37).
 *
 * Проверяются четыре вещи, которые легко разъезжаются:
 * 1. повторная запись обновляет строку, а не создаёт вторую — переименование
 *    области доезжает до справочника без дублей;
 * 2. имя, `kind` и `lifecycle` читаются обратно как есть, включая неизвестные
 *    значения enum (AD-38);
 * 3. пустой вход — no-op: проход без областей не чистит справочник;
 * 4. одиночная запись (`upsertOne`) работает внутри чужой транзакции — так её
 *    зовёт страница pull, у которой своя транзакция (AD-25).
 *
 * База — файл во временном каталоге (`openTestDatabase`): у `:memory:` другой
 * режим журнала, а поведение должно совпадать с приложением (WAL).
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '../../db/driver';
import { openTestDatabase } from '@/test/database';

import { listAll, upsertMany, upsertOne } from '../workspacesRepository';

let db: Db | undefined;

/** Метка записи фиксирована: тест проверяет хранение, а не часы. */
const STAMP = '2026-11-19T00:00:00.000Z';

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDb(): Promise<Db> {
  const database = await openTestDatabase();
  db = database;

  return database;
}

describe('workspacesRepository: справочник имён областей (v8)', () => {
  it('writes the directory and reads it back ordered by id', async () => {
    const database = await openDb();

    await upsertMany(database.driver, [
      { id: 'ws-b', name: 'Папка B', kind: 'SHARED', lifecycle: 'READY', updatedAt: STAMP },
      { id: 'ws-a', name: 'Папка A', kind: 'PERSONAL', lifecycle: 'READY', updatedAt: STAMP },
      { id: 'ws-c', name: 'Папка C', kind: 'SHARED', lifecycle: 'TOMBSTONED', updatedAt: STAMP },
    ]);

    const records = await listAll(database.driver);

    expect(records.map((record) => record.id)).toEqual(['ws-a', 'ws-b', 'ws-c']);
    expect(records.map((record) => record.name)).toEqual(['Папка A', 'Папка B', 'Папка C']);
    expect(records.map((record) => record.kind)).toEqual(['PERSONAL', 'SHARED', 'SHARED']);
    expect(records.map((record) => record.lifecycle)).toEqual(['READY', 'READY', 'TOMBSTONED']);
    // Метку записи передаёт вызывающий: она непустая и разбирается как инстант.
    expect(Number.isFinite(Date.parse(records[0]?.updatedAt ?? ''))).toBe(true);
  });

  it('updates the row on a repeated write instead of adding a second one (переименование)', async () => {
    const database = await openDb();

    await upsertMany(database.driver, [
      { id: 'ws-a', name: 'Старое имя', kind: 'SHARED', lifecycle: 'READY', updatedAt: STAMP },
    ]);
    await upsertMany(database.driver, [
      { id: 'ws-a', name: 'Новое имя', kind: 'SHARED', lifecycle: 'DELETING', updatedAt: STAMP },
    ]);

    const records = await listAll(database.driver);

    expect(records).toHaveLength(1);
    expect(records[0]?.name).toBe('Новое имя');
    expect(records[0]?.lifecycle).toBe('DELETING');
  });

  it('keeps unknown enum values as they came (AD-38)', async () => {
    const database = await openDb();

    await upsertMany(database.driver, [
      { id: 'ws-x', name: 'Будущее', kind: 'TEAM', lifecycle: 'ARCHIVED', updatedAt: STAMP },
    ]);

    const records = await listAll(database.driver);

    expect(records[0]).toMatchObject({ kind: 'TEAM', lifecycle: 'ARCHIVED' });
  });

  it('treats an empty input as a no-op and does not clear the directory', async () => {
    const database = await openDb();

    await upsertMany(database.driver, [
      { id: 'ws-a', name: 'Папка A', kind: 'PERSONAL', lifecycle: 'READY', updatedAt: STAMP },
    ]);
    await upsertMany(database.driver, []);

    expect(await listAll(database.driver)).toHaveLength(1);
  });

  it('writes one row inside the caller transaction (upsertOne)', async () => {
    const database = await openDb();

    await database.driver.withExclusiveTransaction(async (tx) => {
      await upsertOne(tx, {
        id: 'ws-a',
        name: 'Папка A',
        kind: 'SHARED',
        lifecycle: 'READY',
        updatedAt: '2026-11-19T00:00:00.000Z',
      });
    });

    const records = await listAll(database.driver);

    expect(records).toEqual([
      {
        id: 'ws-a',
        name: 'Папка A',
        kind: 'SHARED',
        lifecycle: 'READY',
        updatedAt: '2026-11-19T00:00:00.000Z',
      },
    ]);
  });
});

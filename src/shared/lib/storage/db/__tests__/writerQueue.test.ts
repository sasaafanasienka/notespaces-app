/**
 * Очередь писателя: одна эксклюзивная транзакция за раз (AD-25, E2-S6 AC2).
 *
 * Проверяется то, что раньше держалось на удаче: два писателя, пришедшие
 * одновременно, не открывают вторую транзакцию поверх первой. Учёт бюджета и
 * вытеснение удлинили транзакцию записи снапшота (AD-55), и пересечение стало
 * воспроизводимым: второй `BEGIN IMMEDIATE` падал с «cannot start a transaction
 * within a transaction» и уносил запись с собой.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Прокручивает микрозадачи: транзакции завершаются без реального времени. */
async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve();
  }
}

describe('withExclusiveTransaction: сериализованный писатель (AD-25)', () => {
  it('lets two concurrent writers both commit instead of nesting BEGIN', async () => {
    const database = await openDatabase();

    const write = (id: string): Promise<void> =>
      database.driver.withExclusiveTransaction(async (tx) => {
        // Пауза внутри транзакции — то, что появилось вместе с учётом бюджета:
        // между `BEGIN` и `COMMIT` теперь есть другие `await`.
        await flushMicrotasks();
        await tx.run(
          'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, NULL, NULL, 0)',
          [id],
        );
      });

    await Promise.all([write('user-a'), write('user-b')]);

    const rows = await database.driver.getAll<{ user_id: string }>(
      'SELECT user_id FROM sync_state ORDER BY user_id',
    );

    expect(rows.map((row) => row.user_id)).toEqual(['user-a', 'user-b']);
  });

  it('keeps the queue moving after a failed transaction', async () => {
    const database = await openDatabase();

    const failing = database.driver.withExclusiveTransaction(async (tx) => {
      await tx.run(
        'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, NULL, NULL, 0)',
        ['user-rolled-back'],
      );
      throw new Error('rollback');
    });

    const following = database.driver.withExclusiveTransaction(async (tx) => {
      await tx.run(
        'INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation) VALUES (?, NULL, NULL, 0)',
        ['user-committed'],
      );
    });

    await expect(failing).rejects.toThrow('rollback');
    await following;

    const rows = await database.driver.getAll<{ user_id: string }>(
      'SELECT user_id FROM sync_state',
    );

    expect(rows.map((row) => row.user_id)).toEqual(['user-committed']);
  });
});

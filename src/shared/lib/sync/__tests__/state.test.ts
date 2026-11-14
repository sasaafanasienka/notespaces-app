import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  EMPTY_SYNC_STATE,
  SyncStateError,
  readSyncState,
  resetCursorInTransaction,
  writeSyncStateInTransaction,
} from '../state';
import { TEST_OTHER_USER_ID, TEST_USER_ID, readSyncStateRows } from './pullSupport';

/**
 * `sync_state`: единственный носитель курсора, watermark и поколения (E6-S4,
 * AC1, AC3, AC7, AC8, AC9).
 *
 * Что доказывается:
 * 1. **Пустое состояние** — не ошибка и не строка: до первой страницы курсора нет,
 *    и это единственный признак «нужен initial snapshot».
 * 2. **Запись только по `user_id`** (AD-37): второй пользователь не видит курсор
 *    первого, а чтение чужого идентификатора не возвращает его строку.
 * 3. **Поколение только растёт** (AC7): запись меньшего значения — типизированный
 *    отказ, а не «тихо проигнорировать»; строка при этом не меняется.
 * 4. **Сброс курсора не трогает поколение** (AC8): оно принадлежит пользователю, а
 *    не курсору.
 */

let db: Db;

beforeEach(async () => {
  db = await openTestDatabase();
});

afterEach(async () => {
  await db.close();
});

/** Запись состояния так, как её делает страница: внутри эксклюзивной транзакции. */
async function write(input: {
  readonly userId?: string;
  readonly cursor: string;
  readonly watermark: string;
  readonly authorizationGeneration: number;
}): Promise<void> {
  await db.driver.withExclusiveTransaction(async (tx) => {
    await writeSyncStateInTransaction(tx, {
      userId: input.userId ?? TEST_USER_ID,
      cursor: input.cursor,
      watermark: input.watermark,
      authorizationGeneration: input.authorizationGeneration,
    });
  });
}

/** Сброс курсора так, как его делает pull: одной транзакцией. */
async function reset(userId = TEST_USER_ID): Promise<void> {
  await db.driver.withExclusiveTransaction(async (tx) => {
    await resetCursorInTransaction(tx, userId);
  });
}

describe('sync_state (E6-S4, AC1)', () => {
  it('returns the empty state when the user has no row yet', async () => {
    expect(await readSyncState(db.driver, TEST_USER_ID)).toEqual(EMPTY_SYNC_STATE);
    expect(EMPTY_SYNC_STATE).toEqual({
      cursor: null,
      watermark: null,
      authorizationGeneration: 0,
    });
  });

  it('writes and reads cursor, watermark and generation of one page', async () => {
    await write({
      cursor: 'cursor-1',
      watermark: 'watermark-1',
      authorizationGeneration: 3,
    });

    expect(await readSyncState(db.driver, TEST_USER_ID)).toEqual({
      cursor: 'cursor-1',
      watermark: 'watermark-1',
      authorizationGeneration: 3,
    });
  });

  it('keeps the state scoped by user and never reuses another user cursor', async () => {
    await write({
      cursor: 'cursor-user-a',
      watermark: 'watermark-a',
      authorizationGeneration: 2,
    });
    await write({
      userId: TEST_OTHER_USER_ID,
      cursor: 'cursor-user-b',
      watermark: 'watermark-b',
      authorizationGeneration: 5,
    });

    expect((await readSyncState(db.driver, TEST_USER_ID)).cursor).toBe('cursor-user-a');
    expect((await readSyncState(db.driver, TEST_OTHER_USER_ID)).cursor).toBe('cursor-user-b');

    // Вторая строка не появилась: ключ — `user_id`, и обновление идёт в неё.
    const rows = await readSyncStateRows(db);
    expect(rows.map((row) => row.user_id)).toEqual([TEST_USER_ID, TEST_OTHER_USER_ID]);
  });

  it('rejects a generation that goes backwards and leaves the row untouched (AC7)', async () => {
    await write({
      cursor: 'cursor-3',
      watermark: 'watermark-3',
      authorizationGeneration: 3,
    });

    await expect(
      write({
        cursor: 'cursor-2',
        watermark: 'watermark-2',
        authorizationGeneration: 2,
      }),
    ).rejects.toBeInstanceOf(SyncStateError);

    await expect(
      write({
        cursor: 'cursor-2',
        watermark: 'watermark-2',
        authorizationGeneration: 2,
      }),
    ).rejects.toMatchObject({ code: 'STALE_AUTHORIZATION_GENERATION' });

    expect(await readSyncState(db.driver, TEST_USER_ID)).toEqual({
      cursor: 'cursor-3',
      watermark: 'watermark-3',
      authorizationGeneration: 3,
    });
  });

  it('keeps the generation on reset and creates the row when it was absent (AC8)', async () => {
    await write({
      cursor: 'cursor-7',
      watermark: 'watermark-7',
      authorizationGeneration: 7,
    });
    await reset();

    expect(await readSyncState(db.driver, TEST_USER_ID)).toEqual({
      cursor: null,
      watermark: null,
      authorizationGeneration: 7,
    });

    // Строки не было: сброс всё равно её заводит, чтобы следующее чтение было
    // стабильным, но поколение при этом остаётся нулевым.
    await reset(TEST_OTHER_USER_ID);

    expect(await readSyncState(db.driver, TEST_OTHER_USER_ID)).toEqual(EMPTY_SYNC_STATE);
  });

  it('accepts an equal generation: повторная страница не обязана поднимать её', async () => {
    await write({
      cursor: 'cursor-1',
      watermark: 'watermark-1',
      authorizationGeneration: 1,
    });
    await write({
      cursor: 'cursor-2',
      watermark: 'watermark-2',
      authorizationGeneration: 1,
    });

    expect(await readSyncState(db.driver, TEST_USER_ID)).toEqual({
      cursor: 'cursor-2',
      watermark: 'watermark-2',
      authorizationGeneration: 1,
    });
  });
});

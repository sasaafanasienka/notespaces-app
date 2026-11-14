/**
 * Состояние синхронизации пользователя: курсор, `watermark` и поколение (E6-S4;
 * AD-7, AD-25, AD-30, AD-32, AD-37).
 *
 * Что здесь есть. Три операции над `sync_state` — прочитать, записать (только
 * внутри уже открытой транзакции страницы) и сбросить курсор с watermark. Ни
 * одной операции без `user_id`: таблица скоупится по пользователю (AD-37), и
 * запрос «все строки» или «строка без владельца» не должен существовать даже
 * как возможность.
 *
 * Чего здесь нет и почему:
 * - **своей транзакции у записи.** Курсор пишется той же эксклюзивной
 *   транзакцией, что и изменения страницы (AD-25, AC3): отдельная транзакция
 *   допустила бы «курсор уехал, а данные нет». Поэтому
 *   `writeSyncStateInTransaction` принимает `tx`, а не драйвер, и открывать
 *   транзакции не умеет.
 * - **разбора курсора.** Курсор непрозрачен: единственное, что клиент имеет
 *   право с ним делать, — сохранить и вернуть серверу (AD-7). Здесь нет ни
 *   `split`, ни `parse`, ни проверки формы.
 * - **сброса generation.** `authorization_generation` принадлежит пользователю,
 *   а не курсору (AC8): сброс курсора её не трогает.
 */

import type { SqlDriver } from '../storage';

/** Состояние синхронизации одного пользователя (AC1, AC7, AC8). */
export interface SyncState {
  /** Сохранённый курсор; `null` — initial sync ещё не применялся. */
  readonly cursor: string | null;
  /** `watermark` последней применённой страницы; `null` — страниц не было. */
  readonly watermark: string | null;
  /** Локальное поколение авторизации; `0` — страниц ещё не было (контракт: ≥ 1). */
  readonly authorizationGeneration: number;
}

/** Состояние до первой применённой страницы. */
export const EMPTY_SYNC_STATE: SyncState = {
  cursor: null,
  watermark: null,
  authorizationGeneration: 0,
};

/** Коды типизированных отказов записи состояния (AD-38). */
export const SYNC_STATE_ERROR_CODES = ['STALE_AUTHORIZATION_GENERATION'] as const;

/** Код отказа записи состояния. */
export type SyncStateErrorCode = (typeof SYNC_STATE_ERROR_CODES)[number];

/**
 * Запись состояния нарушила инвариант (AC7).
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан отличать «поколение
 * пошло назад» от любого другого отказа базы, не разбирая сообщение. В сообщении
 * — только числа поколений, ни курсора, ни `watermark` (AD-39).
 */
export class SyncStateError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: SyncStateErrorCode;

  constructor(code: SyncStateErrorCode, message: string) {
    super(message);
    this.name = 'SyncStateError';
    this.code = code;
  }
}

/** Вход записи состояния: всё, что пишется одной транзакцией страницы (AC3). */
export interface SyncStateWrite {
  /** Пользователь текущей сессии: единственный ключ `sync_state` (AD-37). */
  readonly userId: string;
  /** `nextCursor` применённой страницы. */
  readonly cursor: string;
  /** `watermark` применённой страницы. */
  readonly watermark: string;
  /** `authorizationGeneration` страницы; только растёт (AC7). */
  readonly authorizationGeneration: number;
}

const SELECT_SYNC_STATE_SQL = `
SELECT cursor, watermark, authorization_generation
FROM sync_state
WHERE user_id = ?
`;

/**
 * Пишет курсор, `watermark` и поколение, проверяя монотонность поколения (AC7).
 *
 * `ON CONFLICT` не даёт появиться второй строке пользователя; `WHERE` не
 * используется, потому что запись меньшего поколения — не «тихо проигнорировать»,
 * а нарушение инварианта: вызывающий обязан узнать об этом (AC7: поколение только
 * растёт).
 */
const UPSERT_SYNC_STATE_SQL = `
INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation)
VALUES (?, ?, ?, ?)
ON CONFLICT(user_id) DO UPDATE SET
  cursor = excluded.cursor,
  watermark = excluded.watermark,
  authorization_generation = excluded.authorization_generation
`;

/**
 * Сброс курсора и `watermark` одной строкой (AC8).
 *
 * `INSERT … ON CONFLICT DO UPDATE` вместо `UPDATE`: строка пользователя
 * появляется даже если её не было до сброса, поэтому последующее чтение не
 * зависит от истории. `authorization_generation` в `DO UPDATE` не входит —
 * поколение принадлежит пользователю, а не курсору (AC8), а в `INSERT` берётся
 * `0` только для пользователя, у которого страниц ещё не было.
 */
const RESET_CURSOR_SQL = `
INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation)
VALUES (?, NULL, NULL, 0)
ON CONFLICT(user_id) DO UPDATE SET
  cursor = NULL,
  watermark = NULL
`;

/** Читает состояние пользователя; отсутствие строки — `EMPTY_SYNC_STATE` (AC1). */
export async function readSyncState(
  driver: SqlDriver,
  userId: string,
): Promise<SyncState> {
  const rows = await driver.getAll<{
    cursor: string | null;
    watermark: string | null;
    authorization_generation: number;
  }>(SELECT_SYNC_STATE_SQL, [userId]);
  const row = rows[0];

  if (row === undefined) {
    return EMPTY_SYNC_STATE;
  }

  return {
    cursor: row.cursor,
    watermark: row.watermark,
    authorizationGeneration: row.authorization_generation,
  };
}

/**
 * Записывает состояние внутри уже открытой транзакции страницы (AC3, AC7).
 *
 * Курсор и `watermark` записываются **после** изменений той же транзакции —
 * порядок вызовов задаёт `applyPageInTransaction`, а не эта функция; здесь
 * важно только то, что своей транзакции у записи нет.
 */
export async function writeSyncStateInTransaction(
  tx: SqlDriver,
  input: SyncStateWrite,
): Promise<void> {
  const current = await readSyncState(tx, input.userId);

  if (input.authorizationGeneration < current.authorizationGeneration) {
    throw new SyncStateError(
      'STALE_AUTHORIZATION_GENERATION',
      `Sync state generation ${input.authorizationGeneration} is below the stored ${current.authorizationGeneration}`,
    );
  }

  await tx.run(UPSERT_SYNC_STATE_SQL, [
    input.userId,
    input.cursor,
    input.watermark,
    input.authorizationGeneration,
  ]);
}

/**
 * Сбрасывает курсор и `watermark` одной транзакцией вызывающего (AC8, AC2).
 *
 * `authorization_generation` не сбрасывается: она принадлежит пользователю, а не
 * курсору. Повторный `changeId`/страница от этого не появляются — сброс лишь
 * заставляет следующий проход начать с initial snapshot.
 */
export async function resetCursorInTransaction(
  tx: SqlDriver,
  userId: string,
): Promise<void> {
  await tx.run(RESET_CURSOR_SQL, [userId]);
}

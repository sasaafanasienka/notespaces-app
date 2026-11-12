/**
 * Учёт объёма контента на устройстве (E2-S6, AC1; AD-55).
 *
 * Что считается. Сумма `length(state)` по `yjs_snapshot` плюс `length(update)` по
 * `yjs_updates`, если такая таблица существует. Это байты, а не base64-длина и не
 * «число строк»: base64 завысил бы объём на треть, а число строк ничего не говорит
 * о бюджете — двадцать пять заметок по 512 KiB уже 12 MiB, и «25 строк» выглядели
 * бы безобидно.
 *
 * Почему один запрос, а не два прохода. Учёт вызывается после каждой записи
 * снапшота и после каждой пачки prefetch — то есть часто. Один `SELECT` с двумя
 * подзапросами отдаёт ровно ту сумму, которая сравнивается с бюджетом, и не даёт
 * шанса посчитать снапшоты и tail-апдейты в разные моменты времени: между двумя
 * запросами могла пройти чужая запись, и сумма перестала бы быть суммой.
 *
 * Почему `yjs_updates` проверяется через `sqlite_master`, а не создаётся. Таблицы
 * tail-апдейтов в Epic 2 нет и быть не должно (инвариант 6 эпика, AD-35): она
 * появляется вместе с realtime-эпиком. Но правило AD-55 «не вытеснять заметку с
 * неотправленными правками» обязано быть написано уже сейчас, иначе при появлении
 * таблицы его пришлось бы дописывать в вытеснение задним числом. Поэтому условие
 * существует как условный запрос: пока таблицы нет, проверка — no-op; когда она
 * появится, тот же код начнёт её читать. Миграция при этом не меняется.
 *
 * Чего здесь нет: политики (что и в каком порядке вытеснять) и транзакции. Оба
 * решения живут в `eviction.ts`, потому что учёт — это измерение, а не решение.
 */

import type { SqlDriver } from '../../storage';

/** Имя таблицы tail-апдейтов: в Epic 2 её нет, появится с realtime (AD-34). */
export const YJS_UPDATES_TABLE = 'yjs_updates';

/** Снимок объёма контента: байты и число строк снапшота (AC1, AC9). */
export interface ContentUsage {
  /** `SUM(length(state))` + `SUM(length(update))`, байт (AC1). */
  readonly bytes: number;
  /** Число строк `yjs_snapshot` — для панели диагностики (AC9). */
  readonly snapshotRows: number;
}

/** Строка ответа SQLite на запрос объёма. */
interface BytesRow {
  readonly bytes: number | null;
}

/** Строка ответа SQLite на запрос числа строк. */
interface CountRow {
  readonly total: number | null;
}

/**
 * Есть ли в базе таблица с таким именем (AC3).
 *
 * Читается `sqlite_master` — единственный способ узнать схему, не пытаясь
 * выполнить запрос к несуществующей таблице и не ловя ошибку «no such table» как
 * сигнал. Ошибка неотличима от настоящей поломки схемы, поэтому сигналом она
 * быть не может.
 */
export async function tableExists(driver: SqlDriver, table: string): Promise<boolean> {
  const rows = await driver.getAll<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [table],
  );

  return rows.length > 0;
}

/**
 * Занятый объём контента, байт (AC1).
 *
 * Один запрос. Когда `yjs_updates` нет, второй подзапрос просто не попадает в
 * текст: `SUM` по несуществующей таблице — это ошибка планировщика, а не ноль.
 */
export async function contentBytes(driver: SqlDriver): Promise<number> {
  const hasUpdates = await tableExists(driver, YJS_UPDATES_TABLE);
  const sql = hasUpdates
    ? `SELECT COALESCE((SELECT SUM(length(state)) FROM yjs_snapshot), 0)
              + COALESCE((SELECT SUM(length("update")) FROM yjs_updates), 0) AS bytes`
    : 'SELECT COALESCE(SUM(length(state)), 0) AS bytes FROM yjs_snapshot';

  const rows = await driver.getAll<BytesRow>(sql);

  return Number(rows[0]?.bytes ?? 0);
}

/** Число строк снапшота: «сколько заметок с контентом» для панели (AC9). */
export async function snapshotRows(driver: SqlDriver): Promise<number> {
  const rows = await driver.getAll<CountRow>('SELECT COUNT(*) AS total FROM yjs_snapshot');

  return Number(rows[0]?.total ?? 0);
}

/** Объём и число строк одним проходом для диагностики (AC1, AC9). */
export async function readContentUsage(driver: SqlDriver): Promise<ContentUsage> {
  return {
    bytes: await contentBytes(driver),
    snapshotRows: await snapshotRows(driver),
  };
}

/**
 * Есть ли у заметки неотправленные или карантинные апдейты (AC3).
 *
 * `acked = 0` — локальная правка ещё не подтверждена сервером, `quarantined = 1`
 * — правка из старой generation ждёт решения пользователя (AD-35). В обоих
 * случаях снапшот — единственная копия материала, и вытеснять его нельзя: это
 * была бы тихая потеря данных, которая выглядит как «заметка пропала» (AD-55).
 *
 * Пока таблицы нет (Epic 2), ответ всегда `false`: в схеме эпика нет ни одной
 * строки, которую эта функция могла бы найти.
 */
export async function hasUnackedOrQuarantined(
  driver: SqlDriver,
  noteId: string,
): Promise<boolean> {
  if (!(await tableExists(driver, YJS_UPDATES_TABLE))) {
    return false;
  }

  const rows = await driver.getAll<{ note_id: string }>(
    `SELECT note_id FROM ${YJS_UPDATES_TABLE}
     WHERE note_id = ? AND (acked = 0 OR quarantined = 1)
     LIMIT 1`,
    [noteId],
  );

  return rows.length > 0;
}

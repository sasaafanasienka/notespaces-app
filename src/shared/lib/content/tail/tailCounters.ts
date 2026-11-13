/**
 * Счётчики хвоста открытой заметки (E3H-S4, AC3; AD-39, AD-25).
 *
 * Зачем отдельная функция. На release-сборке файл базы снаружи не прочитать, а
 * приёмке нужно видеть, сколько хвоста `yjs_updates` осталось у открытой
 * заметки. Считать это в JS значило бы вытащить BLOB'ы в память — то есть
 * ровно то, что AD-39 запрещает показывать и логировать. Поэтому оба числа
 * считает SQL: `COUNT(*)` строк и `SUM(length("update"))` байт; наружу уходят
 * два числа, и ничего кроме них.
 *
 * Почему без фильтра по `generation`. Счётчик отвечает на вопрос «сколько
 * хвоста лежит у этой заметки сейчас», а строки старой generation тоже лежат в
 * таблице и тоже занимают место (AD-35). Фильтр по generation показал бы
 * меньше, чем есть на диске, и вопрос «сколько осталось» получил бы неверный
 * ответ.
 *
 * `COALESCE` обязателен: у заметки без строк `SUM` вернёт `NULL`, а не 0, и
 * счётчик байт показывал бы «ничего» вместо нуля.
 */

import type { SqlDriver } from '../../storage';

/** Два числа хвоста: строки и их байты. Ни id, ни байтов апдейта здесь нет. */
export interface TailCounters {
  readonly rows: number;
  readonly bytes: number;
}

const TAIL_COUNTERS_SQL = `
SELECT COUNT(*) AS update_rows, COALESCE(SUM(length("update")), 0) AS update_bytes
FROM yjs_updates
WHERE note_id = ?
`;

interface TailCountersRow {
  readonly update_rows: number | null;
  readonly update_bytes: number | null;
}

/**
 * Приводит агрегат SQLite к неотрицательному целому.
 *
 * `node:sqlite` и `expo-sqlite` возвращают число, но драйвер обещает только
 * «строка результата»: `NULL`, `NaN` и дробь здесь означают испорченный ответ, и
 * показывать их на экране нельзя. Ноль — честное «считать нечего».
 */
function toCount(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }

  return Math.trunc(value);
}

/**
 * Читает `COUNT(*)` и `SUM(length("update"))` по заметке (AC3).
 *
 * Транзакция не открывается: это два агрегата одним SELECT'ом, писателя они не
 * блокируют и состояние не меняют (AD-25).
 */
export async function readTailCounters(
  driver: SqlDriver,
  noteId: string,
): Promise<TailCounters> {
  const rows = await driver.getAll<TailCountersRow>(TAIL_COUNTERS_SQL, [noteId]);
  const row = rows[0];

  return {
    rows: toCount(row?.update_rows),
    bytes: toCount(row?.update_bytes),
  };
}

/**
 * Что показать на служебном экране (AC3).
 *
 * `no-open-note` — открытой заметки нет: числа не показываются и другая заметка
 * не подставляется. `counters` — две готовые строки ровно из чисел: ни текста
 * заметки, ни `noteId` в них попасть не может по построению. `error` — чтение не
 * удалось; причина не печатается, потому что в тексте ошибки может оказаться SQL.
 */
export type TailCountersView =
  | { readonly kind: 'no-open-note' }
  | { readonly kind: 'error' }
  | { readonly kind: 'counters'; readonly rowsText: string; readonly bytesText: string };

/** Вход `resolveTailCountersView`: то, что экран уже знает. */
export interface TailCountersViewInput {
  /** Открытая заметка (`setOpenNoteId`); `null` — открытой нет. */
  readonly openNoteId: string | null;
  /** Прочитанные числа; `null` — чтения не было или оно не удалось. */
  readonly counters: TailCounters | null;
  /** Чтение упало: показывается отказ, а не «считать нечего». */
  readonly failed?: boolean;
}

/**
 * Решает, что нарисовать на служебном экране (AC3).
 *
 * Порядок важен: отсутствие открытой заметки сильнее всего остального —
 * подставить чужой хвост было бы враньём, поэтому `counters` без `openNoteId`
 * отбрасываются.
 */
export function resolveTailCountersView(input: TailCountersViewInput): TailCountersView {
  if (input.openNoteId === null) {
    return { kind: 'no-open-note' };
  }

  if (input.failed === true || input.counters === null) {
    return { kind: 'error' };
  }

  return {
    kind: 'counters',
    rowsText: String(input.counters.rows),
    bytesText: String(input.counters.bytes),
  };
}

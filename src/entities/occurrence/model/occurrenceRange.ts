/**
 * Диапазон occurrence: чтение проекции по `local_date` (E7-S6, AC1; AD-14, AD-24,
 * AD-40).
 *
 * Что здесь есть. Границы диапазона как транспортный параметр (`from`/`to` —
 * строки `YYYY-MM-DD`), чтение строк заметки за диапазон и границы того, что уже
 * лежит в проекции. Своего SQL у модуля нет: запрос
 * `WHERE note_id = ? AND local_date BETWEEN ? AND ? ORDER BY local_date ASC,
 * id ASC` объявлен один раз в репозитории (E7-S1), и второй запрос был бы вторым
 * ответом на вопрос «какие даты у заметки».
 *
 * Границы, которые держит этот модуль:
 * - **сравнение строковое, границы включительны.** `YYYY-MM-DD` упорядочен
 *   лексикографически так же, как календарно, поэтому `BETWEEN` включителен с
 *   обеих сторон и не зависит от таймзоны устройства (AD-40);
 * - **`from > to` — не ошибка, а пусто.** Обратный диапазон возвращает пустой
 *   список: экран рисует «в этом диапазоне дат нет», а не экран отказа. Поэтому
 *   `isRangeReady` проверяет только форму, но не порядок;
 * - **ни одного `Date`.** Значение отдаётся теми же байтами, что лежит в
 *   колонке: ни разбора, ни форматирования, ни пересчёта в таймзону устройства.
 *   `localDate` — календарный день в таймзоне серии, и он не инстант (AD-14).
 */

import {
  listOccurrencesInRange,
  type OccurrenceRecord,
  type SqlDriver,
} from '@/shared/lib/storage';

/**
 * Диапазон дат — ровно два значения, как у `from`/`to` операции
 * `listNoteOccurrences` (`required`, `format: date`).
 */
export interface OccurrenceRange {
  readonly from: string;
  readonly to: string;
}

/** Форма календарного дня `YYYY-MM-DD`: проверка транспорта, не календаря. */
const RANGE_DATE_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/**
 * Границы «всё, что сохранено» — для чтения проекции, а **не** дата серии.
 *
 * Нужны, чтобы получить границы уже прочитанного без вычисления месяца: экран
 * открывается на том, что пришло с сервера, и не выводит ни одной даты сам
 * (AD-14). Серверу это значение не отправляется: у окна `from`/`to` всегда
 * приходят из сохранённых строк или от пользователя. `0000-01-01` и
 * `9999-12-31` — не календарные даты серии, а нижняя и верхняя строки домена
 * `YYYY-MM-DD`, поэтому `BETWEEN` берёт все строки.
 */
export const WHOLE_RANGE: OccurrenceRange = { from: '0000-01-01', to: '9999-12-31' };

/**
 * Готов ли диапазон к чтению и запросу.
 *
 * Проверяется только форма `YYYY-MM-DD`: пустая граница, `2026-13-01` и
 * `31.12.2026` — не диапазон, и запрос с ними был бы `422` вместо честного
 * «укажите диапазон». Порядок границ намеренно не проверяется: `from > to` —
 * штатный пустой результат, а не повод для отказа (AC1).
 */
export function isRangeReady(range: OccurrenceRange): boolean {
  return RANGE_DATE_PATTERN.test(range.from) && RANGE_DATE_PATTERN.test(range.to);
}

/**
 * Строки заметки за диапазон включительно, в порядке `local_date ASC, id ASC`.
 *
 * Сети здесь нет: экран обязан отрисоваться офлайн из SQLite (AD-24). Строки
 * других заметок не возвращаются — `note_id` часть условия.
 */
export async function readOccurrenceRange(
  driver: SqlDriver,
  noteId: string,
  range: OccurrenceRange,
): Promise<readonly OccurrenceRecord[]> {
  return listOccurrencesInRange(driver, noteId, range.from, range.to);
}

/**
 * Границы сохранённых дат заметки или `null`, если строк нет.
 *
 * Это **чтение**, а не вычисление: `from` — `localDate` первой строки, `to` —
 * последней, потому что порядок задан запросом. Ни месяца, ни недели, ни
 * «сегодня» здесь не появляется (AD-14): диапазон календаря остаётся
 * транспортным параметром, а не расписанием.
 */
export async function readStoredRange(
  driver: SqlDriver,
  noteId: string,
): Promise<OccurrenceRange | null> {
  const rows = await readOccurrenceRange(driver, noteId, WHOLE_RANGE);
  const first = rows[0];
  const last = rows[rows.length - 1];

  if (first === undefined || last === undefined) {
    return null;
  }

  return { from: first.localDate, to: last.localDate };
}

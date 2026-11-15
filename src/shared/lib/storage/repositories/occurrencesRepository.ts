/**
 * Репозиторий occurrence: чтение диапазона и одной строки (E7-S1, AC5; AD-14,
 * AD-38, AD-40, AD-49).
 *
 * Что здесь есть и чего нет:
 * - только чтение. Строку `occurrences` пишут подтверждение сервера
 *   (`OCCURRENCE_UPSERT`, E7-S2) и окно `GET /notes/{noteId}/occurrences`
 *   (E7-S6), причём одной и той же транзакционной функцией. В S1 у записи нет
 *   потребителя, поэтому её здесь и нет: проекция — подтверждённое (AD-24);
 * - два горячих запроса — диапазон дат заметки и одна строка по идентификатору.
 *
 * Границы, которые держит этот модуль:
 * - `local_date` не пересчитывается. Это `YYYY-MM-DD` в таймзоне серии, и
 *   значение возвращается теми же байтами, что лежит в колонке: сравнение и
 *   порядок строковые, поэтому диапазон включителен по границам и не зависит от
 *   таймзоны устройства (AD-40);
 * - `id` не разбирается и не собирается. Идентификатор occurrence формирует
 *   сервер, и клиент не имеет права знать его формулу (AD-14): `note_id`,
 *   `schedule_id` и `local_date` берутся из своих колонок, а не из `id`;
 * - неизвестное значение enum не подменяется известным (AD-38). `note_type`,
 *   `schedule_kind` и `status` возвращаются ровно теми строками, что пришли с
 *   сервера; типизированный `Unsupported` появляется на слое выше, у которого
 *   есть словарь известных значений.
 */

import type { Occurrence } from '../../../api';
import type { SqlDriver } from '../db/driver';

/**
 * Occurrence в форме контракта с одним отличием: закрытые enum расширены до
 * строки.
 *
 * Расширение — не копия формы, а требование AD-38: контракт перечисляет
 * известные значения, но строка с незнакомым значением обязана дочитаться как
 * есть, иначе единственным выходом была бы подмена известным. Все остальные
 * поля — ровно `Occurrence` контракта, поэтому второй словарь полей не
 * появляется.
 *
 * `checklistState` остаётся необязательным, как в контракте: поле, которого нет,
 * не подменяется `null` — иначе читатель не смог бы отличить «поля нет» от
 * значения и не смог бы подставить запись туда, где контракт ждёт `Occurrence`
 * (AD-20, AD-49).
 */
export type OccurrenceRecord = Readonly<
  Omit<Occurrence, 'noteType' | 'scheduleKind' | 'status'> & {
    readonly noteType: string;
    readonly scheduleKind: string;
    readonly status: string;
  }
>;

/** Колонки `occurrences` в том виде, в каком их отдаёт драйвер (snake_case). */
export interface OccurrenceRow {
  readonly id: string;
  readonly note_id: string;
  readonly schedule_id: string;
  readonly note_type: string;
  readonly schedule_kind: string;
  readonly local_date: string;
  readonly status: string;
  readonly checklist_state: string | null;
  readonly version: number;
}

/** Колонки `occurrences` в порядке чтения: один список для `SELECT` и маппинга. */
const OCCURRENCE_COLUMNS = [
  'id',
  'note_id',
  'schedule_id',
  'note_type',
  'schedule_kind',
  'local_date',
  'status',
  'checklist_state',
  'version',
] as const;

const SELECT_COLUMNS = OCCURRENCE_COLUMNS.join(', ');

/**
 * Диапазон дат заметки.
 *
 * `BETWEEN` по тексту — ровно то сравнение, которое даёт календарный порядок для
 * `YYYY-MM-DD`, и границы включительны с обеих сторон. `from > to` — не ошибка,
 * а пустой результат: вызывающий (календарь E7-S6) получает пустой список и
 * рисует «в этом диапазоне дат нет», а не экран отказа. Порядок `local_date ASC,
 * id ASC` совпадает с индексом `idx_occurrences_note_date`, поэтому сортировка
 * не требует temp b-tree, а `id` разрешает строки одного дня.
 */
const SELECT_OCCURRENCES_IN_RANGE_SQL = `
SELECT ${SELECT_COLUMNS}
FROM occurrences
WHERE note_id = ? AND local_date BETWEEN ? AND ?
ORDER BY local_date ASC, id ASC
`;

/** Одна строка по серверному идентификатору. */
const SELECT_OCCURRENCE_BY_ID_SQL = `
SELECT ${SELECT_COLUMNS}
FROM occurrences
WHERE id = ?
`;

/**
 * Разбор `checklist_state` из колонки.
 *
 * `NULL` — поля нет: контракт разрешает `checklistState` только для
 * `CHECKLIST` + `RECURRING`, и пустая карта `{}` означала бы другое — «ни один
 * пункт не отмечен». Ключи карты не нормализуются: это идентификаторы элементов
 * документа, и переписывать их клиенту нельзя (AD-20, AD-49). Невалидный JSON —
 * ошибка хранилища: строку пишет только подтверждение сервера, поэтому
 * испорченное значение не выдаётся за «отметок нет».
 */
function parseChecklistState(
  value: string | null,
): Record<string, boolean> | null {
  if (value === null) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('Invalid checklist JSON in occurrences.checklist_state');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Invalid checklist JSON in occurrences.checklist_state');
  }

  return parsed as Record<string, boolean>;
}

/** Строка `occurrences` → occurrence контракта (snake_case → camelCase). */
export function toOccurrence(row: OccurrenceRow): OccurrenceRecord {
  const checklistState = parseChecklistState(row.checklist_state);

  return {
    id: row.id,
    noteId: row.note_id,
    scheduleId: row.schedule_id,
    noteType: row.note_type,
    scheduleKind: row.schedule_kind,
    localDate: row.local_date,
    status: row.status,
    // Поля нет — ключа нет: `null` контракт для `checklistState` не объявляет.
    ...(checklistState === null ? {} : { checklistState }),
    version: row.version,
  };
}

/**
 * Occurrence заметки в диапазоне `from`…`to` включительно, в порядке
 * `local_date ASC, id ASC`.
 *
 * Границы — строки `YYYY-MM-DD` как есть: функция их не разбирает, поэтому
 * смена таймзоны устройства не может сдвинуть ни одной даты (AD-40). Строки
 * других заметок в результат не попадают.
 */
export async function listOccurrencesInRange(
  driver: SqlDriver,
  noteId: string,
  from: string,
  to: string,
): Promise<readonly OccurrenceRecord[]> {
  const rows = await driver.getAll<OccurrenceRow>(SELECT_OCCURRENCES_IN_RANGE_SQL, [
    noteId,
    from,
    to,
  ]);

  return rows.map(toOccurrence);
}

/**
 * Одна occurrence по серверному идентификатору или `null`.
 *
 * Принимается готовый `id`: идентификатор не собирается из `scheduleId` и даты и
 * не разбирается обратно (AD-14), поэтому у функции нет второй формы вызова.
 */
export async function readOccurrence(
  driver: SqlDriver,
  occurrenceId: string,
): Promise<OccurrenceRecord | null> {
  const rows = await driver.getAll<OccurrenceRow>(SELECT_OCCURRENCE_BY_ID_SQL, [
    occurrenceId,
  ]);
  const row = rows[0];

  return row === undefined ? null : toOccurrence(row);
}

/**
 * Репозиторий расписаний: чтение подтверждённого расписания заметки (E7-S1,
 * AC5; AD-14, AD-21, AD-24, AD-40).
 *
 * Что здесь есть и чего нет:
 * - только чтение. В S1 у записи нет потребителя: строку `schedules` пишет pull
 *   (`SCHEDULE_UPSERT` и `Note.schedule`, E7-S2), а команды появляются в E7-S3.
 *   Оптимистичной записи здесь не будет никогда: проекция — подтверждённое
 *   (AD-24), и «показать сразу» сделало бы строку ложью;
 * - одна функция на один горячий запрос — «расписание этой заметки». Списков,
 *   поиска и удаления нет: у них нет вызывающего.
 *
 * Границы, которые держит этот модуль:
 * - `start_date` и `recurrence` не пересчитываются. `startDate` — календарный
 *   день серии (`YYYY-MM-DD`), он возвращается теми же байтами, что лежат в
 *   колонке; правило повторения возвращается разобранным объектом, но без
 *   нормализации: ни один ключ не добавлен, не удалён и не переписан (AD-14,
 *   AD-40);
 * - форма ответа — `Schedule` контракта (camelCase), поэтому второй словарь
 *   полей не появляется: колонки snake_case остаются деталью SQLite.
 */

import type { Schedule, Recurrence } from '../../../api';
import type { SqlDriver } from '../db/driver';

/** Колонки `schedules` в том виде, в каком их отдаёт драйвер (snake_case). */
export interface ScheduleRow {
  readonly id: string;
  readonly note_id: string;
  readonly generation: number;
  readonly start_date: string;
  readonly timezone: string;
  readonly recurrence: string | null;
}

/** Колонки `schedules` в порядке чтения: один список для `SELECT` и маппинга. */
const SCHEDULE_COLUMNS = [
  'id',
  'note_id',
  'generation',
  'start_date',
  'timezone',
  'recurrence',
] as const;

const SELECT_COLUMNS = SCHEDULE_COLUMNS.join(', ');

/**
 * Чтение расписания заметки.
 *
 * `ORDER BY generation DESC, id ASC` — не разрешение конфликта, а
 * детерминированный выбор: у заметки одно расписание (`NOTEREC ||--o| SCHEDULE`),
 * и при замене правила сервер сохраняет `id`, повышая `generation`. Если в базе
 * всё же окажутся две строки (нарушение guard'а E7-S2), повторное чтение обязано
 * вернуть ту же строку, а не случайную.
 */
const SELECT_SCHEDULE_BY_NOTE_SQL = `
SELECT ${SELECT_COLUMNS}
FROM schedules
WHERE note_id = ?
ORDER BY generation DESC, id ASC
LIMIT 1
`;

/**
 * Разбор `recurrence` из колонки.
 *
 * `NULL` — одноразовое расписание (контракт различает случаи именно `null`).
 * Непустое значение возвращается объектом как есть: клиент правило не
 * нормализует и не «приводит» (AD-14). Невалидный JSON — ошибка хранилища, а не
 * повод показать `null`: строку пишет только подтверждение сервера, поэтому
 * испорченное значение означает, что база изменена в обход репозитория, и
 * выдавать её за «расписания нет» значило бы скрыть дефект.
 */
function parseRecurrence(value: string | null): Recurrence | null {
  if (value === null) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('Invalid recurrence JSON in schedules.recurrence');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Invalid recurrence JSON in schedules.recurrence');
  }

  return parsed as Recurrence;
}

/** Строка `schedules` → расписание контракта (snake_case → camelCase). */
export function toSchedule(row: ScheduleRow): Schedule {
  return {
    id: row.id,
    noteId: row.note_id,
    generation: row.generation,
    startDate: row.start_date,
    timezone: row.timezone,
    recurrence: parseRecurrence(row.recurrence),
  };
}

/**
 * Расписание заметки или `null`, если его нет.
 *
 * `null` — не ошибка: заметка без расписания — обычное состояние (E7-S5 рисует
 * по нему «расписания нет»). Пустая строка `id` заметки не превращается в
 * «прочитать первое расписание»: параметр уходит в запрос как есть.
 */
export async function readScheduleByNote(
  driver: SqlDriver,
  noteId: string,
): Promise<Schedule | null> {
  const rows = await driver.getAll<ScheduleRow>(SELECT_SCHEDULE_BY_NOTE_SQL, [noteId]);
  const row = rows[0];

  return row === undefined ? null : toSchedule(row);
}

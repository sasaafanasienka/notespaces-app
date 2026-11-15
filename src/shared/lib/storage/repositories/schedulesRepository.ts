/**
 * Репозиторий расписаний: чтение подтверждённого расписания заметки и запись
 * подтверждения сервера (E7-S1, AC5; E7-S2; AD-14, AD-21, AD-24, AD-40).
 *
 * Что здесь есть и чего нет:
 * - **два читателя и три писателя.** Строку `schedules` пишут только
 *   подтверждения сервера — `SCHEDULE_UPSERT`/`Note.schedule` из pull (E7-S2) —
 *   и барьер авторизации, который её удаляет (AD-32). Оптимистичной записи не
 *   будет никогда: проекция — подтверждённое (AD-24), и «показать сразу» сделало
 *   бы строку ложью. Команды расписания (E7-S3) сюда не пишут: они живут в
 *   outbox байтами (AD-29);
 * - **функции принимают `tx`, а не драйвер.** Страница pull применяется одной
 *   эксклюзивной транзакцией (AD-25), поэтому репозиторий не открывает свою:
 *   вложенных транзакций в очереди писателя нет.
 *
 * Границы, которые держит этот модуль:
 * - `start_date` и `recurrence` не пересчитываются. `startDate` — календарный
 *   день серии (`YYYY-MM-DD`), он возвращается теми же байтами, что лежат в
 *   колонке; правило повторения возвращается разобранным объектом, но без
 *   нормализации: ни один ключ не добавлен, не удалён и не переписан (AD-14,
 *   AD-40);
 * - guard по `generation` — в коде, а не в SQL. `ON CONFLICT … DO UPDATE`
 *   обновляет строку безусловно, поэтому решение «эта доставка новее локальной»
 *   принимается до записи и выражено возвращаемым исходом, который страница
 *   считает `applied`/`ignored`;
 * - форма ответа — `Schedule` контракта (camelCase), поэтому второй словарь
 *   полей не появляется: колонки snake_case остаются деталью SQLite.
 */

import type { Schedule, Recurrence } from '../../../api';
import type { SqlDriver } from '../db/driver';
import type { ProjectionWriteOutcome } from './notesRepository';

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

/** Одна строка по идентификатору расписания: барьеру нужно знать её заметку. */
const SELECT_SCHEDULE_BY_ID_SQL = `
SELECT ${SELECT_COLUMNS}
FROM schedules
WHERE id = ?
`;

/**
 * Расписание по его собственному идентификатору или `null`.
 *
 * Читатель появился вместе с `TOMBSTONE` с `entityType = SCHEDULE` (E7-S2):
 * изменение называет только `scheduleId`, а чтобы убрать это же расписание из
 * `raw_json` заметки (один ответ на вопрос «какое расписание у заметки»), нужно
 * знать `note_id` до удаления строки.
 */
export async function readScheduleById(
  driver: SqlDriver,
  scheduleId: string,
): Promise<Schedule | null> {
  const rows = await driver.getAll<ScheduleRow>(SELECT_SCHEDULE_BY_ID_SQL, [scheduleId]);
  const row = rows[0];

  return row === undefined ? null : toSchedule(row);
}

/**
 * Запись расписания подтверждением сервера (E7-S2, AC1; AD-21).
 *
 * Guard по `generation` — здесь, а не в SQL: `generation` растёт на сервере при
 * замене правила (AD-21), и доставка с прежним или меньшим значением не имеет
 * права перетереть более новую. Идемпотентность повторной доставки страницы
 * держится именно на монотонности версии, а не на таблице `change_id` (E6-S4,
 * AC5).
 *
 * Строки того же `note_id` с другим `id` сносятся: у заметки одно расписание
 * (`NOTEREC ||--o| SCHEDULE`), и если `id` всё же сменился (контракт этого не
 * разрешает, но проверять это должен сервер), две строки дали бы два ответа на
 * один вопрос. Удаление идёт до вставки и в той же транзакции вызывающего.
 *
 * `start_date` и `recurrence` пишутся дословно: `startDate` — календарный день
 * серии, а не инстант (AD-40), правило повторения — серверная семантика, которую
 * клиент не нормализует (AD-14).
 */
const UPSERT_SCHEDULE_SQL = `
INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  note_id = excluded.note_id,
  generation = excluded.generation,
  start_date = excluded.start_date,
  timezone = excluded.timezone,
  recurrence = excluded.recurrence
`;

/** Снос прежней строки заметки при смене `id` расписания. */
const DELETE_OTHER_SCHEDULES_SQL = 'DELETE FROM schedules WHERE note_id = ? AND id <> ?';

const COUNT_SCHEDULES_BY_NOTE_SQL = 'SELECT COUNT(*) AS total FROM schedules WHERE note_id = ?';

const DELETE_SCHEDULES_BY_NOTE_SQL = 'DELETE FROM schedules WHERE note_id = ?';

const DELETE_SCHEDULE_BY_ID_SQL = 'DELETE FROM schedules WHERE id = ?';

export async function upsertSchedule(
  tx: SqlDriver,
  schedule: Schedule,
): Promise<ProjectionWriteOutcome> {
  const existing = await tx.getAll<{ id: string; generation: number }>(
    SELECT_SCHEDULE_BY_NOTE_SQL,
    [schedule.noteId],
  );
  const current = existing[0];

  if (current !== undefined && schedule.generation <= current.generation) {
    return { written: false, existed: true };
  }

  await tx.run(DELETE_OTHER_SCHEDULES_SQL, [schedule.noteId, schedule.id]);
  await tx.run(UPSERT_SCHEDULE_SQL, [
    schedule.id,
    schedule.noteId,
    schedule.generation,
    schedule.startDate,
    schedule.timezone,
    schedule.recurrence === null ? null : JSON.stringify(schedule.recurrence),
  ]);

  return { written: true, existed: current !== undefined };
}

/**
 * Удаляет расписание заметки (E7-S2, AC4; AD-32): `Note.schedule = null` значит
 * «расписания нет», и строка обязана исчезнуть вместе с датами этой пары.
 *
 * Возвращает число удалённых строк, а не `void`: счётчики `PurgeCounts` и
 * события страницы несут числа, и `run` счётчика не отдаёт.
 */
export async function deleteScheduleByNote(tx: SqlDriver, noteId: string): Promise<number> {
  const counted = await tx.getAll<{ total: number }>(COUNT_SCHEDULES_BY_NOTE_SQL, [noteId]);
  await tx.run(DELETE_SCHEDULES_BY_NOTE_SQL, [noteId]);

  return counted[0]?.total ?? 0;
}

/** Удаляет расписание по его идентификатору (`TOMBSTONE`, E7-S2, AC3). */
export async function deleteScheduleById(
  tx: SqlDriver,
  scheduleId: string,
): Promise<number> {
  const counted = await tx.getAll<{ total: number }>(
    'SELECT COUNT(*) AS total FROM schedules WHERE id = ?',
    [scheduleId],
  );
  await tx.run(DELETE_SCHEDULE_BY_ID_SQL, [scheduleId]);

  return counted[0]?.total ?? 0;
}

/**
 * Предел числа параметров одного запроса.
 *
 * Тот же предел, что у барьера (`sync/purge.ts`): пачка заметок на устройстве
 * легко больше лимита SQLite, и удаление не должно падать «а у больших
 * workspace'ов». Значение — не второе объявление политики, а тот же номинал,
 * продублированный здесь, потому что `storage` не импортирует `sync` (AD-50).
 */
const PARAM_CHUNK = 400;

/**
 * Удаляет расписания набора заметок (E7-S2, AC7; AD-32).
 *
 * Объём workspace выражен его заметками: у `schedules` нет `workspace_id`, и
 * второй колонки-дубля не появляется (AD-25). Ids собраны барьером **до**
 * удаления проекции, поэтому функция не зависит от порядка шагов.
 */
export async function deleteSchedulesByWorkspace(
  tx: SqlDriver,
  noteIds: readonly string[],
): Promise<number> {
  let removed = 0;

  for (let offset = 0; offset < noteIds.length; offset += PARAM_CHUNK) {
    const part = noteIds.slice(offset, offset + PARAM_CHUNK);
    const placeholders = part.map(() => '?').join(', ');

    const counted = await tx.getAll<{ total: number }>(
      `SELECT COUNT(*) AS total FROM schedules WHERE note_id IN (${placeholders})`,
      [...part],
    );

    await tx.run(`DELETE FROM schedules WHERE note_id IN (${placeholders})`, [...part]);
    removed += counted[0]?.total ?? 0;
  }

  return removed;
}

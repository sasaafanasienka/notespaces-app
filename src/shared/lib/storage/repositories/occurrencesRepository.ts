/**
 * Репозиторий occurrence: чтение диапазона и одной строки, запись подтверждения
 * сервера (E7-S1, AC5; E7-S2; AD-14, AD-38, AD-40, AD-49).
 *
 * Что здесь есть и чего нет:
 * - **два читателя и четыре писателя.** Строку `occurrences` пишут
 *   `OCCURRENCE_UPSERT` (E7-S2) и окно `GET /notes/{noteId}/occurrences` (E7-S6)
 *   одной и той же транзакционной функцией; удаляют её `TOMBSTONE` и барьер
 *   авторизации (AD-32). Оптимистичной записи нет: проекция — подтверждённое
 *   (AD-24), а команда `PATCH_OCCURRENCE` меняет строку только через следующий
 *   `OCCURRENCE_UPSERT`;
 * - **функции принимают `tx`, а не драйвер.** Страница pull и барьер применяются
 *   одной эксклюзивной транзакцией (AD-25), поэтому репозиторий не открывает
 *   свою: вложенных транзакций в очереди писателя нет.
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
import type { ProjectionWriteOutcome } from './notesRepository';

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
 * Строка ленты календаря: дата occurrence вместе с заголовком её заметки.
 *
 * Отдельная форма, а не `OccurrenceRecord`: календарю нужны не все девять колонок,
 * а день, заметка и её подпись. Заголовок приходит из `notes`, потому что в
 * `occurrences` его нет — сервер заголовка не знает (AD-47).
 */
export interface CalendarNoteEntry {
  /** Заметка, которой принадлежит дата. */
  readonly noteId: string;
  /** `YYYY-MM-DD` как есть: календарный день в таймзоне серии (AD-40). */
  readonly localDate: string;
  /** `NOTE`/`CHECKLIST` как пришло; неизвестное значение не подменяется (AD-38). */
  readonly noteType: string;
  /** `ACTIVE`/`SKIPPED` как пришло (AD-38). */
  readonly status: string;
  /** `notes.title` или `null`: заголовок — производная контентного слоя (AD-26). */
  readonly title: string | null;
}

/** Колонки ленты в том виде, в каком их отдаёт драйвер (snake_case). */
export interface CalendarNoteRow {
  readonly note_id: string;
  readonly local_date: string;
  readonly note_type: string;
  readonly status: string;
  readonly title: string | null;
}

/**
 * Даты всех доступных заметок за диапазон, с заголовком каждой заметки.
 *
 * Почему один запрос, а не диапазон по каждой заметке. Календарь показывает день,
 * а не заметку: `listOccurrencesInRange` требует `note_id`, и вызов на заметку дал
 * бы N проходов по индексу и N+1 чтений заголовков. Здесь диапазон читается одной
 * выборкой, а `JOIN notes` даёт подпись и жизненный цикл без второго запроса.
 *
 * Почему `ORDER BY local_date, note_id`. Первое — порядок ленты (день за днём),
 * второе — детерминированный порядок строк внутри дня: повторное чтение не
 * переставляет строки, а модель схлопывает пару «дата + заметка» по этому же
 * ключу. Заголовок в порядок не входит: он производный и может измениться, не
 * меняя ленту.
 *
 * Почему `NOT IN` тремя литералами. Это тот же набор, что у списка заметок и
 * корзины: `TOMBSTONED` (удалена), `PURGING` (вычищается) и `PURGED` (остался
 * идентификатор). Незнакомое значение жизненного цикла в условие не попадает и
 * доезжает до модели как есть — правило AD-38 фильтром не ослабляется.
 *
 * Индекс `idx_occurrences_note_date` начинается с `note_id`, поэтому диапазон по
 * `local_date` его не использует. Второй индекс не заводится: миграция 0007
 * объявляет существующий достаточным и для чтения календаря, а локальная
 * проекция устройства мала.
 */
const SELECT_CALENDAR_RANGE_SQL = `
SELECT
  o.note_id AS note_id,
  o.local_date AS local_date,
  o.note_type AS note_type,
  o.status AS status,
  n.title AS title
FROM occurrences o
JOIN notes n ON n.id = o.note_id
WHERE o.local_date BETWEEN ? AND ?
  AND n.lifecycle NOT IN ('TOMBSTONED', 'PURGING', 'PURGED')
ORDER BY o.local_date ASC, o.note_id ASC
`;

/** Строка ленты → запись среза (snake_case → camelCase), без разбора значений. */
export function toCalendarNoteEntry(row: CalendarNoteRow): CalendarNoteEntry {
  return {
    noteId: row.note_id,
    localDate: row.local_date,
    noteType: row.note_type,
    status: row.status,
    title: row.title,
  };
}

/**
 * Даты всех заметок за диапазон `from`…`to` включительно (CAP-2).
 *
 * Границы — строки `YYYY-MM-DD` как есть: функция их не разбирает, поэтому смена
 * таймзоны устройства не может сдвинуть ни одной даты (AD-40). `from > to` — не
 * ошибка, а пустой результат, как у `listOccurrencesInRange`.
 *
 * Сети здесь нет: лента читает локальную проекцию (AD-24). Заметки в терминальном
 * цикле не возвращаются — их даты в ленте были бы ссылками в никуда.
 */
export async function listCalendarRange(
  driver: SqlDriver,
  from: string,
  to: string,
): Promise<readonly CalendarNoteEntry[]> {
  const rows = await driver.getAll<CalendarNoteRow>(SELECT_CALENDAR_RANGE_SQL, [from, to]);

  return rows.map(toCalendarNoteEntry);
}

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

/** Текущая версия строки: guard применения `OCCURRENCE_UPSERT` (E7-S2, AC2). */
const SELECT_OCCURRENCE_VERSION_SQL = 'SELECT version FROM occurrences WHERE id = ?';

/**
 * Запись occurrence подтверждением сервера (E7-S2, AC2; AD-14, AD-20, AD-40).
 *
 * Guard по `version` — здесь, а не в SQL: `version` растёт на сервере при каждой
 * мутации агрегата (AD-49), и доставка с прежним или меньшим значением не имеет
 * права перетереть более новую. Идемпотентность повторной доставки страницы
 * держится на монотонности версии, а не на таблице `change_id` (E6-S4, AC5).
 *
 * `local_date` пишется дословно и не разбирается: это календарный день в
 * таймзоне серии (AD-40). `checklist_state` сериализуется как пришёл — карта
 * `ULID → boolean` не нормализуется, а её отсутствие остаётся `NULL`
 * (контракт разрешает поле только для `CHECKLIST` + `RECURRING`, AD-20).
 * Известность значений enum проверяет вызывающий: здесь строка сохраняется
 * дословно, потому что подменять неизвестное значение известным запрещено
 * (AD-38).
 */
const UPSERT_OCCURRENCE_SQL = `
INSERT INTO occurrences (
  id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version
)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  note_id = excluded.note_id,
  schedule_id = excluded.schedule_id,
  note_type = excluded.note_type,
  schedule_kind = excluded.schedule_kind,
  local_date = excluded.local_date,
  status = excluded.status,
  checklist_state = excluded.checklist_state,
  version = excluded.version
`;

const DELETE_OCCURRENCE_BY_ID_SQL = 'DELETE FROM occurrences WHERE id = ?';

/**
 * Удаление строк расписания.
 *
 * `schedule_id` — серверный идентификатор расписания, к которому относятся даты;
 * `note_id` у occurrence хранится отдельным полем ответа, но не участвует в
 * условии: пара `(note_id, schedule_id)` определяется самим `schedule_id`, а
 * второй критерий дал бы возможность оставить строку, если бы две колонки
 * разошлись. Осиротевшая строка без расписания — состояние, которого не бывает
 * (E7-S2, AC3), поэтому `TOMBSTONE` расписания чистит все его даты.
 */
const DELETE_OCCURRENCES_BY_SCHEDULE_SQL = 'DELETE FROM occurrences WHERE schedule_id = ?';

export async function upsertOccurrence(
  tx: SqlDriver,
  occurrence: Occurrence,
): Promise<ProjectionWriteOutcome> {
  const existing = await tx.getAll<{ version: number }>(SELECT_OCCURRENCE_VERSION_SQL, [
    occurrence.id,
  ]);
  const current = existing[0];

  if (current !== undefined && occurrence.version <= current.version) {
    return { written: false, existed: true };
  }

  await tx.run(UPSERT_OCCURRENCE_SQL, [
    occurrence.id,
    occurrence.noteId,
    occurrence.scheduleId,
    occurrence.noteType,
    occurrence.scheduleKind,
    occurrence.localDate,
    occurrence.status,
    occurrence.checklistState === undefined ? null : JSON.stringify(occurrence.checklistState),
    occurrence.version,
  ]);

  return { written: true, existed: current !== undefined };
}

/**
 * Удаляет одну occurrence по её серверному идентификатору (E7-S2, AC3).
 *
 * Возвращает число удалённых строк: `run` счётчика не отдаёт, а счётчики барьера
 * и повторного применения должны быть числами. Строка для незнакомой локально
 * occurrence не создаётся — удаление без upsert существование не подтверждает.
 */
export async function deleteOccurrence(
  tx: SqlDriver,
  occurrenceId: string,
): Promise<number> {
  const counted = await tx.getAll<{ total: number }>(
    'SELECT COUNT(*) AS total FROM occurrences WHERE id = ?',
    [occurrenceId],
  );
  await tx.run(DELETE_OCCURRENCE_BY_ID_SQL, [occurrenceId]);

  return counted[0]?.total ?? 0;
}

/** Удаляет все occurrence расписания (`TOMBSTONE` расписания, E7-S2, AC3). */
export async function deleteOccurrencesBySchedule(
  tx: SqlDriver,
  scheduleId: string,
): Promise<number> {
  const counted = await tx.getAll<{ total: number }>(
    'SELECT COUNT(*) AS total FROM occurrences WHERE schedule_id = ?',
    [scheduleId],
  );
  await tx.run(DELETE_OCCURRENCES_BY_SCHEDULE_SQL, [scheduleId]);

  return counted[0]?.total ?? 0;
}

/**
 * Предел числа параметров одного запроса.
 *
 * Тот же номинал, что у барьера (`sync/purge.ts`): пачка заметок на устройстве
 * легко больше лимита SQLite. `storage` не импортирует `sync` (AD-50), поэтому
 * константа повторена здесь, а не взята из чужого среза.
 */
const PARAM_CHUNK = 400;

/**
 * Удаляет occurrence набора заметок (E7-S2, AC7; AD-32).
 *
 * Объём workspace выражен его заметками: у `occurrences` нет `workspace_id`.
 * Ids собраны барьером **до** удаления проекции, поэтому порядок шагов AD-32 не
 * меняется.
 */
export async function deleteOccurrencesByWorkspace(
  tx: SqlDriver,
  noteIds: readonly string[],
): Promise<number> {
  let removed = 0;

  for (let offset = 0; offset < noteIds.length; offset += PARAM_CHUNK) {
    const part = noteIds.slice(offset, offset + PARAM_CHUNK);
    const placeholders = part.map(() => '?').join(', ');

    const counted = await tx.getAll<{ total: number }>(
      `SELECT COUNT(*) AS total FROM occurrences WHERE note_id IN (${placeholders})`,
      [...part],
    );

    await tx.run(`DELETE FROM occurrences WHERE note_id IN (${placeholders})`, [...part]);
    removed += counted[0]?.total ?? 0;
  }

  return removed;
}

/**
 * Вид расписания заметки из подтверждённого ответа сервера (E9-S3, AC3, AC4;
 * AD-14, AD-20, AD-38, AD-49).
 *
 * Зачем этот модуль. `checked` имеет ровно один авторитет, и выбирает его не экран:
 * для `CHECKLIST` + `RECURRING` авторитетен overlay дня, иначе — документ (AD-20,
 * AD-49). Значит экрану заметки нужен вид расписания, и брать его обязательно из
 * **подтверждённых** данных: `Note.schedule` лежит в `raw_json` строки проекции,
 * которую сессия читает при открытии, — второго запроса и второго читателя таблицы
 * `schedules` не появляется.
 *
 * Чего здесь нет и почему:
 * - **решения об авторитете.** Функция отвечает значением контракта, а не режимом:
 *   «повторяющееся → overlay» — правило `resolveChecklistAuthority`
 *   (`entities/occurrence`), и второй его экземпляр здесь не появляется;
 * - **догадки на неизвестном.** Непонятный ответ (сломанный `raw_json`, `schedule`
 *   не объект, `recurrence` несуразной формы) — `'UNKNOWN'`, а не «наверное, без
 *   расписания»: подстановка `document` записала бы `checked` в документ заметки,
 *   для которой контракт его игнорирует (AD-38).
 *
 * Три значения вместо двух: `null` — расписания нет (или заметки ещё нет в
 * проекции: черновик), `'ONE_TIME'` и `'RECURRING'` — вид подтверждённого
 * расписания, `'UNKNOWN'` — ответа не поняли. Для авторитета `null` и `'ONE_TIME'`
 * равны («with no schedule or one-time schedule, checked is authoritative»), но
 * склеивать их здесь значило бы выдумывать данные.
 */

/** Вид подтверждённого расписания; `null` — расписания нет. */
export type NoteChecklistScheduleKind = 'ONE_TIME' | 'RECURRING' | null;

/**
 * Что удалось прочитать: вид расписания, отсутствие расписания или непонятный
 * ответ.
 */
export type NoteChecklistScheduleRead = NoteChecklistScheduleKind | 'UNKNOWN';

/** Непонятный ответ: режим авторитета не выводится, экран read-only (AD-38). */
export const CHECKLIST_SCHEDULE_KIND_UNKNOWN = 'UNKNOWN';

/** Является ли значение обычным объектом (не массив, не `null`). */
function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Вид расписания из `raw_json` заметки (AC3, AC4).
 *
 * `rawJson` — `null`/`undefined` у черновика: строки проекции ещё нет, серверной
 * заметки не существует, расписания у неё быть не может. Для `CHECKLIST`-заметки из
 * проекта поле `schedule` присутствует в ответе (`Note.schedule?: Schedule | null`),
 * поэтому «нет ключа» и «`null`» одинаково означают «расписания нет».
 */
export function readChecklistScheduleKind(
  rawJson: string | null | undefined,
): NoteChecklistScheduleRead {
  if (rawJson === null || rawJson === undefined) {
    return null;
  }

  let payload: unknown;

  try {
    payload = JSON.parse(rawJson);
  } catch {
    return CHECKLIST_SCHEDULE_KIND_UNKNOWN;
  }

  if (!isPlainObject(payload)) {
    return CHECKLIST_SCHEDULE_KIND_UNKNOWN;
  }

  const schedule = payload['schedule'];

  if (schedule === undefined || schedule === null) {
    return null;
  }

  if (!isPlainObject(schedule)) {
    return CHECKLIST_SCHEDULE_KIND_UNKNOWN;
  }

  const recurrence = schedule['recurrence'];

  // Контракт различает случаи именно `null`: пустое правило — одноразовое
  // расписание, непустой объект — повторяющееся (AD-14: значение не пересчитывается).
  if (recurrence === null) {
    return 'ONE_TIME';
  }

  return isPlainObject(recurrence) ? 'RECURRING' : CHECKLIST_SCHEDULE_KIND_UNKNOWN;
}

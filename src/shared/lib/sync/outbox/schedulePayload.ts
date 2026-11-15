/**
 * Чтение сохранённой команды расписания (E7-S3; AD-29, AD-38, AD-39).
 *
 * Зачем отдельный разбор. `payload_json` — единственный носитель намерения, и
 * двум потребителям нужны его поля: резолюции конфликта (`conflicts.ts`) —
 * прежнее намерение, чтобы поставить новую команду против `currentVersion`, и
 * экрану (`readScheduleIntent`) — значение, которое пользователь выбрал. Оба
 * читают **сохранённую строку**, а не пересобирают команду: правки payload не
 * существует, поэтому и разбор один.
 *
 * Чего здесь нет:
 * - **нормализации.** Возвращаются ровно те значения, что лежат в строке:
 *   `startDate` остаётся строкой, `recurrence` — как записано (AD-14, AD-40);
 * - **доверия к форме.** Строку могла испортить чужая миграция или прямой SQL;
 *   отсутствующее обязательное поле — типизированный `OUTBOX_INVALID_COMMAND`
 *   (AD-38), а не «примерно та команда». Сообщение называет поле, но не значение
 *   (AD-39): payload не попадает в лог.
 */

import { OUTBOX_ERROR_CODES, OutboxError } from './types';
import type { PutScheduleValue } from './types';

/** Разобранный `PUT_SCHEDULE` в объёме, который нужен потребителям. */
export interface ParsedPutScheduleCommand {
  readonly kind: 'put';
  readonly noteId: string;
  readonly noteBaseVersion: number;
  readonly baseSchedule: PutScheduleValue | null;
  readonly schedule: PutScheduleValue;
}

/** Разобранный `DELETE_SCHEDULE`: контракт объявляет только заметку и версию. */
export interface ParsedDeleteScheduleCommand {
  readonly kind: 'delete';
  readonly noteId: string;
  readonly noteBaseVersion: number;
}

/** Разобранная команда расписания. */
export type ParsedScheduleCommand =
  | ParsedPutScheduleCommand
  | ParsedDeleteScheduleCommand;

/** Отказ разбора: имя поля без значения (AD-39). */
function invalid(field: string): never {
  throw new OutboxError(
    OUTBOX_ERROR_CODES.invalidCommand,
    `Stored schedule command has no valid ${field}`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Непустая строка: идентификатор без проверки формы — форма проверена при записи. */
function readString(record: Record<string, unknown>, field: string): string {
  const value = record[field];

  if (typeof value !== 'string' || value === '') {
    invalid(field);
  }

  return value;
}

/** Целое ≥ 1: версии в контракте начинаются с единицы. */
function readVersion(record: Record<string, unknown>, field: string): number {
  const value = record[field];

  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    invalid(field);
  }

  return value;
}

/**
 * Значение расписания из payload: обязательные поля проверяются по имени.
 *
 * Неизвестные поля не переписываются и не отбрасываются: возвращается объект
 * строки. Второй формы расписания в клиенте нет (AR6). Обязательные `id`,
 * `startDate` и `timezone` обязаны присутствовать: резолюция, собранная из
 * `{}`, отправила бы на сервер команду без расписания — то есть не ту, которую
 * пользователь делал (AD-38).
 */
function readScheduleValue(field: string, value: unknown): PutScheduleValue {
  if (!isRecord(value)) {
    invalid(field);
  }

  readString(value, 'id');
  readString(value, 'startDate');
  readString(value, 'timezone');

  return value as unknown as PutScheduleValue;
}

/**
 * Разбирает `PUT_SCHEDULE`/`DELETE_SCHEDULE` из `payload_json`.
 *
 * `null` — строка не является командой расписания вовсе (другой `type`):
 * вызывающий сам решает, отказ это или «не наше». Испорченная команда
 * расписания — типизированный отказ, а не `null`: иначе она выглядела бы как
 * отсутствие намерения.
 */
export function parseScheduleCommand(payloadJson: string): ParsedScheduleCommand | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    invalid('payload');
  }

  if (!isRecord(parsed)) {
    invalid('payload');
  }

  if (parsed['type'] === 'DELETE_SCHEDULE') {
    return {
      kind: 'delete',
      noteId: readString(parsed, 'noteId'),
      noteBaseVersion: readVersion(parsed, 'noteBaseVersion'),
    };
  }

  if (parsed['type'] !== 'PUT_SCHEDULE') {
    return null;
  }

  const baseSchedule = parsed['baseSchedule'];
  const schedule = parsed['schedule'];

  return {
    kind: 'put',
    noteId: readString(parsed, 'noteId'),
    noteBaseVersion: readVersion(parsed, 'noteBaseVersion'),
    baseSchedule: baseSchedule === null ? null : readScheduleValue('baseSchedule', baseSchedule),
    schedule: readScheduleValue('schedule', schedule),
  };
}

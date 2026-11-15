/**
 * Команды расписания заметки: намерение байтами (E7-S3; AD-14, AD-21, AD-24,
 * AD-29, AD-31, AD-38, AD-46, AD-49).
 *
 * Что здесь есть. Три операции, которых экрану достаточно: `putSchedule` ставит
 * `PUT_SCHEDULE` с `noteBaseVersion` и `baseSchedule` **из проекции**,
 * `deleteSchedule` ставит `DELETE_SCHEDULE` (или снимает неотправленное
 * создание), `readScheduleIntent` отдаёт последнее намерение о расписании, чтобы
 * экран показывал его отдельно от подтверждённого (AD-24).
 *
 * Чего здесь нет и почему:
 * - **своего SQL и своих транзакций.** Постановка и замена идут через
 *   `coalesceCommand`/`cancelUnsentScheduleIntent`, переходы — через `outbox`:
 *   «единственные `UPDATE outbox`» остаются правдой, а замена неотправленного
 *   намерения — одной транзакцией (AD-25, AD-29);
 * - **второго пути записи.** Прямых `PUT`/`DELETE /notes/{id}/schedule` из
 *   экрана нет: намерение идёт только через outbox (R8, AD-29);
 * - **записи в проекцию.** `schedules`/`occurrences` пишутся только
 *   подтверждением сервера (pull, окно GET); `APPLIED` меняет лишь
 *   `outbox.state` (AD-24);
 * - **расчёта дат.** Ни одной даты повторения и ни одного серверного
 *   идентификатора occurrence: форма `Recurrence` только проверяется, семантика
 *   серии — серверная (AD-14, AD-40);
 * - **логирования контента.** Ошибки называют поле, но не значения: ни payload,
 *   ни `recurrence`, ни `timezone` в сообщения не попадают (AD-39).
 */

import type { Recurrence, Schedule, ScheduleValue } from '../../api';
import { ULID_PATTERN } from '../core/ulid';
import { readScheduleByNote, type SqlDriver } from '../storage';
import {
  cancelUnsentScheduleIntent,
  coalesceCommand,
  type CoalesceResult,
  listByEntity,
  OUTBOX_ERROR_CODES,
  OUTBOX_STATE,
  OutboxError,
  type OutboxCommand,
  type OutboxCommandIdSource,
  type OutboxState,
  type PutScheduleEnqueueInput,
  type ScheduleCommandType,
} from './outbox';
import { parseScheduleCommand } from './outbox/schedulePayload';

/** Коды типизированных отказов движка расписания (AD-38). */
export const SCHEDULE_ERROR_CODES = {
  /**
   * Заметки нет в проекции (черновик `CREATE_NOTE` ещё не подтверждён) либо она
   * не `READY`. `noteBaseVersion` взять неоткуда, а расписание удалённой заметки
   * не редактируется (AD-46).
   */
  noteNotReady: 'SCHEDULE_NOTE_NOT_READY',
  /** Значение расписания вне формы контракта: команда не ставится. */
  invalidValue: 'SCHEDULE_INVALID_VALUE',
} as const;

/** Код типизированного отказа движка расписания. */
export type ScheduleErrorCode =
  (typeof SCHEDULE_ERROR_CODES)[keyof typeof SCHEDULE_ERROR_CODES];

/**
 * Типизированный отказ движка расписания.
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан различать «заметка
 * ещё не готова» и «значение не по форме», не разбирая сообщение (AD-38).
 * Сообщение называет поле или состояние, но никогда значения (AD-39).
 */
export class ScheduleError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: ScheduleErrorCode;

  constructor(code: ScheduleErrorCode, message: string) {
    super(message);
    this.name = 'ScheduleError';
    this.code = code;
  }
}

/**
 * Вход `putSchedule`: заметка и полное значение расписания.
 *
 * Отдельный код `SCHEDULE_ACCESS_REVOKED` намеренно не вводится: fence отвергает
 * постановку существующим `OUTBOX_ERROR_CODES.accessRevoked` (AC7), и второй
 * литерал того же `Problem.code` был бы вторым источником правды (AD-38).
 */
export interface PutScheduleInput {
  /** Заметка, которой назначается расписание. */
  readonly noteId: string;
  /**
   * `PutScheduleValue` контракта.
   *
   * При создании `id` — новый ULID, при замене — идентификатор подтверждённого
   * расписания (контракт: «must equal current immutable schedule ID»). Дата
   * остаётся строкой `YYYY-MM-DD` (AD-40), `recurrence` — серверная семантика,
   * которую клиент не нормализует.
   */
  readonly schedule: ScheduleValue;
}

/** Вход `deleteSchedule`: только заметка — id расписания контракт не объявляет. */
export interface DeleteScheduleInput {
  readonly noteId: string;
}

/** Источник `commandId` для детерминированных тестов (AD-29). */
export type ScheduleCommandOptions = OutboxCommandIdSource;

/** Строка проекции, нужная движку: версия и состояние жизненного цикла. */
interface NoteRow {
  readonly version: number;
  readonly lifecycle: string;
}

/**
 * Календарный день `YYYY-MM-DD` (AD-40).
 *
 * Проверяется форма строки, а не календарь: клиент не имеет права разбирать дату
 * в `Date` (AD-14), поэтому «31 февраля» отвергнет сервер, а не локальный расчёт.
 * ULID-шаблон живёт в `core/ulid` — он один на клиент.
 */
export const SCHEDULE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Допустимые частоты и дни недели — ровно enum контракта.
 *
 * Экспортируются, потому что форма расписания на экране (E7-S5) обязана проверять те
 * же значения: второй список в `entities/schedule` разошёлся бы с контрактом молча.
 */
export const RECURRENCE_FREQUENCIES: readonly string[] = ['DAILY', 'WEEKLY', 'MONTHLY'];
export const RECURRENCE_WEEKDAYS: readonly string[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/**
 * Числа контракта в одном месте (1.1.0): `timezone` — 1…64 символа, `interval` —
 * 1…365, `Recurrence.end.count` — 1…10000.
 *
 * Экспорт, а не копия: экран проверяет ту же форму, и второй литерал запрещён
 * (Приложение A `epics.md`). Значения не меняются — это те же числа, что были
 * приватными константами ниже.
 */
export const SCHEDULE_VALUE_LIMITS = {
  timezoneMinLength: 1,
  timezoneMaxLength: 64,
  intervalMin: 1,
  intervalMax: 365,
  countMin: 1,
  countMax: 10_000,
} as const;

const FREQUENCIES: readonly string[] = RECURRENCE_FREQUENCIES;
const WEEKDAYS: readonly string[] = RECURRENCE_WEEKDAYS;

/** Минимальная и максимальная длина `timezone` (контракт: 1…64). */
const TIMEZONE_MIN_LENGTH = SCHEDULE_VALUE_LIMITS.timezoneMinLength;
const TIMEZONE_MAX_LENGTH = SCHEDULE_VALUE_LIMITS.timezoneMaxLength;

/** Границы `Recurrence.interval` и `Recurrence.end.count` (контракт). */
const INTERVAL_MIN = SCHEDULE_VALUE_LIMITS.intervalMin;
const INTERVAL_MAX = SCHEDULE_VALUE_LIMITS.intervalMax;
const COUNT_MIN = SCHEDULE_VALUE_LIMITS.countMin;
const COUNT_MAX = SCHEDULE_VALUE_LIMITS.countMax;

/** Отказ «значение вне формы»: имя поля, без значения (AD-39). */
function invalid(field: string): never {
  throw new ScheduleError(
    SCHEDULE_ERROR_CODES.invalidValue,
    `Schedule value has no valid ${field}`,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Целое в диапазоне; иначе — отказ с именем поля. */
function assertIntegerInRange(value: unknown, field: string, min: number, max: number): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    invalid(field);
  }
}

/**
 * Проверяет форму `Recurrence` и ничего не вычисляет (AD-14).
 *
 * Правила — из контракта, без нормализации: `WEEKLY` требует непустой `weekdays`,
 * `DAILY`/`MONTHLY` его запрещают, дни уникальны и входят в enum, `end` — ровно
 * один из `untilDate` | `count` | `null`. Порядок `weekdays` сохраняется: клиент
 * не переставляет и не дополняет его.
 */
function assertRecurrence(recurrence: Recurrence): void {
  const value = recurrence as unknown as Record<string, unknown>;
  const frequency = value['frequency'];

  if (typeof frequency !== 'string' || !FREQUENCIES.includes(frequency)) {
    invalid('recurrence.frequency');
  }

  assertIntegerInRange(value['interval'], 'recurrence.interval', INTERVAL_MIN, INTERVAL_MAX);

  const weekdays = value['weekdays'];

  if (weekdays !== undefined) {
    if (!Array.isArray(weekdays) || weekdays.length === 0) {
      invalid('recurrence.weekdays');
    }

    const seen = new Set<string>();

    for (const day of weekdays) {
      if (typeof day !== 'string' || !WEEKDAYS.includes(day) || seen.has(day)) {
        invalid('recurrence.weekdays');
      }

      seen.add(day);
    }
  }

  if (frequency === 'WEEKLY') {
    if (weekdays === undefined) {
      invalid('recurrence.weekdays');
    }
  } else if (weekdays !== undefined) {
    // Контракт запрещает `weekdays` для `DAILY`/`MONTHLY` (allOf if/then/else).
    invalid('recurrence.weekdays');
  }

  const end = value['end'];

  if (end === undefined || end === null) {
    return;
  }

  if (!isRecord(end)) {
    invalid('recurrence.end');
  }

  const hasUntilDate = 'untilDate' in end;
  const hasCount = 'count' in end;

  if (hasUntilDate === hasCount) {
    // `oneOf`: ровно один ключ; `{}`, `{untilDate, count}` и лишние поля — вне формы.
    invalid('recurrence.end');
  }

  if (hasUntilDate) {
    const untilDate = end['untilDate'];

    if (typeof untilDate !== 'string' || !SCHEDULE_DATE_PATTERN.test(untilDate)) {
      invalid('recurrence.end.untilDate');
    }

    return;
  }

  assertIntegerInRange(end['count'], 'recurrence.end.count', COUNT_MIN, COUNT_MAX);
}

/**
 * Проверяет `PutScheduleValue` по форме контракта (AC1, AD-14, AD-38).
 *
 * `id` — ULID, `startDate` — строка `YYYY-MM-DD`, `timezone` — 1…64 символа,
 * `recurrence` — `null`, отсутствует или валидная форма. Поля не нормализуются:
 * проверка ничего не переписывает.
 */
export function assertScheduleValue(schedule: ScheduleValue): void {
  const value = schedule as unknown as Record<string, unknown>;
  const id = value['id'];

  if (typeof id !== 'string' || !ULID_PATTERN.test(id)) {
    invalid('id');
  }

  const startDate = value['startDate'];

  if (typeof startDate !== 'string' || !SCHEDULE_DATE_PATTERN.test(startDate)) {
    invalid('startDate');
  }

  const timezone = value['timezone'];

  if (
    typeof timezone !== 'string' ||
    timezone.length < TIMEZONE_MIN_LENGTH ||
    timezone.length > TIMEZONE_MAX_LENGTH
  ) {
    invalid('timezone');
  }

  const recurrence = value['recurrence'];

  if (recurrence !== undefined && recurrence !== null && !isRecord(recurrence)) {
    invalid('recurrence');
  }

  if (recurrence !== undefined && recurrence !== null) {
    assertRecurrence(recurrence as Recurrence);
  }
}

/**
 * Значение расписания для payload: ровно объявленные поля.
 *
 * `recurrence` при отсутствии не передаётся (не `undefined`): канонический JSON
 * отвергает `undefined`, а «ключа нет» и «`null`» — разные значения контракта.
 * Присутствующие значения не меняются.
 */
function toScheduleValue(schedule: ScheduleValue): ScheduleValue {
  const base = {
    id: schedule.id,
    startDate: schedule.startDate,
    timezone: schedule.timezone,
  };

  return schedule.recurrence === undefined
    ? base
    : { ...base, recurrence: schedule.recurrence };
}

/** Подтверждённое расписание → `PutScheduleValue` (без `noteId` и `generation`). */
function confirmedScheduleValue(schedule: Schedule): ScheduleValue {
  return {
    id: schedule.id,
    startDate: schedule.startDate,
    timezone: schedule.timezone,
    recurrence: schedule.recurrence,
  };
}

/** Строка проекции или `undefined`: отсутствие — не ошибка чтения, а состояние. */
async function readNoteRow(driver: SqlDriver, noteId: string): Promise<NoteRow | undefined> {
  const rows = await driver.getAll<NoteRow>(
    'SELECT version, lifecycle FROM notes WHERE id = ?',
    [noteId],
  );

  return rows[0];
}

/**
 * Требует `READY`-заметку в проекции (AC1, AC7; AD-46).
 *
 * Черновик (`CREATE_NOTE` ещё не подтверждён) строки не имеет — `noteBaseVersion`
 * взять неоткуда, поэтому команда не ставится вовсе. `TOMBSTONED`/`PURGING` —
 * расписание удалённой заметки не редактируется.
 */
async function requireReadyNote(driver: SqlDriver, noteId: string): Promise<NoteRow> {
  const row = await readNoteRow(driver, noteId);

  if (row === undefined) {
    throw new ScheduleError(
      SCHEDULE_ERROR_CODES.noteNotReady,
      'note is not in the projection yet',
    );
  }

  if (row.lifecycle !== 'READY') {
    throw new ScheduleError(
      SCHEDULE_ERROR_CODES.noteNotReady,
      `note is not READY: ${row.lifecycle}`,
    );
  }

  return row;
}

/**
 * Ставит расписание заметки: `PUT_SCHEDULE` с версией и базой из проекции (AC1).
 *
 * `noteBaseVersion` снимается с проекции **на момент постановки**, а
 * `baseSchedule` — это подтверждённое расписание (или `null`). Ни одно поле не
 * нормализуется: значение уходит ровно тем, что проверила форма. Замена
 * неотправленного намерения и запрет замены при истории — в `coalesceCommand`
 * (AD-29).
 *
 * Отказы: `SCHEDULE_NOTE_NOT_READY` (нет строки/не `READY`),
 * `SCHEDULE_INVALID_VALUE` (форма), `ACCESS_REVOKED` (fence, существующий код).
 */
export async function putSchedule(
  driver: SqlDriver,
  input: PutScheduleInput,
  options: ScheduleCommandOptions = {},
): Promise<CoalesceResult> {
  // Состояние заметки проверяется до формы значения: «заметки нет / она удалена»
  // — более сильный отказ, чем «значение не по форме», и он не зависит от того,
  // что успел собрать экран.
  const note = await requireReadyNote(driver, input.noteId);
  assertScheduleValue(input.schedule);

  const confirmed = await confirmSchedule(driver, input.noteId);

  if (confirmed !== null && confirmed.id !== input.schedule.id) {
    // Контракт: при замене `id` равен существующему неизменяемому id. Иной id —
    // не «поправим», а отказ: сервер ответил бы конфликтом на нашу же ошибку.
    throw new ScheduleError(
      SCHEDULE_ERROR_CODES.invalidValue,
      'schedule id does not match the confirmed schedule',
    );
  }

  const commandInput: PutScheduleEnqueueInput = {
    type: 'PUT_SCHEDULE',
    noteId: input.noteId,
    noteBaseVersion: note.version,
    baseSchedule: confirmed === null ? null : confirmedScheduleValue(confirmed),
    schedule: toScheduleValue(input.schedule),
  };

  return coalesceCommand(driver, commandInput, options);
}

/** Подтверждённое расписание заметки; только чтение проекции (AD-24). */
function confirmSchedule(driver: SqlDriver, noteId: string): Promise<Schedule | null> {
  return readScheduleByNote(driver, noteId);
}

/**
 * Убирает расписание заметки: `DELETE_SCHEDULE` без поля «id расписания» (AC2).
 *
 * Три состояния, и все три — штатные:
 * 1. подтверждённое расписание есть → ставится (или заменяет неотправленное
 *    создание) `DELETE_SCHEDULE` с текущей `noteBaseVersion`;
 * 2. удаление уже поставлено/отправлено (`PENDING`/`IN_FLIGHT`/`APPLIED`/
 *    `PARKED`) → вторая строка не создаётся, возвращается существующая;
 * 3. подтверждённого расписания нет → команда не ставится вовсе: если было
 *    неотправленное создание, оно снимается (`cancelUnsentScheduleIntent`),
 *    иначе удалять нечего; экран получает «расписания нет».
 */
export async function deleteSchedule(
  driver: SqlDriver,
  input: DeleteScheduleInput,
  options: ScheduleCommandOptions = {},
): Promise<OutboxCommand | null> {
  const note = await requireReadyNote(driver, input.noteId);

  const existing = await findScheduleCommand(driver, input.noteId, 'DELETE_SCHEDULE', [
    OUTBOX_STATE.pending,
    OUTBOX_STATE.inFlight,
    OUTBOX_STATE.applied,
    OUTBOX_STATE.parked,
  ]);

  if (existing !== null) {
    return existing;
  }

  const confirmed = await confirmSchedule(driver, input.noteId);

  if (confirmed === null) {
    // Удалять на сервере нечего; неотправленное создание снимается, чтобы после
    // посадки не появилось расписание, которое пользователь уже убрал (AC4).
    await cancelUnsentScheduleIntent(driver, input.noteId);

    return null;
  }

  const result = await coalesceCommand(
    driver,
    {
      type: 'DELETE_SCHEDULE',
      noteId: input.noteId,
      noteBaseVersion: note.version,
    },
    options,
  );

  return result.command;
}

/**
 * Последняя команда расписания заметки, которую видит экран (AC1, AC6; AD-24).
 *
 * `APPLIED` включён: проекция обновится только следующим pull, и до этого
 * момента «подтверждённое» ещё старое — экран (E7-S5) сам сравнивает намерение с
 * подтверждённым значением. `RESOLVED` исключён: его заменила новая строка, и
 * показывать закрытый конфликт как текущее намерение было бы ложью.
 *
 * `schedule` — значение, которое пользователь выбрал (`null` у удаления); оно
 * разбирается из сохранённых байтов, а не пересобирается.
 */
export interface ScheduleIntent {
  readonly commandId: string;
  readonly type: ScheduleCommandType;
  readonly state: OutboxState;
  readonly schedule: ScheduleValue | null;
}

/** Читает последнее намерение о расписании или `null`, если его нет. */
export async function readScheduleIntent(
  driver: SqlDriver,
  noteId: string,
): Promise<ScheduleIntent | null> {
  const commands = await listByEntity(driver, noteId);

  for (let index = commands.length - 1; index >= 0; index -= 1) {
    const command = commands[index];

    if (command === undefined) {
      continue;
    }

    if (command.type !== 'PUT_SCHEDULE' && command.type !== 'DELETE_SCHEDULE') {
      continue;
    }

    if (command.state === OUTBOX_STATE.resolved) {
      continue;
    }

    if (command.type === 'DELETE_SCHEDULE') {
      return {
        commandId: command.commandId,
        type: command.type,
        state: command.state,
        schedule: null,
      };
    }

    const parsed = parseScheduleCommand(command.payloadJson);

    if (parsed === null || parsed.kind !== 'put') {
      // Недостижимо: `type` уже проверен. Строка, где тип и payload разошлись,
      // отвергается `assertDerivedColumns` ещё при чтении.
      throw new OutboxError(
        OUTBOX_ERROR_CODES.entityMismatch,
        'Stored schedule command does not match its payload',
      );
    }

    return {
      commandId: command.commandId,
      type: command.type,
      state: command.state,
      schedule: parsed.schedule,
    };
  }

  return null;
}

/** Первая строка нужного типа в одном из состояний: «вторая такая не нужна». */
async function findScheduleCommand(
  driver: SqlDriver,
  noteId: string,
  type: ScheduleCommandType,
  states: readonly OutboxState[],
): Promise<OutboxCommand | null> {
  const commands = await listByEntity(driver, noteId);

  for (const command of commands) {
    if (command.type !== type) continue;
    if (!states.includes(command.state)) continue;

    return command;
  }

  return null;
}

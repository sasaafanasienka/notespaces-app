/**
 * Типы и коды среза `outbox` (E6-S2, AD-24, AD-29, AD-31, AD-38).
 *
 * Здесь нет ни SQL, ни транзакций: только словарь очереди. Команда — это
 * **сохранённая строка**, а не объект в памяти, поэтому основная структура
 * (`OutboxCommand`) повторяет колонки миграции v4 один в один, а не «удобную»
 * форму. `payloadJson` в ней — те самые байты, которые уйдут на сервер; `type` и
 * `entityId` — производные индексы, и их совпадение с payload проверяется при
 * каждой записи и при каждом чтении (`repository.assertDerivedColumns`).
 *
 * Почему тип команды — узкое объединение, а не весь `SyncCommand` контракта.
 * С E7-S4 сборка ставит все шесть команд контракта 1.1.0: три команды жизненного
 * цикла заметки, две команды расписания и `PATCH_OCCURRENCE`. Объединение
 * остаётся явным списком, потому что «поддержано» — это решение сборки (есть
 * потребитель и ветка), а не побочный эффект типа контракта: тип вне этого списка
 * отвергается типизированно как `Unsupported` (AD-38), а не «принимается на
 * будущее». Принять и не отправить — это потерянное намерение, которое выглядит
 * сохранённым.
 *
 * Ветка блокировки объявлена здесь же (AD-21, AD-49): `COMMAND_BRANCHES` — одна
 * таблица «тип → ветка», по которой считаются коалесценция, «одна команда на
 * ветку за батч», каскад `REJECTED` и парковка `CONFLICT`. Отдельной колонки под
 * ветку нет: она выводится из типа, а не из совпадения `entity_id`.
 *
 * Пространства идентификаторов не смешиваются (AD-29, Conventions):
 * `commandId` — ULID команды, `entityId` — идентификатор сущности (заметки),
 * идентификатор элемента checklist — третье пространство. Одинаковое имя поля в
 * двух пространствах сделало бы `commandId` украшением, а не доказательством.
 */

import type { components } from '../../../api/contract';

/** Полный `SyncCommand` контракта 1.1.0: единственное содержимое `payload_json`. */
export type OutboxSyncCommand = components['schemas']['SyncCommand'];

/** `CREATE_NOTE` из контракта: `workspaceId` плюс полный `CreateNoteRequest`. */
export type CreateNoteCommand = components['schemas']['CreateNoteCommand'];

/** `DELETE_NOTE` из контракта: `noteId` и `baseVersion`. */
export type DeleteNoteCommand = components['schemas']['DeleteNoteCommand'];

/** `RESTORE_NOTE` из контракта: `noteId` и `baseVersion`. */
export type RestoreNoteCommand = components['schemas']['RestoreNoteCommand'];

/**
 * `PUT_SCHEDULE` из контракта (E7-S3): заметка, `noteBaseVersion`, подтверждённое
 * `baseSchedule` и новое `schedule`.
 *
 * Отдельной версии расписания нет (AD-21): базовая версия — это `Note.version`,
 * поэтому команда адресуется заметкой и блокируется её веткой.
 */
export type PutScheduleCommand = components['schemas']['PutScheduleCommand'];

/** `DELETE_SCHEDULE` из контракта (E7-S3): `noteId` и `noteBaseVersion`. */
export type DeleteScheduleCommand = components['schemas']['DeleteScheduleCommand'];

/**
 * `PATCH_OCCURRENCE` из контракта (E7-S4, AC1; AD-49): occurrence, его
 * `baseVersion`, увиденные `base` и новые `changes`.
 *
 * Отдельный агрегат: команда адресуется occurrence, а не заметкой, поэтому её
 * `baseVersion` — `Occurrence.version`, и паркуется она своей веткой. Поля
 * заметки в ней нет вовсе (`additionalProperties: false` контракта): заметка
 * нужна только для fence и берётся из проекции.
 */
export type PatchOccurrenceCommand = components['schemas']['PatchOccurrenceCommand'];

/**
 * Поля occurrence, которые можно менять командой (`OccurrenceMutableFields`).
 *
 * `status` и `checklistState` — и только они (`minProperties: 1`). Тип
 * контрактный: второй формы изменяемых полей в клиенте не появляется (AR6).
 */
export type OccurrenceMutableFields =
  components['schemas']['OccurrenceMutableFields'];

/**
 * Значение расписания в командах (`PutScheduleValue`): `id`, `startDate`,
 * `timezone`, `recurrence`.
 *
 * Ровно схема контракта: второй формы расписания в клиенте не появляется, а
 * `startDate` остаётся строкой `YYYY-MM-DD` (AD-14, AD-40).
 */
export type PutScheduleValue = components['schemas']['PutScheduleValue'];

/**
 * Состояния команды в очереди (AC7, AD-31).
 *
 * `CONFLICT` здесь отсутствует намеренно: это статус результата сервера, а не
 * durable-состояние команды — конфликт делает команду `PARKED` и живёт в
 * `conflict_json`. Отдельного значения `CONFLICT` в колонке `state` нет, иначе
 * один и тот же факт хранился бы дважды и мог бы разойтись.
 */
export const OUTBOX_STATE = {
  /** Ждёт отправки. */
  pending: 'PENDING',
  /** Отправлена, ответа ещё нет. */
  inFlight: 'IN_FLIGHT',
  /** Сервер применил команду. */
  applied: 'APPLIED',
  /** Сервер ответил `CONFLICT`; последующие команды сущности не отправляются. */
  parked: 'PARKED',
  /** Конфликт разрешён новой командой (S6). */
  resolved: 'RESOLVED',
  /** Сервер отказал терминально; контент не откатывается. */
  rejected: 'REJECTED',
  /**
   * Локальное терминальное состояние данных 1.1.0 (E11-S7, AD-59): старая
   * note-scoped команда сохранена durable, но не отправляется как v1/v2-запись
   * и не считается историей сервера.
   */
  legacyUnsent: 'LEGACY_UNSENT',
} as const;

/** Состояние команды в очереди. */
export type OutboxState = (typeof OUTBOX_STATE)[keyof typeof OUTBOX_STATE];

/** Все состояния в порядке жизненного цикла — для проверок и тестов. */
export const OUTBOX_STATES: readonly OutboxState[] = [
  OUTBOX_STATE.pending,
  OUTBOX_STATE.inFlight,
  OUTBOX_STATE.applied,
  OUTBOX_STATE.parked,
  OUTBOX_STATE.resolved,
  OUTBOX_STATE.rejected,
  OUTBOX_STATE.legacyUnsent,
];

/**
 * Терминальные состояния: команда больше не выбирается и не меняется (AC7).
 *
 * `RESOLVED` терминален, потому что резолюция конфликта — **новая** команда
 * против `currentVersion` (AD-31), а не повторное использование старой.
 */
export const TERMINAL_OUTBOX_STATES: readonly OutboxState[] = [
  OUTBOX_STATE.applied,
  OUTBOX_STATE.resolved,
  OUTBOX_STATE.rejected,
  OUTBOX_STATE.legacyUnsent,
];

/**
 * Типы команд, которые эта сборка умеет ставить в очередь (AD-29).
 *
 * E6 ставил три команды заметки; E7-S3 добавил две команды расписания; E7-S4 —
 * `PATCH_OCCURRENCE`. Потребитель появился у каждой: экран расписания (E7-S5) и
 * экран occurrence (E7-S7), а принять команду без потребителя — это потерянное
 * намерение, которое выглядит сохранённым.
 */
export const SUPPORTED_OUTBOX_TYPES = [
  'CREATE_NOTE',
  'DELETE_NOTE',
  'RESTORE_NOTE',
  'PUT_SCHEDULE',
  'DELETE_SCHEDULE',
  'PATCH_OCCURRENCE',
] as const;

/** Тип сохранённой команды. */
export type SupportedOutboxType = (typeof SUPPORTED_OUTBOX_TYPES)[number];

/**
 * Команда, которую эта сборка умеет ставить в очередь.
 *
 * Ровно шесть команд `SyncCommand` контракта 1.1.0. Тип вне этого объединения
 * отвергается как `Unsupported` (AD-38), а не принимается «на будущее».
 */
export type SupportedOutboxCommand =
  | CreateNoteCommand
  | DeleteNoteCommand
  | RestoreNoteCommand
  | PutScheduleCommand
  | DeleteScheduleCommand
  | PatchOccurrenceCommand;


/**
 * Вид ветки блокировки (AD-21, AD-31, AD-49).
 *
 * Ветка — не «сущность» и не совпадение `entity_id`: у заметки одна ветка
 * (`note`), у occurrence — другая (`occurrence`). Команды расписания несут
 * `noteBaseVersion` и потому принадлежат ветке заметки, а не отдельной ветке
 * расписания: отдельной версии расписания не существует.
 */
export type CommandBranch = 'note' | 'occurrence';

/**
 * Единственная таблица «тип команды → ветка» (AC4, AD-49).
 *
 * Здесь объявлена ветка — и только здесь. Коалесценция, «одна команда на ветку за
 * батч», каскад `REJECTED` и парковка `CONFLICT` берут ветку отсюда (в том числе
 * для SQL-списков типов), поэтому «ветка по совпадению id» невозможна по
 * построению. `PATCH_OCCURRENCE` назван с E7-S3 и ставится с E7-S4: ветка
 * occurrence существовала в таблице раньше самой команды, иначе появление типа в
 * очереди молча попало бы в ветку заметки.
 */
export const COMMAND_BRANCHES = {
  CREATE_NOTE: 'note',
  DELETE_NOTE: 'note',
  RESTORE_NOTE: 'note',
  PUT_SCHEDULE: 'note',
  DELETE_SCHEDULE: 'note',
  PATCH_OCCURRENCE: 'occurrence',
} as const satisfies Record<OutboxSyncCommand['type'], CommandBranch>;

/** Все виды веток в порядке первого объявления: `note`, `occurrence`. */
export const COMMAND_BRANCH_VALUES: readonly CommandBranch[] = [
  ...new Set<CommandBranch>(Object.values(COMMAND_BRANCHES)),
];

/**
 * Типы команд расписания: одно намерение «что делать с расписанием заметки».
 *
 * Слот намерения нужен коалесценции: `PUT_SCHEDULE` и `DELETE_SCHEDULE` заменяют
 * друг друга (четыре перехода AC4), но не заменяют команды жизненного цикла
 * заметки и не заменяются ими.
 */
export const SCHEDULE_COMMAND_TYPES = ['PUT_SCHEDULE', 'DELETE_SCHEDULE'] as const;

/** Тип команды расписания. */
export type ScheduleCommandType = (typeof SCHEDULE_COMMAND_TYPES)[number];

/** Является ли тип командой расписания (слот намерения, не ветка). */
export function isScheduleCommandType(type: string): type is ScheduleCommandType {
  return (SCHEDULE_COMMAND_TYPES as readonly string[]).includes(type);
}

/**
 * Ветка команды по её типу (AC4, AD-49).
 *
 * Неизвестный тип — типизированный `Unsupported`, а не «наверное, заметка»:
 * угадав ветку, клиент отправил бы команду, которую не умеет разбирать.
 */
export function commandBranchOfType(type: string): CommandBranch {
  const branch = (COMMAND_BRANCHES as Record<string, CommandBranch | undefined>)[type];

  if (branch === undefined) {
    throw new OutboxError(
      OUTBOX_ERROR_CODES.unsupportedCommand,
      `Unsupported sync command type: ${type}`,
    );
  }

  return branch;
}

/** Ветка готовой команды контракта. */
export function commandBranch(command: OutboxSyncCommand): CommandBranch {
  return commandBranchOfType(command.type);
}

/**
 * Типы команд ветки — набор для SQL и проверок.
 *
 * Список строится из `COMMAND_BRANCHES`, поэтому второго объявления «что входит в
 * ветку» нет: добавленный тип попадает в свой набор сам.
 */
export function commandTypesInBranch(branch: CommandBranch): readonly string[] {
  return Object.entries(COMMAND_BRANCHES)
    .filter(([, candidate]) => candidate === branch)
    .map(([type]) => type);
}

/** Коды типизированных ошибок очереди (AD-38). */
export const OUTBOX_ERROR_CODES = {
  /** Команду нельзя сериализовать детерминированно либо строка испорчена. */
  invalidCommand: 'OUTBOX_INVALID_COMMAND',
  /** Производная колонка расходится с полями внутри `payload_json`. */
  entityMismatch: 'OUTBOX_ENTITY_MISMATCH',
  /** Тип команды есть в контракте, но потребителя у него нет (AD-38). */
  unsupportedCommand: 'OUTBOX_UNSUPPORTED_COMMAND',
  /**
   * Доступ к сущности отозван: команда не ставится и не попадает в базу (E6-S5).
   *
   * Код контрактный (`Problem.code`), а не локальный: экран обязан показать
   * «доступ отозван», а не «очередь отказала» (AD-38).
   */
  accessRevoked: 'ACCESS_REVOKED',
} as const;

/** Код типизированной ошибки очереди. */
export type OutboxErrorCode = (typeof OUTBOX_ERROR_CODES)[keyof typeof OUTBOX_ERROR_CODES];

/**
 * Типизированный отказ очереди.
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан различать «строку
 * нельзя поставить» (`invalidCommand`), «колонки разошлись с payload»
 * (`entityMismatch`) и «такой команды эта сборка не знает» (`unsupportedCommand`),
 * а не разбирать сообщение (AD-38). Сообщение при этом не содержит ни payload,
 * ни текста заметки — только имя расхождения (AD-39).
 */
export class OutboxError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: OutboxErrorCode;

  constructor(code: OutboxErrorCode, message: string) {
    super(message);
    this.name = 'OutboxError';
    this.code = code;
  }
}

/** Строка очереди в том виде, в каком она лежит в базе (колонки AD-29). */
export interface OutboxCommand {
  /** `command_id` — ULID команды, он же `commandId` внутри payload. */
  readonly commandId: string;
  /** `entity_id` — идентификатор сущности (заметки), выведенный из payload. */
  readonly entityId: string;
  /** `type` — тип команды, он же `type` внутри payload. */
  readonly type: SupportedOutboxType;
  /** `payload_json` — полный `SyncCommand`, сериализованный один раз. */
  readonly payloadJson: string;
  /** `state` — одно из `OUTBOX_STATES`. */
  readonly state: OutboxState;
  /** `attempts` — сколько раз команда уходила в полёт; рестарт его не сбрасывает. */
  readonly attempts: number;
  /** `conflict_json` — `MetadataConflict` строкой как есть, либо `null`. */
  readonly conflictJson: string | null;
}

/** Батч отправки: команды уже в порядке `rowid`, больше `SYNC_PUSH_BATCH_LIMIT` их нет. */
export interface OutboxBatch {
  /** Команды в порядке вставки; пустая очередь даёт пустой массив, а не ошибку. */
  readonly commands: readonly OutboxCommand[];
}

/** Постановка `CREATE_NOTE`: workspace плюс полный `CreateNoteRequest`. */
export interface CreateNoteEnqueueInput {
  readonly type: 'CREATE_NOTE';
  readonly workspaceId: string;
  /**
   * Полный `CreateNoteRequest`. Необязательное поле (`schedule`) не передаётся,
   * а не передаётся как `undefined`: `undefined` в каноническом JSON запрещён.
   */
  readonly note: components['schemas']['CreateNoteRequest'];
}

/** Постановка `DELETE_NOTE`: заметка и версия, против которой удаляем. */
export interface DeleteNoteEnqueueInput {
  readonly type: 'DELETE_NOTE';
  readonly noteId: string;
  readonly baseVersion: number;
}

/** Постановка `RESTORE_NOTE`: заметка и версия, против которой восстанавливаем. */
export interface RestoreNoteEnqueueInput {
  readonly type: 'RESTORE_NOTE';
  readonly noteId: string;
  readonly baseVersion: number;
}

/**
 * Постановка `PUT_SCHEDULE` (E7-S3, AC1).
 *
 * `noteBaseVersion` — `Note.version` из проекции на момент постановки: отдельной
 * версии расписания нет (AD-21). `baseSchedule` — `null` при создании и
 * `PutScheduleValue` того расписания, которое клиент видел, при замене; без него
 * сервер не отличит «заменить то, что я видел» от «перезаписать чужое».
 */
export interface PutScheduleEnqueueInput {
  readonly type: 'PUT_SCHEDULE';
  readonly noteId: string;
  readonly noteBaseVersion: number;
  readonly baseSchedule: PutScheduleValue | null;
  readonly schedule: PutScheduleValue;
}

/**
 * Постановка `DELETE_SCHEDULE` (E7-S3, AC2).
 *
 * Поля «id расписания» нет: контракт его не объявляет — на сервер уходят заметка и
 * базовая версия.
 */
export interface DeleteScheduleEnqueueInput {
  readonly type: 'DELETE_SCHEDULE';
  readonly noteId: string;
  readonly noteBaseVersion: number;
}

/**
 * Постановка `PATCH_OCCURRENCE` (E7-S4, AC1; AD-21, AD-49).
 *
 * `baseVersion` — `Occurrence.version` из проекции на момент постановки: у
 * occurrence своя версия, потому что это отдельный агрегат, а не поле заметки.
 * `base` — значения, которые клиент видел, `changes` — новые; оба
 * `OccurrenceMutableFields` с `minProperties: 1`, и `changes.checklistState` —
 * **полная** карта оверлея (merge-patch заменяет объект целиком).
 *
 * `noteId` — не поле контракта, а область fence: `PatchOccurrenceCommand` её не
 * несёт (`additionalProperties: false`), а отозванный доступ обязан запрещать
 * постановку (AD-32). Движок берёт её из проекции, резолюция — тоже; поэтому поле
 * необязательно, но его отсутствие означает «заметку здесь взять негде», а не
 * «проверка не нужна».
 */
export interface PatchOccurrenceEnqueueInput {
  readonly type: 'PATCH_OCCURRENCE';
  readonly occurrenceId: string;
  readonly baseVersion: number;
  readonly base: OccurrenceMutableFields;
  readonly changes: OccurrenceMutableFields;
  /** Заметка-владелец occurrence: только для fence и логов, в payload не входит. */
  readonly noteId?: string;
}

/** Что вообще можно поставить в очередь (AD-29; все шесть команд контракта). */
export type EnqueueCommandInput =
  | CreateNoteEnqueueInput
  | DeleteNoteEnqueueInput
  | RestoreNoteEnqueueInput
  | PutScheduleEnqueueInput
  | DeleteScheduleEnqueueInput
  | PatchOccurrenceEnqueueInput;

/** Источник `commandId`: по умолчанию общий монотонный генератор процесса. */
export interface OutboxCommandIdSource {
  /** Возвращает новый ULID команды. */
  readonly createCommandId?: () => string;
}

/**
 * Выводит `entity_id` из готовой команды (AC2, AD-29).
 *
 * `CREATE_NOTE` — `note.id` (заметки ещё нет в проекции, её идентификатор
 * приходит в самой команде), `DELETE_NOTE`/`RESTORE_NOTE` —
 * `PUT_SCHEDULE`/`DELETE_SCHEDULE` — `noteId` (AD-21: расписание адресуется
 * заметкой), `PATCH_OCCURRENCE` — `occurrenceId` (E7-S4, AD-49: occurrence —
 * отдельный агрегат, и его ветка не совпадает с веткой заметки даже по имени
 * поля). Тип вне контракта — типизированный `Unsupported` (AD-38), а не догадка.
 */
export function deriveEntityId(command: OutboxSyncCommand): string {
  switch (command.type) {
    case 'CREATE_NOTE':
      return command.note.id;
    case 'DELETE_NOTE':
    case 'RESTORE_NOTE':
    case 'PUT_SCHEDULE':
    case 'DELETE_SCHEDULE':
      return command.noteId;
    case 'PATCH_OCCURRENCE':
      return command.occurrenceId;
    default:
      throw new OutboxError(
        OUTBOX_ERROR_CODES.unsupportedCommand,
        `Unsupported sync command type: ${String((command as { readonly type?: unknown }).type)}`,
      );
  }
}

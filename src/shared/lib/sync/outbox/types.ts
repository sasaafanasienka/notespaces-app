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
 * В эпике E6 ставятся в очередь три команды: `CREATE_NOTE`, `DELETE_NOTE`,
 * `RESTORE_NOTE`. Расписания и occurrence в контракте 1.1.0 есть, но локальных
 * таблиц и потребителя у них нет, поэтому `enqueue` отвергает их типизированно
 * как `Unsupported` (AD-38), а не «принимает на будущее»: принять и не отправить
 * — это потерянное намерение, которое выглядит сохранённым.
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
];

/** Типы команд, которые эта сборка умеет ставить в очередь (AD-29). */
export const SUPPORTED_OUTBOX_TYPES = [
  'CREATE_NOTE',
  'DELETE_NOTE',
  'RESTORE_NOTE',
] as const;

/** Тип сохранённой команды. */
export type SupportedOutboxType = (typeof SUPPORTED_OUTBOX_TYPES)[number];

/**
 * Команда, которую эта сборка умеет ставить в очередь.
 *
 * Подмножество `OutboxSyncCommand`: контракт 1.1.0 знает ещё три команды
 * расписаний и occurrence, но у них нет ни локальных таблиц, ни потребителя —
 * они отвергаются как `Unsupported`, а не принимаются «на будущее».
 */
export type SupportedOutboxCommand =
  | CreateNoteCommand
  | DeleteNoteCommand
  | RestoreNoteCommand;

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

/** Что вообще можно поставить в очередь (AD-29; расписания — вне объёма E6-S2). */
export type EnqueueCommandInput =
  | CreateNoteEnqueueInput
  | DeleteNoteEnqueueInput
  | RestoreNoteEnqueueInput;

/** Источник `commandId`: по умолчанию общий монотонный генератор процесса. */
export interface OutboxCommandIdSource {
  /** Возвращает новый ULID команды. */
  readonly createCommandId?: () => string;
}

/**
 * Выводит `entity_id` из готовой команды (AC2, AD-29).
 *
 * `CREATE_NOTE` — `note.id` (заметки ещё нет в проекции, её идентификатор
 * приходит в самой команде), `DELETE_NOTE`/`RESTORE_NOTE` — `noteId`.
 * Для `PUT_SCHEDULE`/`DELETE_SCHEDULE` спина называет `noteId`, для
 * `PATCH_OCCURRENCE` — `occurrenceId`: это те же три разных пространства
 * (заметка, расписание как часть агрегата заметки, occurrence), и они не
 * смешиваются. Здесь этих веток нет, потому что команд расписаний эта сборка не
 * ставит: неизвестный тип — типизированный `Unsupported` (AD-38), а не догадка.
 */
export function deriveEntityId(command: OutboxSyncCommand): string {
  switch (command.type) {
    case 'CREATE_NOTE':
      return command.note.id;
    case 'DELETE_NOTE':
    case 'RESTORE_NOTE':
      return command.noteId;
    default:
      throw new OutboxError(
        OUTBOX_ERROR_CODES.unsupportedCommand,
        `Unsupported sync command type: ${String((command as { readonly type?: unknown }).type)}`,
      );
  }
}

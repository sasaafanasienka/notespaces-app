/**
 * Команды occurrence: намерение по отдельному агрегату (E7-S4; AD-14, AD-20,
 * AD-21, AD-24, AD-29, AD-31, AD-32, AD-38, AD-39, AD-49).
 *
 * Что здесь есть. Три операции, которых достаточно экрану occurrence (E7-S7):
 * `patchOccurrence` — общий вход (форма `changes`, база и версия из проекции),
 * `setOccurrenceStatus` — пропуск/возврат дня, `toggleOccurrenceItem` — отметка
 * пункта в overlay конкретной даты. Плюс `readOccurrenceIntent` — последнее
 * намерение, чтобы экран показывал его отдельно от подтверждённого (AD-24).
 *
 * Чего здесь нет и почему:
 * - **своего SQL и своих транзакций.** Постановка и замена идут через
 *   `coalesceCommand`, чтение проекции — через `readOccurrence`: «единственные
 *   `UPDATE outbox`» остаются правдой (AD-25, AD-29);
 * - **второго пути записи проекции.** `occurrences` пишут только `OCCURRENCE_UPSERT`
 *   (pull) и окно GET; `APPLIED`/`PATCH_OCCURRENCE` строку не меняют (AD-24);
 * - **вычисления дат и идентификаторов.** Ни одной даты повторения и ни одного
 *   собранного идентификатора occurrence: `occurrenceId`, `localDate` и `version`
 *   приходят с сервера (AD-14, AD-40);
 * - **чтения Yjs.** Ни одного вызова Yjs в этом файле: документ читает
 *   контентный слой, а overlay живёт в проекции (AD-20, AD-43). Идентификаторы
 *   пунктов приходят аргументом (`itemIds`) — их знает вызывающий, а не движок;
 * - **своего кода для fence.** Отозванный доступ отвергается существующим
 *   `OUTBOX_ERROR_CODES.accessRevoked` (E6-S5, AC2; AD-32).
 *
 * Логи и сообщения несут `occurrenceId`, `type`, `baseVersion` и число ключей
 * overlay — ни карты, ни текста пункта, ни payload (AD-39).
 */

import type { Occurrence, OccurrenceMutableFields, ProblemCodeValue } from '../../api';
import { isNoteFenced } from '../content';
import { readOccurrence, type OccurrenceRecord, type SqlDriver } from '../storage';
import {
  coalesceCommand,
  type CoalesceResult,
  listByEntity,
  OUTBOX_ERROR_CODES,
  OUTBOX_STATE,
  OutboxError,
  type OutboxCommand,
  type OutboxCommandIdSource,
  type OutboxState,
  type PatchOccurrenceEnqueueInput,
} from './outbox';
import {
  isOccurrenceMutableFields,
  OCCURRENCE_STATUSES,
  parseOccurrenceCommand,
} from './outbox/occurrencePayload';

/** Статус occurrence по контракту. */
export type OccurrenceStatus = Occurrence['status'];

/** Коды типизированных отказов движка occurrence (AD-38). */
export const OCCURRENCE_ERROR_CODES = {
  /**
   * Строки `occurrences` нет: `baseVersion` взять неоткуда, а команда, которая
   * гарантированно провалится, не ставится.
   */
  notProjected: 'OCCURRENCE_NOT_PROJECTED',
  /** `changes` вне формы контракта: пустой объект, лишний ключ, `status` вне enum. */
  invalidChanges: 'OCCURRENCE_INVALID_CHANGES',
  /** В overlay есть id, которого нет в документе: контракт отвечает на это `422`. */
  unknownItem: 'OCCURRENCE_UNKNOWN_ITEM',
  /** Overlay запрещён для этого вида: только `CHECKLIST` + `RECURRING` (AD-20). */
  overlayForbidden: 'OCCURRENCE_OVERLAY_FORBIDDEN',
} as const;

/** Код типизированного отказа движка occurrence. */
export type OccurrenceErrorCode =
  (typeof OCCURRENCE_ERROR_CODES)[keyof typeof OCCURRENCE_ERROR_CODES];

/**
 * `problem.code` контракта для отказа движка либо `null`.
 *
 * Контракт отвечает `422 VALIDATION_FAILED` и на запрещённый overlay, и на
 * неизвестный item id, поэтому эти отказы несут код контракта, а не «понятную»
 * подмену (AD-38). `OCCURRENCE_NOT_PROJECTED` серверного аналога не имеет: это
 * локальное состояние, и выдумывать ему `Problem.code` запрещено.
 */
export function occurrenceProblemCode(code: OccurrenceErrorCode): ProblemCodeValue | null {
  switch (code) {
    case OCCURRENCE_ERROR_CODES.unknownItem:
    case OCCURRENCE_ERROR_CODES.overlayForbidden:
    case OCCURRENCE_ERROR_CODES.invalidChanges:
      return 'VALIDATION_FAILED';
    case OCCURRENCE_ERROR_CODES.notProjected:
      return null;
  }
}

/**
 * Типизированный отказ движка occurrence.
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан различать «строки
 * ещё нет» (`notProjected`), «значение вне формы» (`invalidChanges`),
 * «идентификатор пункта не из документа» (`unknownItem`) и «overlay этому виду
 * запрещён» (`overlayForbidden`), не разбирая сообщение (AD-38). Сообщение
 * называет поле или состояние и никогда значения: ни `checklistState`, ни текста
 * (AD-39).
 */
export class OccurrenceError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: OccurrenceErrorCode;
  /** Код контракта для экрана; `null` — серверного аналога нет (AD-38). */
  readonly problemCode: ProblemCodeValue | null;

  constructor(code: OccurrenceErrorCode, message: string) {
    super(message);
    this.name = 'OccurrenceError';
    this.code = code;
    this.problemCode = occurrenceProblemCode(code);
  }
}

/** Источник `commandId` для детерминированных тестов (AD-29). */
export type OccurrenceCommandOptions = OutboxCommandIdSource;

/** Вход `patchOccurrence`: occurrence, изменяемые поля и пункты документа. */
export interface PatchOccurrenceInput {
  /** Серверный идентификатор occurrence: клиент его не собирает (AD-14). */
  readonly occurrenceId: string;
  /**
   * Новые значения полей. `checklistState` — **полная** карта overlay, а не
   * дельта: `application/merge-patch+json` заменяет объект целиком.
   */
  readonly changes: OccurrenceMutableFields;
  /**
   * `id` пунктов документа в его порядке (E7-S4, AC6).
   *
   * Обязателен, когда меняется overlay: проверить «такой пункт существует» можно
   * только по документу, а Yjs движок не читает. Без него overlay-изменение
   * отвергается, а не ставится «на удачу».
   */
  readonly itemIds?: readonly string[];
}

/** Вход `setOccurrenceStatus`: occurrence и целевой статус. */
export interface SetOccurrenceStatusInput {
  readonly occurrenceId: string;
  readonly status: OccurrenceStatus;
}

/** Вход `toggleOccurrenceItem`: occurrence, пункт документа и новое значение. */
export interface ToggleOccurrenceItemInput {
  readonly occurrenceId: string;
  /** `id` пункта из документа (ULID); неизменяем и не переиспользуется (AD-20). */
  readonly itemId: string;
  readonly checked: boolean;
  /** Все `id` документа: по ним проверяется, что пункт и карта известны (AC6). */
  readonly itemIds: readonly string[];
}

/** Намерение occurrence, которое видит экран (AC1; AD-24). */
export interface OccurrenceIntent {
  readonly commandId: string;
  readonly state: OutboxState;
  /** Версия, против которой поставлена команда. */
  readonly baseVersion: number;
  readonly base: OccurrenceMutableFields;
  readonly changes: OccurrenceMutableFields;
}

/** Отказ «значение вне формы»: имя поля, без значения (AD-39). */
function invalid(field: string): never {
  throw new OccurrenceError(
    OCCURRENCE_ERROR_CODES.invalidChanges,
    `Occurrence changes have no valid ${field}`,
  );
}

/**
 * Требует строку `occurrences` (AC1, AC6).
 *
 * Черновика occurrence не существует: строку создаёт только подтверждение сервера
 * (`OCCURRENCE_UPSERT`), поэтому «строки нет» — состояние, а не сбой чтения, и
 * `baseVersion` для него не выдумывается.
 */
async function requireProjectedOccurrence(
  driver: SqlDriver,
  occurrenceId: string,
): Promise<OccurrenceRecord> {
  const occurrence = await readOccurrence(driver, occurrenceId);

  if (occurrence === null) {
    throw new OccurrenceError(
      OCCURRENCE_ERROR_CODES.notProjected,
      'occurrence is not in the projection yet',
    );
  }

  return occurrence;
}

/**
 * Overlay разрешён только для `CHECKLIST` + `RECURRING` (AD-20, AD-49).
 *
 * Неизвестное значение `noteType`/`scheduleKind` не считается «наверное,
 * подходит»: контракт перечисляет значения, и overlay для незнакомого вида
 * запрещён так же, как для `TEXT` (AD-38).
 */
function overlayAllowed(occurrence: OccurrenceRecord): boolean {
  return occurrence.noteType === 'CHECKLIST' && occurrence.scheduleKind === 'RECURRING';
}

/** `id` карты, которых нет в документе (AC6). */
function unknownOverlayIds(
  overlay: Readonly<Record<string, boolean>>,
  itemIds: readonly string[],
): readonly string[] {
  // Такой же предикат живёт в `entities/occurrence` (`unknownItemIds`) для экрана.
  // Импортировать его отсюда нельзя: `shared` не импортирует `entities` (AD-50), а
  // предикат — три строки чистого кода, поэтому повторён, а не поднят выше слоя.
  return Object.keys(overlay).filter((itemId) => !itemIds.includes(itemId));
}

/**
 * Fence заметки-владельца occurrence (E6-S5, AC2; AD-32).
 *
 * Команда адресована occurrence и заметки в payload не несёт
 * (`additionalProperties: false`), поэтому единственный источник области fence —
 * проекция: её читают и этот движок, и резолюция конфликта. Код отказа —
 * существующий контрактный `ACCESS_REVOKED`, а не второй литерал (AD-38).
 */
function assertOccurrenceNoteFence(
  occurrence: Pick<OccurrenceRecord, 'noteId'>,
): void {  if (!isNoteFenced(occurrence.noteId)) {
    return;
  }

  throw new OutboxError(
    OUTBOX_ERROR_CODES.accessRevoked,
    'entity of the command has revoked access',
  );
}

/**
 * Ставит `PATCH_OCCURRENCE` с базой и версией из проекции (AC1).
 *
 * Порядок шагов — часть AC: сначала строка проекции (иначе `baseVersion`
 * неоткуда взять и команда не ставится вовсе), затем fence заметки-владельца,
 * затем форма `changes`, затем правила overlay (вид, известность пунктов), и
 * только потом постановка. `base` — значения, которые клиент видел: `status` из
 * строки, `checklistState` — её карта (отсутствие поля — `{}`, «ни один пункт не
 * отмечен»); экран свою версию не подставляет, иначе `409` перестал бы отличать
 * «клиент видел другое» от «клиент соврал».
 */
export async function patchOccurrence(
  driver: SqlDriver,
  input: PatchOccurrenceInput,
  options: OccurrenceCommandOptions = {},
): Promise<CoalesceResult> {
  const occurrence = await requireProjectedOccurrence(driver, input.occurrenceId);

  // Fence — до формы и до записи: отозванный доступ не должен оставить в очереди
  // команду, которую нельзя отправить (E6-S5, AC2; AD-32).
  assertOccurrenceNoteFence(occurrence);

  const changes = input.changes;

  if (!isOccurrenceMutableFields(changes)) {
    invalid('changes');
  }

  const base: OccurrenceMutableFields = {};

  if (changes.status !== undefined) {
    if (!(OCCURRENCE_STATUSES as readonly string[]).includes(occurrence.status)) {
      // Подтверждённая строка несёт значение вне enum контракта: `base` пришлось
      // бы отправить с ним же, а это уже не `OccurrenceMutableFields` (AD-38).
      invalid('base.status');
    }

    base.status = occurrence.status as OccurrenceStatus;
  }

  if (changes.checklistState !== undefined) {
    if (!overlayAllowed(occurrence)) {
      throw new OccurrenceError(
        OCCURRENCE_ERROR_CODES.overlayForbidden,
        'checklist overlay is allowed only for CHECKLIST notes with a recurring schedule',
      );
    }

    const itemIds = input.itemIds;

    if (itemIds === undefined) {
      // Документа нет — проверить id нечем; ставить команду «на удачу» значило бы
      // гарантировать `422` после отправки (AC6).
      throw new OccurrenceError(
        OCCURRENCE_ERROR_CODES.unknownItem,
        'checklist overlay needs the document item ids',
      );
    }

    const unknown = unknownOverlayIds(changes.checklistState, itemIds);

    if (unknown.length > 0) {
      throw new OccurrenceError(
        OCCURRENCE_ERROR_CODES.unknownItem,
        `checklist overlay names ${unknown.length} item ids that are not in the document`,
      );
    }

    // Проекция могла не нести поля: контракт требует его только для
    // `CHECKLIST`+`RECURRING`, и «ключа нет» читается как «ни один не отмечен».
    base.checklistState = occurrence.checklistState ?? {};
  }

  const commandInput: PatchOccurrenceEnqueueInput = {
    type: 'PATCH_OCCURRENCE',
    noteId: occurrence.noteId,
    occurrenceId: occurrence.id,
    baseVersion: occurrence.version,
    base,
    changes,
  };

  return coalesceCommand(driver, commandInput, options);
}

/**
 * Меняет `status` occurrence: `ACTIVE`/`SKIPPED` (AC1).
 *
 * Если действующий статус (намерение, если оно есть, иначе подтверждённый) уже
 * равен целевому, команда не ставится: `null` — «менять нечего», а не
 * «сохранено». Иначе каждое повторное нажатие отправляло бы no-op команду против
 * той же версии.
 */
export async function setOccurrenceStatus(
  driver: SqlDriver,
  input: SetOccurrenceStatusInput,
  options: OccurrenceCommandOptions = {},
): Promise<OutboxCommand | null> {
  const occurrence = await requireProjectedOccurrence(driver, input.occurrenceId);

  assertOccurrenceNoteFence(occurrence);

  if (!(OCCURRENCE_STATUSES as readonly string[]).includes(input.status)) {
    invalid('status');
  }

  const intent = await readOccurrenceIntent(driver, input.occurrenceId);
  const current = intent?.changes.status ?? occurrence.status;

  if (current === input.status) {
    return null;
  }

  const result = await patchOccurrence(
    driver,
    { occurrenceId: input.occurrenceId, changes: { status: input.status } },
    options,
  );

  return result.command;
}

/**
 * Отмечает пункт в overlay конкретной даты (AC1, AC4, AC6).
 *
 * Полная карта строится поверх уже поставленного намерения (или подтверждённой
 * карты проекции): переключение одного пункта не стирает остальные, а два
 * офлайн-переключения разных пунктов не теряют первое — вторая команда заменяет
 * первую целиком, но в её карте уже оба значения. `checked` в Yjs не читается и
 * не пишется: значение приходит аргументом, а отсутствующий ключ в overlay
 * означает `false` (AD-20, AD-49).
 */
export async function toggleOccurrenceItem(
  driver: SqlDriver,
  input: ToggleOccurrenceItemInput,
  options: OccurrenceCommandOptions = {},
): Promise<OutboxCommand | null> {
  const occurrence = await requireProjectedOccurrence(driver, input.occurrenceId);

  assertOccurrenceNoteFence(occurrence);

  if (!overlayAllowed(occurrence)) {
    throw new OccurrenceError(
      OCCURRENCE_ERROR_CODES.overlayForbidden,
      'checklist overlay is allowed only for CHECKLIST notes with a recurring schedule',
    );
  }

  if (!input.itemIds.includes(input.itemId)) {
    throw new OccurrenceError(
      OCCURRENCE_ERROR_CODES.unknownItem,
      'checklist item is not in the document',
    );
  }

  const intent = await readOccurrenceIntent(driver, input.occurrenceId);

  // Терминальный `REJECTED` — это «не сохранено», а не намерение (AD-31): его
  // карта не становится базой следующей правки, иначе отвергнутое значение
  // отправлялось бы снова и снова. Остальные состояния — намерение, поверх
  // которого пользователь продолжает отмечать.
  const seed =
    intent === null || intent.state === OUTBOX_STATE.rejected ? null : intent;
  const overlay = seed?.changes.checklistState ?? occurrence.checklistState ?? {};

  if ((overlay[input.itemId] ?? false) === input.checked) {
    return null;
  }

  // Полная карта: прежние ключи сохраняются, отсутствующий ключ читается как
  // `false` и записывается только тем переключением, которое его меняет.
  const nextState: Record<string, boolean> = { ...overlay, [input.itemId]: input.checked };

  const result = await patchOccurrence(
    driver,
    {
      occurrenceId: input.occurrenceId,
      changes: { checklistState: nextState },
      itemIds: input.itemIds,
    },
    options,
  );

  return result.command;
}

/**
 * Последнее намерение occurrence, которое видит экран (AC1, AC3; AD-24).
 *
 * `APPLIED` включён: проекция обновится только следующим pull, и до этого момента
 * «подтверждённое» ещё старое. `RESOLVED` исключён: его заменила новая строка, и
 * показывать закрытый конфликт как текущее намерение было бы ложью. Значения
 * разбираются из сохранённых байтов, а не пересобираются.
 */
export async function readOccurrenceIntent(
  driver: SqlDriver,
  occurrenceId: string,
): Promise<OccurrenceIntent | null> {
  const commands = await listByEntity(driver, occurrenceId);

  for (let index = commands.length - 1; index >= 0; index -= 1) {
    const command = commands[index];

    if (command === undefined) {
      continue;
    }

    if (command.type !== 'PATCH_OCCURRENCE') {
      continue;
    }

    if (command.state === OUTBOX_STATE.resolved) {
      continue;
    }

    const parsed = parseOccurrenceCommand(command.payloadJson);

    if (parsed === null) {
      // Недостижимо: `type` уже проверен. Строка, где тип и payload разошлись,
      // отвергается `assertDerivedColumns` ещё при чтении.
      throw new OutboxError(
        OUTBOX_ERROR_CODES.entityMismatch,
        'Stored occurrence command does not match its payload',
      );
    }

    return {
      commandId: command.commandId,
      state: command.state,
      baseVersion: parsed.baseVersion,
      base: parsed.base,
      changes: parsed.changes,
    };
  }

  return null;
}

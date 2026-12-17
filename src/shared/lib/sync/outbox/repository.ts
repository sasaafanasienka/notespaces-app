/**
 * Репозиторий очереди намерения (AC3, AC5, AC7; AD-25, AD-29, AD-31).
 *
 * Что здесь есть и чего здесь нет. Есть чтение строк, вставка и **переходы
 * состояний**. Нет ни одной операции, меняющей `payload_json`, `command_id`,
 * `type` или `entity_id`: AD-29 требует, чтобы сохранённая команда была
 * неизменяемой, иначе ретрай — это уже другая команда под тем же
 * идентификатором. Единственные `UPDATE outbox` в этом срезе задают `state`,
 * `attempts` и `conflict_json`; проверяется сканом из AC3, а не обещанием.
 *
 * Почему переход читает состояние перед записью. У `SqlDriver.run` нет счётчика
 * изменённых строк, а `SELECT changes()` привязал бы правило к реализации
 * драйвера (`expo-sqlite` выполняет эксклюзивную транзакцию на отдельном
 * соединении). Чтение и запись идут в одной эксклюзивной транзакции, поэтому
 * «прочитали `IN_FLIGHT` → записали `APPLIED`» не может разъехаться, а
 * терминальная строка возвращает `false` вместо тихой перезаписи.
 *
 * Почему проверка производных колонок нужна и на чтении. `entity_id` и `type` —
 * индексы, а не данные: по ним выбирается батч и блокируется сущность. Строка,
 * у которой колонки разошлись с payload (испорчена прямым SQL, чужая миграция),
 * отправила бы команду не той сущности. Поэтому каждая строка при чтении
 * сверяется с `payload_json`, а расхождение — типизированный
 * `OUTBOX_ENTITY_MISMATCH`, а не «поправим колонку».
 *
 * `conflict_json` принимается строкой. AD-31 говорит «хранить `MetadataConflict`
 * как есть»: пересборка через канонический JSON подменила бы вложенные значения,
 * а конфликт — это ответ сервера, а не наша структура. Сериализует его S6.
 */

import type { SqlDriver } from '../../storage';
import {
  commandBranchOfType,
  commandTypesInBranch,
  deriveEntityId,
  OUTBOX_ERROR_CODES,
  OUTBOX_STATE,
  OutboxError,
  SUPPORTED_OUTBOX_TYPES,
  TERMINAL_OUTBOX_STATES,
  type CommandBranch,
  type OutboxCommand,
  type OutboxState,
  type OutboxSyncCommand,
  type SupportedOutboxType,
} from './types';
import { placeholders } from './sql';

/** Колонки очереди в порядке миграции v4. */
export const OUTBOX_COLUMNS =
  'command_id, entity_id, type, payload_json, state, attempts, conflict_json' as const;

/** Вставка строки: все семь колонок, `state`/`attempts`/`conflict_json` — из входа. */
const INSERT_SQL = `
INSERT INTO outbox (${OUTBOX_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
`;

const SELECT_BY_ID_SQL = `
SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE command_id = ?
`;

const SELECT_BY_ENTITY_SQL = `
SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE entity_id = ? ORDER BY rowid ASC
`;

/**
 * Отбор строк по набору состояний (E6-S6).
 *
 * Экрану нужны не только «незавершённые», но и `REJECTED`: терминальный отказ —
 * это факт «не сохранено», который обязан пережить рестарт (AC5). Текст запроса
 * собирается по числу состояний, потому что драйвер принимает только
 * параметры-значения; перечень самих состояний остаётся один — `types.ts`
 * (NFR5), а какие из них нужны, решает вызывающий.
 */
function selectByStatesSql(count: number): string {
  const values = Array.from({ length: count }, () => '?').join(', ');

  return `SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE state IN (${values}) ORDER BY rowid ASC`;
}

/**
 * Незавершённые строки **ветки** сущности: то, что заменит резолюция (S6, AC4).
 *
 * Список типов приходит из `commandTypesInBranch` (AD-49): резолюция не имеет
 * права удалить неотправленную команду другой ветки с тем же `entity_id` — это
 * было бы «заменить чужое намерение по совпадению строк».
 */
function selectUnsentForEntitySql(typeCount: number): string {
  return `
SELECT command_id FROM outbox
WHERE entity_id = ? AND type IN (${placeholders(typeCount)}) AND state = ? AND attempts = ?
ORDER BY rowid ASC
`;
}

/**
 * Незавершённые строки — всё, что не терминально.
 *
 * Терминальные состояния передаются параметрами, а не литералами в тексте: одно
 * место, где перечислены состояния, — `types.ts` (NFR5: второй литерал запрещён).
 */
const terminalStatePlaceholders = TERMINAL_OUTBOX_STATES.map(() => '?').join(', ');

const SELECT_UNFINISHED_SQL = `
SELECT ${OUTBOX_COLUMNS} FROM outbox
WHERE state NOT IN (${terminalStatePlaceholders})
ORDER BY rowid ASC
`;

const SELECT_IN_FLIGHT_SQL = `
SELECT command_id FROM outbox WHERE state = ? ORDER BY rowid ASC
`;

/**
 * `PENDING → IN_FLIGHT` с инкрементом `attempts` (AC6).
 *
 * Инкремент здесь, а не в S3: «попытка» — свойство строки, и она обязана
 * пережить падение вместе с ней. Payload не трогается.
 */
const MARK_IN_FLIGHT_SQL = `
UPDATE outbox SET state = ?, attempts = attempts + 1 WHERE command_id = ? AND state = ?
`;

/** `IN_FLIGHT → PENDING` на старте сессии: те же байты, `attempts` сохранён (AC5). */
const RECOVER_IN_FLIGHT_SQL = `
UPDATE outbox SET state = ? WHERE state = ?
`;

/** Единственный разрешённый вид правки состояния: `state` (и `conflict_json` — ниже). */
const SET_STATE_SQL = `
UPDATE outbox SET state = ? WHERE command_id = ? AND state = ?
`;

/** Чтение текущего состояния одной строки: переход разрешается по нему, а не по вере. */
const SELECT_STATE_SQL = 'SELECT state FROM outbox WHERE command_id = ?';

/** `IN_FLIGHT → PARKED`: состояние и конфликт, без правки payload (AD-31). */
const SET_PARKED_SQL = `
UPDATE outbox SET state = ?, conflict_json = ? WHERE command_id = ? AND state = ?
`;

/**
 * Ещё одна попытка уже отправленной строки: `attempts + 1`, состояние прежнее.
 *
 * Единственный `UPDATE`, который поднимает счётчик без смены состояния (E6-S3):
 * повтор — это та же строка, а не новый переход.
 */
const BUMP_ATTEMPTS_SQL = `
UPDATE outbox SET attempts = attempts + 1 WHERE command_id = ? AND state = ?
`;

/**
 * Сущность, тип и позиция строки: по ним выбираются зависимые команды (E6-S3,
 * AC6; E7-S3 — уже по ветке, а не по всей сущности).
 */
const SELECT_STATE_AND_ENTITY_SQL = `
SELECT entity_id, type, state, rowid FROM outbox WHERE command_id = ?
`;

/**
 * Зависимые команды ветки — незавершённые и позже по `rowid` (E6-S3, AC6;
 * E7-S3, AC5).
 *
 * Ветка — это набор типов из `commandTypesInBranch`, а не `entity_id`: каскад
 * `REJECTED` не имеет права забрать команду другой ветки, даже если строки
 * называют один и тот же идентификатор. Терминальные состояния приходят
 * параметрами из `TERMINAL_OUTBOX_STATES`, а не литералами: список состояний
 * объявлен один раз (`types.ts`).
 */
function selectDependentsSql(typeCount: number): string {
  return `
SELECT command_id FROM outbox
WHERE entity_id = ? AND type IN (${placeholders(typeCount)})
  AND state NOT IN (${terminalStatePlaceholders}) AND rowid > ?
ORDER BY rowid ASC
`;
}

/** Тот же отбор — для записи: одна причина отказа на всю цепочку (AD-31). */
function rejectDependentsSql(typeCount: number): string {
  return `
UPDATE outbox SET state = ?
WHERE entity_id = ? AND type IN (${placeholders(typeCount)})
  AND state NOT IN (${terminalStatePlaceholders}) AND rowid > ?
`;
}

/** Строка очереди как она лежит в базе. */
export interface OutboxRow {
  readonly command_id: string;
  readonly entity_id: string;
  readonly type: string;
  readonly payload_json: string;
  readonly state: string;
  readonly attempts: number;
  readonly conflict_json: string | null;
}

/** Производные колонки и payload — вход проверки совпадения (AC2). */
export interface DerivedColumns {
  readonly commandId: string;
  readonly entityId: string;
  readonly type: string;
  readonly payloadJson: string;
}

/** Разбирает payload; испорченная строка — типизированный отказ, а не «пропустим». */
export function parsePayload(payloadJson: string): OutboxSyncCommand {
  let parsed: unknown;

  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    throw new OutboxError(OUTBOX_ERROR_CODES.invalidCommand, 'payload_json is not valid JSON');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new OutboxError(OUTBOX_ERROR_CODES.invalidCommand, 'payload_json is not a JSON object');
  }

  return parsed as OutboxSyncCommand;
}

/**
 * Сверяет производные колонки с полями внутри `payload_json` (AC2).
 *
 * `command_id` и `type` сравниваются с одноимёнными полями команды, `entity_id`
 * — с значением, выведенным из команды по правилу AD-29: у `SyncCommand` нет
 * поля `entityId`, поэтому «равенство» здесь означает «выводится ровно в это».
 * Расхождение — `OUTBOX_ENTITY_MISMATCH`; имя колонки в сообщении есть, значения
 * — нет (AD-39).
 */
export function assertDerivedColumns(columns: DerivedColumns): void {
  const command = parsePayload(columns.payloadJson);
  const payload = command as unknown as Record<string, unknown>;

  if (payload['commandId'] !== columns.commandId) {
    throw new OutboxError(
      OUTBOX_ERROR_CODES.entityMismatch,
      'Column command_id does not match payload commandId',
    );
  }

  if (payload['type'] !== columns.type) {
    throw new OutboxError(
      OUTBOX_ERROR_CODES.entityMismatch,
      'Column type does not match payload type',
    );
  }

  const derived = deriveEntityId(command);

  if (derived !== columns.entityId) {
    throw new OutboxError(
      OUTBOX_ERROR_CODES.entityMismatch,
      'Column entity_id does not match payload entity',
    );
  }
}

/** Проверяет состояние и тип из базы: неизвестное значение — типизированный отказ. */
function toState(value: string): OutboxState {
  for (const state of Object.values(OUTBOX_STATE)) {
    if (state === value) {
      return state;
    }
  }

  throw new OutboxError(OUTBOX_ERROR_CODES.invalidCommand, `Unknown outbox state: ${value}`);
}

/** Проверяет тип команды: расписания и occurrence эта сборка не отправляет (AD-38). */
function toSupportedType(value: string): SupportedOutboxType {
  for (const type of SUPPORTED_OUTBOX_TYPES) {
    if (type === value) {
      return type;
    }
  }

  throw new OutboxError(OUTBOX_ERROR_CODES.unsupportedCommand, `Unsupported outbox type: ${value}`);
}

/** Строка базы → строка очереди; здесь же проверяется, что колонки не разъехались. */
export function toOutboxCommand(row: OutboxRow): OutboxCommand {
  const command: OutboxCommand = {
    commandId: row.command_id,
    entityId: row.entity_id,
    type: toSupportedType(row.type),
    payloadJson: row.payload_json,
    state: toState(row.state),
    attempts: row.attempts,
    conflictJson: row.conflict_json,
  };

  assertDerivedColumns(command);

  return command;
}

/** Вход вставки: строка целиком, без вывода и без сериализации. */
export interface InsertCommandInput {
  readonly commandId: string;
  readonly entityId: string;
  readonly type: SupportedOutboxType;
  readonly payloadJson: string;
  readonly state: OutboxState;
  readonly attempts: number;
  readonly conflictJson: string | null;
}

/**
 * Вставляет строку в уже открытой транзакции вызывающего (AD-25).
 *
 * Своей транзакции не открывает: коалесценция обязана вставить новую команду и
 * удалить прежнюю атомарно, а вложенный `BEGIN` запрещён.
 */
export async function insertCommandInTransaction(
  tx: SqlDriver,
  command: InsertCommandInput,
): Promise<void> {
  await tx.run(INSERT_SQL, [
    command.commandId,
    command.entityId,
    command.type,
    command.payloadJson,
    command.state,
    command.attempts,
    command.conflictJson,
  ]);
}

/** Вставляет строку одной эксклюзивной транзакцией. */
export async function insertCommand(
  driver: SqlDriver,
  command: InsertCommandInput,
): Promise<void> {
  await driver.withExclusiveTransaction(async (tx) => {
    await insertCommandInTransaction(tx, command);
  });
}

/** Читает строку по `commandId`; `null` — строки нет. */
export async function readCommand(
  driver: SqlDriver,
  commandId: string,
): Promise<OutboxCommand | null> {
  const rows = await driver.getAll<OutboxRow>(SELECT_BY_ID_SQL, [commandId]);

  return rows[0] === undefined ? null : toOutboxCommand(rows[0]);
}

/**
 * Читает строку внутри уже открытой транзакции вызывающего (S6, AC4).
 *
 * Резолюции нужно прочитать `state` и `conflict_json` **в той же** транзакции, в
 * которой она меняет состояние и вставляет новую команду: чтение снаружи
 * оставило бы окно, в котором строку уже разрешил другой проход, и решение
 * применилось бы дважды.
 */
export async function readCommandInTransaction(
  tx: SqlDriver,
  commandId: string,
): Promise<OutboxCommand | null> {
  const rows = await tx.getAll<OutboxRow>(SELECT_BY_ID_SQL, [commandId]);

  return rows[0] === undefined ? null : toOutboxCommand(rows[0]);
}

/** Все строки сущности в порядке вставки — для блокировки `PARKED` и разрешения (S6). */
export async function listByEntity(
  driver: SqlDriver,
  entityId: string,
): Promise<readonly OutboxCommand[]> {
  const rows = await driver.getAll<OutboxRow>(SELECT_BY_ENTITY_SQL, [entityId]);

  return rows.map((row) => toOutboxCommand(row));
}

/** Незавершённые строки в порядке вставки — то, что ещё живо после рестарта. */
export async function listUnfinished(driver: SqlDriver): Promise<readonly OutboxCommand[]> {
  const rows = await driver.getAll<OutboxRow>(SELECT_UNFINISHED_SQL, [
    ...TERMINAL_OUTBOX_STATES,
  ]);

  return rows.map((row) => toOutboxCommand(row));
}

/**
 * Строки выбранных состояний в порядке вставки (S6, AC5).
 *
 * Экран обязан видеть и терминальный `REJECTED` («не сохранено» переживает
 * рестарт), поэтому «незавершённые» здесь не годятся. Состояния передаются
 * вызывающим: список значений по-прежнему объявлен один раз (`types.ts`).
 * Пустой набор состояний даёт пустой массив, а не запрос `IN ()`.
 */
export async function listByStates(
  driver: SqlDriver,
  states: readonly OutboxState[],
): Promise<readonly OutboxCommand[]> {
  if (states.length === 0) {
    return [];
  }

  const rows = await driver.getAll<OutboxRow>(selectByStatesSql(states.length), [...states]);

  return rows.map((row) => toOutboxCommand(row));
}

/** Вход одного перехода: откуда и куда разрешено. */
interface Transition {
  readonly commandId: string;
  readonly from: OutboxState;
  readonly to: OutboxState;
}

/** Один переход в собственной транзакции; `false` — строки нет или переход не разрешён. */
async function setState(driver: SqlDriver, transition: Transition): Promise<boolean> {
  return driver.withExclusiveTransaction(async (tx) => {
    const rows = await tx.getAll<{ state: string }>(SELECT_STATE_SQL, [transition.commandId]);
    const current = rows[0]?.state;

    if (current !== transition.from) {
      return false;
    }

    await tx.run(SET_STATE_SQL, [transition.to, transition.commandId, transition.from]);

    return true;
  });
}

/**
 * Переводит выбранные команды в `IN_FLIGHT` и инкрементирует `attempts` (AC6).
 *
 * Одна транзакция на весь батч: половина батча в полёте, половина в очереди —
 * это неизвестное состояние после падения. Payload не трогается.
 *
 * Возвращает `commandId` строк, которые **действительно** стали `IN_FLIGHT`:
 * между выборкой батча и этим вызовом неотправленную команду могла заменить
 * коалесценция (`PENDING`/`attempts = 0` — единственное, что она вправе
 * заменять), и отправлять её прежние байты значило бы отправить отменённое
 * намерение (E6-S3).
 */
export async function markInFlight(
  driver: SqlDriver,
  commandIds: readonly string[],
): Promise<readonly string[]> {
  if (commandIds.length === 0) {
    return [];
  }

  return driver.withExclusiveTransaction(async (tx) => {
    const marked: string[] = [];

    for (const commandId of commandIds) {
      const rows = await tx.getAll<{ state: string }>(SELECT_STATE_SQL, [commandId]);

      if (rows[0]?.state !== OUTBOX_STATE.pending) {
        continue;
      }

      await tx.run(MARK_IN_FLIGHT_SQL, [OUTBOX_STATE.inFlight, commandId, OUTBOX_STATE.pending]);
      marked.push(commandId);
    }

    return marked;
  });
}

/**
 * `IN_FLIGHT → PENDING` для всех строк сразу (AC5, AD-30).
 *
 * Вызывается на старте сессии: строки, оставшиеся в полёте после падения,
 * возвращаются в очередь **с теми же байтами**. `attempts` не сбрасывается —
 * иначе «попытка» обнулялась бы при каждом падении, и счётчик перестал бы быть
 * счётчиком; `conflict_json` не меняется по той же причине. Повторный вызов
 * идемпотентен: `IN_FLIGHT`-строк нет — ни одной записи. Возвращает число
 * возвращённых строк (0 при повторе).
 */
export async function recoverInFlight(driver: SqlDriver): Promise<number> {
  return driver.withExclusiveTransaction(async (tx) => {
    const rows = await tx.getAll<{ command_id: string }>(SELECT_IN_FLIGHT_SQL, [
      OUTBOX_STATE.inFlight,
    ]);

    if (rows.length === 0) {
      return 0;
    }

    await tx.run(RECOVER_IN_FLIGHT_SQL, [OUTBOX_STATE.pending, OUTBOX_STATE.inFlight]);

    return rows.length;
  });
}

/** `IN_FLIGHT → APPLIED`; терминальные и чужие состояния не меняются. */
export async function markApplied(driver: SqlDriver, commandId: string): Promise<boolean> {
  return setState(driver, {
    commandId,
    from: OUTBOX_STATE.inFlight,
    to: OUTBOX_STATE.applied,
  });
}

/**
 * `IN_FLIGHT → PARKED` с сохранением конфликта (AD-31).
 *
 * `conflictJson` — `MetadataConflict` строкой как есть: репозиторий его не
 * разбирает и не пересобирает. `problem` и `version` колонками не вводятся
 * (AC7): результат сервера — состояние плюс конфликт.
 */
export async function markParked(
  driver: SqlDriver,
  commandId: string,
  conflictJson: string,
): Promise<boolean> {
  return driver.withExclusiveTransaction(async (tx) => {
    const rows = await tx.getAll<{ state: string }>(SELECT_STATE_SQL, [commandId]);

    if (rows[0]?.state !== OUTBOX_STATE.inFlight) {
      return false;
    }

    await tx.run(SET_PARKED_SQL, [
      OUTBOX_STATE.parked,
      conflictJson,
      commandId,
      OUTBOX_STATE.inFlight,
    ]);

    return true;
  });
}

/** `IN_FLIGHT → REJECTED`; терминальный отказ, контент не откатывается (AD-31). */
export async function markRejected(driver: SqlDriver, commandId: string): Promise<boolean> {
  return setState(driver, {
    commandId,
    from: OUTBOX_STATE.inFlight,
    to: OUTBOX_STATE.rejected,
  });
}

/** `IN_FLIGHT → PENDING` для сети, `429`/`503` — те же байты, `attempts` уже поднят. */
export async function markPending(driver: SqlDriver, commandId: string): Promise<boolean> {
  return setState(driver, {
    commandId,
    from: OUTBOX_STATE.inFlight,
    to: OUTBOX_STATE.pending,
  });
}

/**
 * Возврат всего батча в `PENDING` после исчерпания попыток (E6-S3, AC7).
 *
 * Почему отдельная функция, а не N вызовов `markPending`. Половина батча в
 * `PENDING`, половина в `IN_FLIGHT` — это неизвестное состояние, из которого
 * следующий триггер отправил бы только половину. Одна транзакция делает переход
 * либо целиком, либо никак. Payload и `attempts` не трогаются: повтор уйдёт
 * теми же байтами, а счётчик попыток останется правдой о прошлом.
 *
 * Возвращает число строк, вернувшихся в очередь.
 */
export async function markPendingBatch(
  driver: SqlDriver,
  commandIds: readonly string[],
): Promise<number> {
  if (commandIds.length === 0) {
    return 0;
  }

  return driver.withExclusiveTransaction(async (tx) => {
    let returned = 0;

    for (const commandId of commandIds) {
      const rows = await tx.getAll<{ state: string }>(SELECT_STATE_SQL, [commandId]);

      if (rows[0]?.state !== OUTBOX_STATE.inFlight) {
        continue;
      }

      await tx.run(SET_STATE_SQL, [
        OUTBOX_STATE.pending,
        commandId,
        OUTBOX_STATE.inFlight,
      ]);
      returned += 1;
    }

    return returned;
  });
}

/**
 * Учитывает ещё одну попытку уже отправленной строки (E6-S3, AC7).
 *
 * Первая попытка — `markInFlight` (`PENDING → IN_FLIGHT`, `attempts + 1`).
 * Каждый повтор — здесь: состояние остаётся `IN_FLIGHT`, счётчик растёт ровно на
 * единицу. Так `attempts` отвечает на вопрос «сколько раз команда уходила с
 * устройства», а не «сколько раз её выбирали», и переживает падение вместе с
 * состоянием.
 *
 * Payload не трогается: попытка — свойство строки, а не команды (AD-29).
 */
export async function bumpAttempts(
  driver: SqlDriver,
  commandIds: readonly string[],
): Promise<number> {
  if (commandIds.length === 0) {
    return 0;
  }

  return driver.withExclusiveTransaction(async (tx) => {
    let bumped = 0;

    for (const commandId of commandIds) {
      const rows = await tx.getAll<{ state: string }>(SELECT_STATE_SQL, [commandId]);

      if (rows[0]?.state !== OUTBOX_STATE.inFlight) {
        continue;
      }

      await tx.run(BUMP_ATTEMPTS_SQL, [commandId, OUTBOX_STATE.inFlight]);
      bumped += 1;
    }

    return bumped;
  });
}

/** Итог каскада: применён ли отказ и сколько зависимых строк он забрал. */
export interface RejectCascadeResult {
  /** `false` — строки нет или она не была `IN_FLIGHT`; тогда ничего не изменено. */
  readonly rejected: boolean;
  /** Сколько зависимых незавершённых строк той же сущности стало `REJECTED`. */
  readonly cascaded: number;
}

/**
 * `IN_FLIGHT → REJECTED` вместе с зависимыми командами сущности (E6-S3, AC6).
 *
 * AD-31: `REJECTED` не откатывает контент, а зависимые команды тоже становятся
 * `REJECTED`. «Зависимые» — все незавершённые строки той же сущности с большим
 * `rowid`: они отправлялись бы против состояния, которое сервер уже отверг, и
 * каждая получила бы свой отказ. Причина у всех одна — исходный `problem`
 * отвергнутой команды, поэтому она не дублируется в каждую строку: `problem`
 * остаётся результатом прогона (AD-39: без payload и текста).
 *
 * Одна транзакция, потому что «строка отвергнута, а зависимые ещё в очереди» —
 * это состояние, в котором следующий батч отправил бы заведомо мёртвые команды.
 * Терминальные строки сущности не трогаются: их исход уже состоялся.
 */
export async function rejectWithDependents(
  driver: SqlDriver,
  commandId: string,
): Promise<RejectCascadeResult> {
  return driver.withExclusiveTransaction(async (tx) => {
    const rows = await tx.getAll<{ entity_id: string; type: string; state: string; rowid: number }>(
      SELECT_STATE_AND_ENTITY_SQL,
      [commandId],
    );
    const target = rows[0];

    if (target === undefined || target.state !== OUTBOX_STATE.inFlight) {
      return { rejected: false, cascaded: 0 };
    }

    await tx.run(SET_STATE_SQL, [
      OUTBOX_STATE.rejected,
      commandId,
      OUTBOX_STATE.inFlight,
    ]);

    // Каскад — по ветке отвергнутой команды (E7-S3, AC5): команды другой ветки
    // той же заметки и команды других заметок остаются нетронутыми.
    const types = commandTypesInBranch(commandBranchOfType(target.type));

    // Список читается до UPDATE: у `SqlDriver.run` нет счётчика изменённых строк,
    // а `SELECT changes()` привязал бы правило к реализации драйвера (S2, AC7).
    const dependents = await tx.getAll<{ command_id: string }>(
      selectDependentsSql(types.length),
      [target.entity_id, ...types, ...TERMINAL_OUTBOX_STATES, target.rowid],
    );

    if (dependents.length > 0) {
      await tx.run(rejectDependentsSql(types.length), [
        OUTBOX_STATE.rejected,
        target.entity_id,
        ...types,
        ...TERMINAL_OUTBOX_STATES,
        target.rowid,
      ]);
    }

    return { rejected: true, cascaded: dependents.length };
  });
}

/**
 * `PARKED → RESOLVED` внутри уже открытой транзакции вызывающего (S6, AD-31).
 *
 * Резолюция — это «старая строка закрыта, новая вставлена» в одной транзакции
 * (AC4). Отдельная транзакция допустила бы состояние, в котором парковка снята, а
 * новой команды ещё нет: ветка сущности стала бы отправляемой без намерения.
 * `false` — строки нет или она не `PARKED`; тогда вызывающий обязан откатить всё.
 */
export async function markResolvedInTransaction(
  tx: SqlDriver,
  commandId: string,
): Promise<boolean> {
  const rows = await tx.getAll<{ state: string }>(SELECT_STATE_SQL, [commandId]);

  if (rows[0]?.state !== OUTBOX_STATE.parked) {
    return false;
  }

  await tx.run(SET_STATE_SQL, [
    OUTBOX_STATE.resolved,
    commandId,
    OUTBOX_STATE.parked,
  ]);

  return true;
}

/** `PARKED → RESOLVED` одной эксклюзивной транзакцией: резолюция без новой команды. */
export async function markResolved(driver: SqlDriver, commandId: string): Promise<boolean> {
  return driver.withExclusiveTransaction(async (tx) =>
    markResolvedInTransaction(tx, commandId),
  );
}

/**
 * Удаляет неотправленные строки **ветки** внутри транзакции вызывающего (S6, AC4).
 *
 * «Неотправленная» — ровно то же условие, что у коалесценции (AD-29): `PENDING` и
 * `attempts = 0`. Строки с историей (`IN_FLIGHT`, `PARKED`, терминальные) не
 * удаляются: у них есть ответ сервера или незавершённая попытка, и решение о них
 * принимает не резолюция.
 *
 * `branch` сужает отбор типами ветки (AD-49), а не только `entity_id`:
 * резолюция одной ветки не стирает намерение другой, даже если строки назвали
 * один идентификатор. Для команд заметки это прежнее поведение: все они — одна
 * ветка.
 *
 * Возвращает число удалённых строк: вызывающему нужен факт замены, чтобы не
 * выдавать «повторить поверх» за «в очереди ничего не было».
 */
export async function replaceUnsentForEntityInTransaction(
  tx: SqlDriver,
  entityId: string,
  branch: CommandBranch,
): Promise<number> {
  const types = commandTypesInBranch(branch);
  const rows = await tx.getAll<{ command_id: string }>(
    selectUnsentForEntitySql(types.length),
    [entityId, ...types, OUTBOX_STATE.pending, 0],
  );

  if (rows.length === 0) {
    return 0;
  }

  await tx.run(
    `DELETE FROM outbox WHERE entity_id = ? AND type IN (${placeholders(types.length)}) AND state = ? AND attempts = ?`,
    [entityId, ...types, OUTBOX_STATE.pending, 0],
  );

  return rows.length;
}

/**
 * Удаляет строки очереди по `commandId` внутри транзакции вызывающего (E7-S3,
 * AC4).
 *
 * Единственный потребитель — снятие неотправленного намерения расписания:
 * заменить `PUT_SCHEDULE` «на ничего» значит удалить ровно эту строку, а не
 * переписать payload. Коалесценция уже удаляет прежнюю строку так же — целиком.
 */
export async function deleteCommandsInTransaction(
  tx: SqlDriver,
  commandIds: readonly string[],
): Promise<void> {
  if (commandIds.length === 0) {
    return;
  }

  await tx.run(
    `DELETE FROM outbox WHERE command_id IN (${placeholders(commandIds.length)})`,
    [...commandIds],
  );
}


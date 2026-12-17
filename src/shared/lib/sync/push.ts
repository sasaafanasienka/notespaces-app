/**
 * Отправка очереди намерения — один батч, результаты 1:1 (E6-S3; AD-7, AD-29,
 * AD-30, AD-31, AD-38).
 *
 * Что здесь есть. Один проход `runPush`: выбрать батч из `PENDING`, перевести его
 * в `IN_FLIGHT`, отправить **сохранённые строки** одним `POST /sync/push`,
 * разобрать ответ по позициям и применить каждый результат своей транзакцией
 * (каскад `REJECTED` — в той же). Плюс `createPushRunner` — единственный владелец
 * single-flight: только он знает, что push уже идёт (AD-30).
 *
 * Чего здесь нет и почему:
 * - **Сессии, тикетов, Yjs и pull.** Push — половина обмена; порядок шагов
 *   (snapshot → push → pull → тикеты → компакция) выстраивает S7. Здесь нет ни
 *   одного импорта `session`/`realtime`/`projection`: движок получает базу и
 *   клиент портами и не решает, когда его звать.
 * - **Пересборки команд.** Тело собирает клиент конкатенацией `payload_json`;
 *   движок передаёт строки как есть и никогда не разбирает их обратно в объекты.
 * - **Повтора неретраибельного.** `4xx` кроме `429` терминален: `413`/`422` —
 *   отказ прогона без по-командных результатов (контракт даёт `results` только
 *   на `200`), а выдумать результат команды значило бы приписать ей исход,
 *   которого сервер не объявлял (AD-38).
 *
 * Почему в батч идёт одна команда на ветку. AD-31 требует, чтобы при
 * `CONFLICT` последующие команды той же ветки не отправлялись, «ни в этом
 * батче, ни в следующих». Конфликт выясняется только из ответа, поэтому вторая
 * команда ветки в том же запросе уже нарушила бы это требование. `nextBatch`
 * (S2, E7-S3) отдаёт не более одной `PENDING`-команды каждой ветки в порядке
 * `rowid`; движок дополнительно оставляет первую команду каждой ветки (E7-S3,
 * AC5) — порядок сохраняется, а следующая команда уходит следующим проходом:
 * если ветка стала `PARKED`, `nextBatch` её не отдаст. Ветка — объявленная пара
 * «вид ветки + `entity_id`» (AD-49), а не совпадение сырых идентификаторов.
 */

import {
  ApiError,
  delay,
  isProblemCode,
  nextDelayMs,
  type ApiClient,
  type EditContext,
  type ProblemCodeValue,
  type SyncCommandResult,
  type SyncPushResult,
} from '../../api';
import { HTTP_BASE_DELAY_MS, HTTP_MAX_ATTEMPTS } from '../../config';
import type { SqlDriver } from '../storage';
import {
  bumpAttempts,
  commandBranchOfType,
  markApplied,
  markInFlight,
  markParked,
  markPending,
  markPendingBatch,
  nextBatch,
  rejectWithDependents,
  type OutboxCommand,
  type SupportedOutboxType,
} from './outbox';

/** Клиент, которого движку достаточно: одна операция контракта. */
export type PushClient = Pick<ApiClient, 'pushSyncCommands'>;

/** Коды типизированных отказов прогона (AD-38). */
export const PUSH_ERROR_CODES = {
  /**
   * Ответ `200` не соответствует запросу: результатов не столько, сколько
   * команд, либо `commandId` не совпал по позиции (AC2). Это не «форма ответа»
   * (её проверяет клиент), а нарушение соответствия 1:1.
   */
  invalidResult: 'INVALID_SYNC_RESULT',
} as const;

/** Код типизированного отказа прогона. */
export type PushErrorCode = (typeof PUSH_ERROR_CODES)[keyof typeof PUSH_ERROR_CODES];

/**
 * Типизированный отказ прогона push.
 *
 * Отдельный класс, а не `Error` с текстом: вызывающий обязан различать
 * «сервер ответил документом `problem`» (`ApiError`) и «ответ не соответствует
 * запросу» (`INVALID_SYNC_RESULT`), не разбирая сообщение (AD-38). В сообщении —
 * только число результатов, номер позиции и длина, ни payload, ни текста (AD-39).
 */
export class PushError extends Error {
  /** Машинночитаемый код отказа. */
  readonly code: PushErrorCode;

  constructor(code: PushErrorCode, message: string) {
    super(message);
    this.name = 'PushError';
    this.code = code;
  }
}

/** Исход одной команды батча — то, что видит диагностика (AC3, AC5, AC6). */
export interface PushOutcome {
  /** `commandId` команды, к которой относится результат. */
  readonly commandId: string;
  /** Тип команды (перечисление, не содержимое). */
  readonly type: SupportedOutboxType;
  /** Статус результата сервера. */
  readonly status: 'APPLIED' | 'CONFLICT' | 'REJECTED';
  /** `duplicate` сервера: терминален ровно как исходный результат (AC4). */
  readonly duplicate: boolean;
  /** `entityId` из `APPLIED`; колонки и локальной строки не заводит (AC3). */
  readonly entityId?: string;
  /** `version` из `APPLIED`; источник истины остаётся у pull (AC3). */
  readonly version?: number;
  /** Типизированный код отказа: `problem.code`, неизвестный — `UNSUPPORTED`. */
  readonly code?: ProblemCodeValue;
  /** Сколько зависимых команд сущности отвергнуто вместе с этой (AC6). */
  readonly cascaded: number;
}

/**
 * Событие наблюдаемости (AD-39).
 *
 * Разрешённый набор: идентификаторы, тип, статус, код, длина сохранённой строки.
 * Ни payload, ни текста заметки, ни base64 здесь нет и появиться не может:
 * событие строится из колонок и результата, а не из тела.
 */
export interface PushCommandEvent extends PushOutcome {
  /** Длина `payload_json` в символах — метрика объёма, а не содержимое. */
  readonly payloadBytes: number;
}

/** Итог одного прохода. */
export type PushRunResult =
  /** Отправлять было нечего: запроса нет, ошибки нет. */
  | { readonly outcome: 'empty' }
  /**
   * Поколение сессии сменилось, пока ответ ехал: результат не применён, строки
   * остались `IN_FLIGHT` и нормализуются на старте следующей сессии (AC7).
   */
  | { readonly outcome: 'discarded' }
  /**
   * Попытки исчерпаны (`HTTP_MAX_ATTEMPTS`): строки батча вернулись в `PENDING`
   * теми же байтами, `attempts` сохранён (AC7).
   */
  | { readonly outcome: 'exhausted'; readonly sent: number; readonly attempts: number }
  /** Результаты применены 1:1. */
  | {
      readonly outcome: 'sent';
      readonly sent: number;
      readonly results: readonly PushOutcome[];
    };

/** Порты движка: база, клиент и то, что среда подменяет в тестах. */
export interface PushPorts {
  /** Локальная база: очередь и транзакции переходов. */
  readonly driver: SqlDriver;
  /** Клиент контракта; в тестах — `createApiClient` поверх `FakeTransport`. */
  readonly client: PushClient;
  /**
   * Поколение сессии (`SessionSnapshot.epoch`, AD-36).
   *
   * Читается до отправки и после ответа: ответ мёртвого поколения не применяется
   * (`outcome: 'discarded'`). Необязателен на уровне типа и обязателен на
   * композиционном корне — как у проекции (E6-S1).
   */
  readonly getEpoch?: () => number;
  /** Пауза между попытками; в тестах записывающая, в приложении — `delay`. */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Генератор случайности для full jitter; по умолчанию `Math.random`. */
  readonly random?: () => number;
  /** Максимум попыток, включая первую; по умолчанию `HTTP_MAX_ATTEMPTS`. */
  readonly maxAttempts?: number;
  /** База задержки; по умолчанию `HTTP_BASE_DELAY_MS`. */
  readonly baseDelayMs?: number;
  /** Наблюдаемость: только идентификаторы, статусы, коды и длины (AD-39). */
  readonly onCommand?: (event: PushCommandEvent) => void;
  /**
   * Активный контекст права для schedule-команды (E11-S5, AC3; AD-56).
   *
   * Без него `PUT_SCHEDULE`/`DELETE_SCHEDULE` не отправляются и остаются
   * `PENDING`: команда не считается сохранённой. Occurrence-команды этот порт
   * не используют.
   */
  readonly getEditContext?: (noteId: string) => EditContext | undefined;
}

/** Команды, которым нужен подтверждённый edit context. */
function requiresEditContext(type: SupportedOutboxType): boolean {
  return type === 'PUT_SCHEDULE' || type === 'DELETE_SCHEDULE';
}

/** Lease-отказы schedule-команды: команда остаётся PENDING для нового acquire. */
const SCHEDULE_LEASE_REJECTION_CODES: readonly ProblemCodeValue[] = [
  'LEASE_BUSY',
  'LEASE_NOT_HELD',
  'LEASE_EXPIRED',
  'LEASE_RELEASED',
  'LEASE_STALE_FENCE',
];

function isLeaseRejectionForSchedule(
  type: SupportedOutboxType,
  code: ProblemCodeValue,
): boolean {
  return requiresEditContext(type) && SCHEDULE_LEASE_REJECTION_CODES.includes(code);
}

/**
 * Первая команда каждой ветки в порядке `rowid` (AD-31; E7-S3, AC5).
 *
 * Ветка — `commandBranch(command)` плюс `entity_id`, а не `entity_id` сам по
 * себе: у заметки и у occurrence разные ветки, и склеивать их по совпадению
 * строк нельзя (AD-49). `nextBatch` уже отдал не более одной команды ветки,
 * поэтому фильтр здесь — второй, независимый предохранитель: «первая» — самая
 * ранняя команда ветки, остальные ждут следующего прохода, иначе мы решили бы за
 * сервер, каким будет исход конфликта.
 */
function firstCommandPerBranch(
  commands: readonly OutboxCommand[],
): readonly OutboxCommand[] {
  const seen = new Set<string>();
  const selected: OutboxCommand[] = [];

  for (const command of commands) {
    const key = `${commandBranchOfType(command.type)}:${command.entityId}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    selected.push(command);
  }

  return selected;
}

/**
 * Проверяет соответствие результатов запросу 1:1 (AC2).
 *
 * Только длины и позиции: форма каждого результата уже проверена клиентом, а
 * «какой статус у результата» — его содержание, не наше дело. Номера позиций и
 * количества — разрешённые метрики; payload в сообщение не попадает (AD-39).
 */
function assertResultsMatch(
  commands: readonly OutboxCommand[],
  results: readonly SyncCommandResult[],
): void {
  if (results.length !== commands.length) {
    throw new PushError(
      PUSH_ERROR_CODES.invalidResult,
      `Sync push returned ${results.length} results for ${commands.length} commands`,
    );
  }

  for (let index = 0; index < commands.length; index += 1) {
    const expected = commands[index]?.commandId;
    const actual = results[index]?.commandId;

    if (actual !== expected) {
      throw new PushError(
        PUSH_ERROR_CODES.invalidResult,
        `Sync push result at position ${index} does not match its command`,
      );
    }
  }
}

/**
 * Применяет один результат своей транзакцией (AD-25, AD-31).
 *
 * `APPLIED` меняет только состояние очереди: `notes`, `yjs_snapshot` и
 * `yjs_updates` push не трогает — строка заметки появляется из pull, а удаление
 * из `TOMBSTONE` (AC3). `CONFLICT` сохраняет конфликт строкой как есть и паркует
 * команду. `REJECTED` терминален и забирает зависимые команды сущности в той же
 * транзакции.
 */
async function applyResult(
  driver: SqlDriver,
  command: OutboxCommand,
  result: SyncCommandResult,
): Promise<PushOutcome> {
  switch (result.status) {
    case 'APPLIED': {
      await markApplied(driver, command.commandId);

      return {
        commandId: command.commandId,
        type: command.type,
        status: 'APPLIED',
        duplicate: result.duplicate,
        entityId: result.entityId,
        version: result.version,
        cascaded: 0,
      };
    }
    case 'CONFLICT': {
      // Конфликт хранится ровно полученным объектом: `JSON.stringify` от
      // разобранного ответа сохраняет и порядок ключей, и вложенные значения,
      // поэтому `conflict_json` читается как тот же `MetadataConflict` (AC5).
      await markParked(driver, command.commandId, JSON.stringify(result.conflict));

      return {
        commandId: command.commandId,
        type: command.type,
        status: 'CONFLICT',
        duplicate: result.duplicate,
        cascaded: 0,
      };
    }
    case 'REJECTED': {
      const code = result.problem.code;

      if (isProblemCode(code) && isLeaseRejectionForSchedule(command.type, code)) {
        // Lease/fence отказ не применяет команду и не тратит idempotency:
        // вернуть её в PENDING, чтобы после нового явного acquire она ушла
        // с новым editContext и теми же сохранёнными байтами.
        await markPending(driver, command.commandId);

        return {
          commandId: command.commandId,
          type: command.type,
          status: 'REJECTED',
          duplicate: result.duplicate,
          code,
          cascaded: 0,
        };
      }

      const cascade = await rejectWithDependents(driver, command.commandId);

      return {
        commandId: command.commandId,
        type: command.type,
        status: 'REJECTED',
        duplicate: result.duplicate,
        // Неизвестный код не маппится на известный (AD-38): `UNSUPPORTED` — это
        // честный ответ «эта сборка такого кода не знает», а не догадка.
        code: isProblemCode(code) ? code : 'UNSUPPORTED',
        cascaded: cascade.cascaded,
      };
    }
  }
}

/**
 * Один проход push: батч, отправка, применение результатов, ретрай, epoch-гейт.
 *
 * Возвращает итог, а не «успех»: вызывающему (S7) важно различать «отправлять
 * было нечего», «поколение сменилось», «попытки кончились» и «результаты
 * применены». Отказы сервера и нарушение соответствия 1:1 выбрасываются
 * типизированно и ничего не применяют.
 */
export async function runPush(ports: PushPorts): Promise<PushRunResult> {
  const { driver, client } = ports;
  const epoch = ports.getEpoch?.() ?? null;
  const sleep = ports.sleep ?? delay;
  const random = ports.random ?? Math.random;
  const maxAttempts = ports.maxAttempts ?? HTTP_MAX_ATTEMPTS;
  const baseDelayMs = ports.baseDelayMs ?? HTTP_BASE_DELAY_MS;

  const batch = await nextBatch(driver);
  const contextByNote = new Map<string, EditContext>();
  const selected = firstCommandPerBranch(batch.commands).filter((command) => {
    if (!requiresEditContext(command.type)) return true;

    const context = ports.getEditContext?.(command.entityId);

    if (context === undefined) {
      // Без подтверждённого права schedule-команда не уходит и не считается
      // сохранённой (E11-S5, AC3). Она остаётся PENDING до нового acquire.
      return false;
    }

    contextByNote.set(command.entityId, context);
    return true;
  });

  if (selected.length === 0) {
    return { outcome: 'empty' };
  }

  // Первая попытка — `PENDING → IN_FLIGHT` с `attempts + 1` одной транзакцией и
  // **до** запроса: падение между записью и отправкой оставляет строку видимой
  // для `recoverInFlight` (AD-30). Переход возвращает ровно те строки, которые
  // действительно стали `IN_FLIGHT`: пока батч выбирался, неотправленную команду
  // могла заменить коалесценция (S2), и отправлять её прежние байты значило бы
  // отправить отменённое намерение.
  const marked = await markInFlight(
    driver,
    selected.map((command) => command.commandId),
  );
  const commands = selected.filter((command) => marked.includes(command.commandId));

  if (commands.length === 0) {
    return { outcome: 'empty' };
  }

  // Ровно сохранённые строки, в порядке батча: тело соберёт клиент, движок
  // ничего не сериализует и не разбирает обратно (AD-29).
  const payloads = commands.map((command) => command.payloadJson);
  const commandIds = commands.map((command) => command.commandId);
  const editContexts = Array.from(contextByNote.values());

  const epochChanged = (): boolean =>
    ports.getEpoch !== undefined && ports.getEpoch() !== epoch;

  // Поколение сверяется перед отправкой тоже: если wipe прошёл между выборкой
  // батча и запросом, строк уже нет, и отправлять за них команды нечего (AD-36).
  if (epochChanged()) {
    return { outcome: 'discarded' };
  }

  let attempts = 0;
  let response: SyncPushResult;

  for (;;) {
    attempts += 1;

    try {
      response = await client.pushSyncCommands({
        payloads,
        ...(editContexts.length === 0 ? {} : { editContexts }),
      });
    } catch (error) {
      // Не наш отказ — программная ошибка: не глотаем и не превращаем в «сеть».
      if (!(error instanceof ApiError)) {
        throw error;
      }

      const failure = error;

      // Мёртвое поколение не повторяем: сессия уже другая, а строки (если wipe
      // их не удалил) нормализуются на её старте (AC7).
      if (epochChanged()) {
        return { outcome: 'discarded' };
      }

      // `4xx` кроме `429` терминален: `413`/`422` не откатывают outbox и не
      // дают по-командных результатов — это отказ прогона (AC7).
      if (!failure.retryable) {
        throw failure;
      }

      if (attempts >= maxAttempts) {
        await markPendingBatch(driver, commandIds);

        return { outcome: 'exhausted', sent: commands.length, attempts };
      }

      // Следующая попытка — только счётчик: состояние уже `IN_FLIGHT`, и строка
      // не «переотправляется как новая». Пауза считается по номеру отказавшей
      // попытки: `Retry-After` важнее расчёта (AC7).
      await bumpAttempts(driver, commandIds);
      await sleep(
        nextDelayMs({
          attempt: attempts,
          baseDelayMs,
          random,
          retryAfterMs: failure.retryAfterMs,
        }),
      );
      continue;
    }

    // Поколение сверяется до применения: ответ старой сессии не разбирается и не
    // пишется, строки остаются `IN_FLIGHT` (AC7, AD-36).
    if (epochChanged()) {
      return { outcome: 'discarded' };
    }

    break;
  }

  assertResultsMatch(commands, response.results);

  const results: PushOutcome[] = [];

  for (const [index, command] of commands.entries()) {
    const result = response.results[index];

    if (result === undefined) {
      // Недостижимо: `assertResultsMatch` уже сверил длины. Проверка нужна
      // только для типа при `noUncheckedIndexedAccess`.
      throw new PushError(
        PUSH_ERROR_CODES.invalidResult,
        `Sync push result at position ${index} is missing`,
      );
    }

    const outcome = await applyResult(driver, command, result);
    results.push(outcome);

    ports.onCommand?.({
      ...outcome,
      payloadBytes: command.payloadJson.length,
    });
  }

  return { outcome: 'sent', sent: commands.length, results };
}

/** Движок с single-flight: второй вызов получает тот же промис (AC2, AD-30). */
export interface PushRunner {
  /** Один проход; пока он в полёте, возвращается его же промис. */
  push(): Promise<PushRunResult>;
}

/**
 * Создаёт владельца единственного push (AD-30).
 *
 * «Одновременно не более одного push» — свойство не отдельного вызова, а
 * состояния: без него два триггера (foreground и локальный коммит) отправили бы
 * один и тот же батч дважды и получили бы два `IN_FLIGHT`-ответа. Поэтому
 * single-flight живёт в замыкании движка, а не в модуле: у каждой сессии свой
 * движок, и общий глобальный промис смешал бы две сессии.
 */
export function createPushRunner(ports: PushPorts): PushRunner {
  let inFlight: Promise<PushRunResult> | null = null;

  return {
    push(): Promise<PushRunResult> {
      if (inFlight !== null) {
        return inFlight;
      }

      const current = runPush(ports).finally(() => {
        if (inFlight === current) {
          inFlight = null;
        }
      });

      inFlight = current;

      return current;
    },
  };
}

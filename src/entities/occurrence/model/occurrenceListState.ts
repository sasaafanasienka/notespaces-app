/**
 * Модель календаря occurrence для экрана (E7-S6, AC3, AC4, AC6; AD-14, AD-24,
 * AD-40, AD-51).
 *
 * Что здесь есть. Одна чистая функция, которая превращает прочитанные из SQLite
 * строки и «сегодня» в то, что видит экран: строки в порядке `localDate`, `id`,
 * признак «сегодня» у совпавшей даты, состояние окна и одно из трёх состояний —
 * `calendar`, `calendar-empty`, `calendar-no-schedule`.
 *
 * Чего здесь нет:
 * - **вычисления дат.** `isToday` — строковое равенство `localDate` и результата
 *   `seriesToday`; сам `localDate` не разбирается и не переводится в таймзону
 *   устройства (AD-40). Порядок тоже строковый: `YYYY-MM-DD` упорядочен
 *   календарно;
 * - **сети и окна.** `windowStatus`/`windowFailure` приходят снаружи: окно
 *   обновляет проекцию, а модель только называет его состояние. Ответ окна в
 *   модель не попадает — экран читает SQLite (AD-51).
 *
 * Почему порядок проверяется, хотя SQL уже сортирует. Запрос гарантирует порядок
 * только пока его не переписали; AC6 требует `localDate`, затем `id` и внутри
 * одного дня. Сортировка здесь — часть контракта модели, а не дублирование
 * индекса.
 *
 * С E7-S7 строка несёт ещё и **состояние** (AC1, AC2): `SKIPPED` из проекции,
 * расходящееся намерение, конфликт, отказ и `problem.code`. Источники — только
 * публичные снимки (`occurrences`, `readEntitySyncStates`, `readOccurrenceIntent`),
 * и ни один из них не даёт строке права соврать: `status` остаётся значением
 * проекции, а намерение показывается отдельным полем.
 */

import type { ProblemCodeValue } from '@/shared/api';
import { COPY } from '@/shared/config';
import type { OccurrenceRecord } from '@/shared/lib/storage';
import type { EntitySyncState, OccurrenceIntent } from '@/shared/lib/sync';

import type { OccurrenceRange } from './occurrenceRange';
import { isRangeReady } from './occurrenceRange';
import type { OccurrenceWindowFailure, OccurrenceWindowPhase } from './occurrenceWindow';

/**
 * Состояние синхронизации строки (E7-S7, AC1, AC2).
 *
 * `pending` здесь означает «команда в очереди», а не «пропуск не подтверждён»:
 * значение намерения даёт `intentStatus`, и подменять одно другим значило бы
 * показывать «подтверждено» там, где известно только «отправлено».
 */
export const OCCURRENCE_ROW_SYNC_KINDS = {
  idle: 'idle',
  pending: 'pending',
  unsaved: 'unsaved',
  conflict: 'conflict',
} as const;

/** Вид состояния синхронизации строки. */
export type OccurrenceRowSyncKind =
  (typeof OCCURRENCE_ROW_SYNC_KINDS)[keyof typeof OCCURRENCE_ROW_SYNC_KINDS];

/** Строка календаря: ровно то, что нужно разметке. */
export interface OccurrenceCalendarRow {
  /** Серверный `occurrence.id`: клиент его не собирает (AD-14). */
  readonly id: string;
  /** `YYYY-MM-DD` как есть: календарный день в таймзоне серии (AD-40). */
  readonly localDate: string;
  /** `ACTIVE`/`SKIPPED` как пришло; неизвестное значение не подменяется (AD-38). */
  readonly status: string;
  readonly noteType: string;
  readonly scheduleKind: string;
  /** Дата совпала с «сегодня» серии; `false`, если подсветка недоступна. */
  readonly isToday: boolean;
  /** Проекция говорит `SKIPPED`: строка остаётся видимой с пометкой (AC1). */
  readonly skipped: boolean;
  /**
   * `changes.status` последнего намерения, **если он отличается** от
   * подтверждённого (E7-S7, AC1). `null` — намерения по статусу нет.
   */
  readonly intentStatus: string | null;
  /** Состояние синхронизации по `occurrenceId` (E6-S6): конфликт/отказ/очередь. */
  readonly syncKind: OccurrenceRowSyncKind;
  /** `problem.code` отказа `REJECTED` как есть (AD-38); `null` — кода нет. */
  readonly syncCode: ProblemCodeValue | null;
  /** Резолюция сохранённого конфликта доступна (AD-31); `false` — нет. */
  readonly conflictResolvable: boolean;
  /** `currentVersion` сохранённого конфликта; `null` — не разобран. */
  readonly conflictCurrentVersion: number | null;
}

/** Состояния календаря: ровно три, по AC6. */
export const OCCURRENCE_CALENDAR_KINDS = {
  calendar: 'calendar',
  empty: 'calendar-empty',
  noSchedule: 'calendar-no-schedule',
} as const;

/** Состояние календаря. */
export type OccurrenceCalendarKind =
  (typeof OCCURRENCE_CALENDAR_KINDS)[keyof typeof OCCURRENCE_CALENDAR_KINDS];

/**
 * Подписи `status` (AC6).
 *
 * Известные значения получают человеческий текст, неизвестное показывается как
 * есть: подменять его «активна» значило бы соврать о том, что пришло с сервера
 * (AD-38).
 */
export const OCCURRENCE_STATUS_LABELS: Readonly<Record<string, string>> = {
  ACTIVE: COPY.schedule.occurrence.status.active,
  SKIPPED: COPY.schedule.occurrence.status.skipped,
};

/** Текст статуса строки: известный — по словарю, иначе значение как есть. */
export function describeOccurrenceStatus(status: string): string {
  return OCCURRENCE_STATUS_LABELS[status] ?? status;
}

/**
 * Готовое состояние календаря.
 *
 * `todayAvailable: false` — не «подсветки не видно в JSX», а факт модели: рантайм
 * не умеет `timeZone` или зона серии неизвестна, поэтому «сегодня» нет и строки
 * не изменены (AC5).
 */
export interface OccurrenceListState {
  readonly kind: OccurrenceCalendarKind;
  readonly rows: readonly OccurrenceCalendarRow[];
  readonly today: string | null;
  readonly todayAvailable: boolean;
  readonly windowStatus: OccurrenceWindowPhase;
  readonly windowFailure: OccurrenceWindowFailure | null;
  /** Диапазон, за который прочитано: транспортный параметр, не дата серии. */
  readonly range: OccurrenceRange;
  /** Готов ли диапазон к чтению/запросу (форма `YYYY-MM-DD`). */
  readonly rangeReady: boolean;
}

/** Вход модели: строки проекции, «сегодня», состояние окна и состояние строк. */
export interface OccurrenceListInput {
  /** Есть ли подтверждённое расписание (`schedules`, E7-S5). */
  readonly hasSchedule: boolean;
  readonly range: OccurrenceRange;
  readonly rows: readonly OccurrenceRecord[];
  /** «Сегодня» серии; `null` — подсветка недоступна (AC5). */
  readonly today: string | null;
  readonly windowStatus: OccurrenceWindowPhase;
  readonly windowFailure: OccurrenceWindowFailure | null;
  /**
   * Снимок синхронизации по `occurrenceId` (E7-S7, AC1, AC2; E6-S6).
   *
   * Необязателен: без него строка не утверждает ничего о конфликте, а не
   * изображает «проблем нет». Источник — публичный `readEntitySyncStates`, а не
   * строки `outbox` (AD-41).
   */
  readonly syncStates?: ReadonlyMap<string, EntitySyncState>;
  /**
   * Последнее намерение по `occurrenceId` (E7-S7, AC1).
   *
   * Из него берётся **только** `changes.status`: намерение видно отдельно от
   * подтверждённого, а карта overlay нужна секции пунктов, а не строке.
   */
  readonly intents?: ReadonlyMap<string, OccurrenceIntent>;
}

/** Состояние синхронизации строки: конфликт, отказ, очередь или ничего. */
function syncStateOf(
  syncStates: ReadonlyMap<string, EntitySyncState> | undefined,
  occurrenceId: string,
): EntitySyncState | undefined {
  return syncStates?.get(occurrenceId);
}

/**
 * `changes.status` намерения, если он расходится с проекцией (AC1).
 *
 * Равенство — не «намерения нет»: команда могла менять только overlay, и
 * показывать её как неподтверждённый пропуск было бы выдумкой. Расхождение —
 * ровно то, что AC1 называет «пропуск не подтверждён».
 */
function intentStatusOf(
  intent: OccurrenceIntent | undefined,
  status: string,
): string | null {
  const intended = intent?.changes.status;

  if (intended === undefined || intended === status) {
    return null;
  }

  return intended;
}

/** Порядок контракта: `localDate ASC`, внутри дня `id ASC`. */
function compareRows(left: OccurrenceRecord, right: OccurrenceRecord): number {
  if (left.localDate !== right.localDate) {
    return left.localDate < right.localDate ? -1 : 1;
  }

  if (left.id === right.id) {
    return 0;
  }

  return left.id < right.id ? -1 : 1;
}

/**
 * Собирает состояние календаря.
 *
 * Старшинство состояний: «расписания нет» важнее пустого диапазона (предлагать
 * «Назначить» честнее, чем «в этом диапазоне дат нет» при отсутствии серии),
 * пустой список важнее списка. Отказ окна состояний не меняет: он живёт в
 * `windowStatus`/`windowFailure`, а прочитанные строки остаются видимыми (AC3).
 */
export function buildOccurrenceListState(
  input: OccurrenceListInput,
): OccurrenceListState {
  const rows = [...input.rows].sort(compareRows);
  const base = {
    today: input.today,
    todayAvailable: input.today !== null,
    windowStatus: input.windowStatus,
    windowFailure: input.windowFailure,
    range: input.range,
    rangeReady: isRangeReady(input.range),
  } as const;

  if (!input.hasSchedule) {
    return { ...base, kind: OCCURRENCE_CALENDAR_KINDS.noSchedule, rows: [] };
  }

  if (rows.length === 0) {
    return { ...base, kind: OCCURRENCE_CALENDAR_KINDS.empty, rows: [] };
  }

  return {
    ...base,
    kind: OCCURRENCE_CALENDAR_KINDS.calendar,
    // Подсветка ставится ровно на строку, чей `localDate` совпал: сравнение
    // строк, ни одного пересчёта даты (AC4, AC5).
    rows: rows.map((row) => ({
      id: row.id,
      localDate: row.localDate,
      status: row.status,
      noteType: row.noteType,
      scheduleKind: row.scheduleKind,
      isToday: input.today !== null && row.localDate === input.today,
      skipped: row.status === 'SKIPPED',
      intentStatus: intentStatusOf(input.intents?.get(row.id), row.status),
      ...syncFieldsOf(syncStateOf(input.syncStates, row.id)),
    })),
  };
}

/**
 * Поля строки из публичного снимка синхронизации (AC1, AC2).
 *
 * `conflict`/`unsaved`/`pending` — ровно значения E6-S6; здесь они не
 * переименовываются в «проблему» и не сливаются с намерением: конфликт требует
 * резолюции, отказ — объяснения, очередь — просто ожидания.
 */
function syncFieldsOf(sync: EntitySyncState | undefined): {
  readonly syncKind: OccurrenceRowSyncKind;
  readonly syncCode: ProblemCodeValue | null;
  readonly conflictResolvable: boolean;
  readonly conflictCurrentVersion: number | null;
} {
  if (sync === undefined) {
    return {
      syncKind: OCCURRENCE_ROW_SYNC_KINDS.idle,
      syncCode: null,
      conflictResolvable: false,
      conflictCurrentVersion: null,
    };
  }

  if (sync.kind === 'conflict') {
    return {
      syncKind: OCCURRENCE_ROW_SYNC_KINDS.conflict,
      syncCode: null,
      conflictResolvable: sync.resolution.resolvable,
      conflictCurrentVersion: sync.conflict?.currentVersion ?? null,
    };
  }

  if (sync.kind === 'unsaved') {
    return {
      syncKind: OCCURRENCE_ROW_SYNC_KINDS.unsaved,
      syncCode: sync.code,
      conflictResolvable: false,
      conflictCurrentVersion: null,
    };
  }

  return {
    syncKind: OCCURRENCE_ROW_SYNC_KINDS.pending,
    syncCode: null,
    conflictResolvable: false,
    conflictCurrentVersion: null,
  };
}

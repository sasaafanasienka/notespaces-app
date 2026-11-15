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
 */

import type { OccurrenceRecord } from '@/shared/lib/storage';

import type { OccurrenceRange } from './occurrenceRange';
import { isRangeReady } from './occurrenceRange';
import type { OccurrenceWindowFailure, OccurrenceWindowPhase } from './occurrenceWindow';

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
  ACTIVE: 'Активна',
  SKIPPED: 'Пропущена',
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

/** Вход модели: строки проекции, «сегодня» и состояние окна. */
export interface OccurrenceListInput {
  /** Есть ли подтверждённое расписание (`schedules`, E7-S5). */
  readonly hasSchedule: boolean;
  readonly range: OccurrenceRange;
  readonly rows: readonly OccurrenceRecord[];
  /** «Сегодня» серии; `null` — подсветка недоступна (AC5). */
  readonly today: string | null;
  readonly windowStatus: OccurrenceWindowPhase;
  readonly windowFailure: OccurrenceWindowFailure | null;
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
    })),
  };
}

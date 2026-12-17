/**
 * Типы проекции заметки и контракт пагинации списка (AC1, AC5).
 *
 * Здесь только данные: ни SQL, ни доступа к драйверу. Проекция — то, что
 * получает список (Story 1.6) и сид; всё остальное (сырое тело ответа,
 * неизвестные поля контракта) живёт в `rawJson` и не разбирается вызывающим.
 */

/** Типы заметки, известные контракту `components.schemas.Note`. */
export type NoteType = 'TEXT' | 'CHECKLIST';

/** Состояния жизненного цикла из контракта (AD-46). */
export type NoteLifecycle = 'CREATING' | 'READY' | 'TOMBSTONED' | 'PURGING' | 'PURGED';

/**
 * Значение enum, которого эта сборка не знает (AD-38).
 *
 * Не подменяется известным значением: приложение не должно решать, что
 * незнакомый `type` — это `TEXT`, иначе оно начнёт писать и показывать не то,
 * что пришло с сервера. Строка в SQLite при этом сохраняется как есть.
 */
export const UNSUPPORTED = 'UNSUPPORTED';

/** Тип-метка для неизвестного значения enum. */
export type UnsupportedValue = typeof UNSUPPORTED;

/** Значение `type` в проекции: известное контракту либо `UNSUPPORTED`. */
export type NoteTypeValue = NoteType | UnsupportedValue;

/** Значение `lifecycle` в проекции: известное контракту либо `UNSUPPORTED`. */
export type NoteLifecycleValue = NoteLifecycle | UnsupportedValue;

/** Размер страницы по умолчанию (AC1). */
export const DEFAULT_PAGE_SIZE = 50;

/** Минимальный допустимый `limit` (AC1). */
export const MIN_PAGE_SIZE = 1;

/** Максимальный допустимый `limit` (AC1). */
export const MAX_PAGE_SIZE = 200;

/**
 * Заметка в форме контракта (camelCase) — вход `insertMany`/`upsertMany`.
 *
 * `type` и `lifecycle` — строки, а не объединения известных значений. Это
 * следствие AD-38 и AC4: неизвестное значение enum обязано сохраниться в
 * SQLite **как есть**, а `UNSUPPORTED` — только то, как оно читается (маппинг
 * в `noteMapping.ts`). Если бы тип входа сужал поле до известных значений,
 * выгрузка с сервера не смогла бы записать незнакомый `type`, и единственным
 * выходом осталась бы подмена значения известным — ровно то, что AD-38
 * запрещает.
 *
 * Индексная сигнатура — не «запас на будущее», а требование AD-38: поля,
 * которых нет в контракте этой сборки, обязаны доехать до `raw_json` и не
 * потеряться. Тип `raw_json` при этом остаётся строкой исходного JSON.
 */
export interface NoteInput {
  readonly id: string;
  readonly workspaceId: string;
  readonly type: string;
  readonly lifecycle: string;
  readonly noteGeneration: number;
  readonly version: number;
  readonly updatedAt: string;
  readonly title?: string | null;
  /** Поля вне контракта сохраняются в `raw_json` (AD-38). */
  readonly [field: string]: unknown;
}

/**
 * Строка списка: ровно то, что нужно строке UI и пагинации (AC5).
 *
 * `title` — производная колонка AD-26: `null` означает «контент не скачан»,
 * и UI обязан показать детерминированный плейсхолдер, а не пустую строку
 * (AD-47). `rawJson` — исходный JSON целиком, чтобы неизвестные поля не
 * терялись при следующем изменении строки (AD-38).
 */
export interface NoteProjection {
  readonly id: string;
  readonly workspaceId: string;
  readonly type: NoteTypeValue;
  readonly lifecycle: NoteLifecycleValue;
  readonly noteGeneration: number;
  readonly version: number;
  readonly updatedAt: string;
  readonly title: string | null;
  readonly rawJson: string;
}

/** Параметры чтения страницы списка (AC1). */
export interface ListNotesOptions {  /** Размер страницы; по умолчанию 50, вне диапазона 1…200 — прижимается. */
  readonly limit?: number;
  /**
   * Курсор `nextCursor` предыдущей страницы; `null`/`undefined` — первая.
   *
   * Курсор действителен только для того workspace и того фильтра жизненного
   * цикла, из которых он получен: переиспользование для другой выборки
   * пропустит строки, а не вернёт ошибку.
   */
  readonly cursor?: string | null;
  /** Явный фильтр жизненного цикла; по умолчанию только `READY` (AC4). */
  readonly lifecycle?: NoteLifecycle;
}

/** Страница списка: строки и курсор следующей (AC1). */
export interface NotesPage {
  readonly rows: readonly NoteProjection[];
  /** Курсор следующей страницы; `null` — страниц больше нет. */
  readonly nextCursor: string | null;
}

/**
 * Позиция строки в порядке списка `updated_at DESC, id DESC` (E2-S5, AC1).
 *
 * Нужна окну prefetch: оно начинается сразу после последней видимой строки и
 * читает следующие `n` строк, не зная курсора. Курсор остаётся непрозрачным для
 * вызывающего (AC1): позиция собирается из уже прочитанной строки проекции, а
 * не парсится из `nextCursor`.
 */
export interface NotesAnchor {
  readonly updatedAt: string;
  readonly id: string;
}

/** Параметры подсчёта: тот же фильтр, что у чтения страницы (AC3, AC4). */
export interface CountNotesOptions {
  /** Явный фильтр жизненного цикла; по умолчанию только `READY` (AC4). */
  readonly lifecycle?: NoteLifecycle;
}

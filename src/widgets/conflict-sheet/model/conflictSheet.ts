/**
 * Чистая модель листа конфликта (E6-S6, AC6; AD-8, AD-31, AD-38, AD-50).
 *
 * Зачем модель, а не разметка с ветвлениями. Рендерера в закреплённом стеке нет,
 * поэтому всё, что можно решить без React, решается здесь и проверяется тестом:
 * состав полей, доступность резолюции, причина недоступности и словарь текстов.
 * Разметка только раскладывает готовый вид по компонентам.
 *
 * Чего здесь принципиально нет:
 * - **импортов движков снизу** (AD-50): всё состояние приходит пропсами от
 *   страницы, которая получила его из публичного API `entities/note`;
 * - **автоматики**: ни last-write-wins, ни «взять remote», ни таймера. Резолюция
 *   существует только как действие пользователя, и лист умеет ровно два действия —
 *   «повторить на текущей версии» и «закрыть»;
 * - **текстов из `detail`**: тексты — из словаря ниже, потому что `detail`
 *   серверный и произвольный, а решение пользователя должно опираться на
 *   известные формулировки.
 */

/**
 * Причина недоступности резолюции (AC4, AC6).
 *
 * Значения совпадают с причиной движка синхронизации, но объявлены здесь
 * заново: срез `widgets` не импортирует движки (AD-50), а расхождение поймает
 * `tsc` на странице, которая передаёт снимок.
 */
export type ConflictSheetBlockedReason =
  | 'CREATE_NOTE'
  | 'NOT_PARKED'
  | 'INVALID_CONFLICT';

/** Одно поле конфликта в том виде, в каком его прислал сервер (AC6). */
export interface ConflictSheetFieldValue {
  readonly path: string;
  readonly base: unknown;
  readonly local: unknown;
  readonly remote: unknown;
}

/**
 * Вход листа: только то, что нужно для решения (AC6).
 *
 * Не строка `outbox` и не `MetadataConflict` целиком: листу не нужны ни `type`,
 * ни `commandId`, ни `attempts` — он показывает `currentVersion` и три значения
 * каждого поля и предлагает действие.
 */
export interface ConflictSheetConflict {
  /** Сущность (заметка), к которой относится конфликт. */
  readonly entityId: string;
  /** Версия на сервере; `null` — сохранённый конфликт не разобран. */
  readonly currentVersion: number | null;
  /** Поля конфликта: `path`, `base`, `local`, `remote`. */
  readonly fields: readonly ConflictSheetFieldValue[];
  /** Можно ли предложить резолюцию (AC4). */
  readonly resolvable: boolean;
  /** Почему нельзя; `null` — можно. */
  readonly blockedReason: ConflictSheetBlockedReason | null;
}

/**
 * `testID`-контракт листа (AC6).
 *
 * Значения — часть проверки на устройстве: по ним отличают «лист открыт», «кнопка
 * резолюции», «закрытие» и «причина недоступности», не разбирая текст.
 */
export const CONFLICT_SHEET_TEST_IDS = {
  sheet: 'conflict-sheet',
  retry: 'conflict-retry-current',
  close: 'conflict-close',
  blockedReason: 'conflict-blocked-reason',
  currentVersion: 'conflict-current-version',
} as const;

/** `testID` поля конфликта: стабилен по порядку полей из ответа. */
export function conflictFieldTestId(index: number): string {
  return `conflict-field-${index + 1}`;
}

/**
 * Словарь текстов листа (AC6).
 *
 * Ни одна строка не приходит из ответа сервера: `detail` — свободный текст,
 * который может измениться или отсутствовать, а пользователю нужно объяснение,
 * за которое отвечает клиент. Код отказа при этом не переводится: `problem.code`
 * — машинный код контракта (AD-38).
 */
export const CONFLICT_SHEET_TEXTS = {
  title: 'Изменение не сохранено',
  subtitle:
    'Заметку изменили на другом устройстве. Своё намерение можно повторить поверх актуальной версии — чужое изменение при этом не затирается молча.',
  currentVersion: (version: number): string => `Версия на сервере: ${version}`,
  currentVersionUnknown: 'Версия на сервере неизвестна',
  retry: 'Повторить на текущей версии',
  close: 'Закрыть',
  blocked: {
    CREATE_NOTE:
      'Создать заметку с этим идентификатором заново нельзя: он уже существует на сервере. Изменение останется не отправленным.',
    NOT_PARKED: 'Конфликт уже неактуален: команда не ждёт решения.',
    INVALID_CONFLICT:
      'Сохранённый ответ сервера о конфликте не разобран, поэтому повторять нечего. Изменение останется не отправленным.',
  } as const satisfies Readonly<Record<ConflictSheetBlockedReason, string>>,
} as const;

/**
 * Значение поля → текст (AC6).
 *
 * Строка показывается как есть (это метаданные, а не тело заметки), остальное —
 * `String`/`JSON`. Функция не бросает: `JSON.stringify` на циклическом значении
 * (в базе его быть не может, но лист не имеет права падать) даёт `unsupported`.
 */
export function formatConflictValue(value: unknown): string {
  if (value === null) {
    return 'null';
  }

  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return 'unsupported';
  }
}

/** Поле в готовом виде: `testID`, путь и три значения (AC6). */
export interface ConflictSheetField {
  readonly testID: string;
  readonly path: string;
  readonly base: string;
  readonly local: string;
  readonly remote: string;
}

/** Действие листа: подпись, `testID` и доступность (AC6). */
export interface ConflictSheetAction {
  readonly testID: string;
  readonly label: string;
  readonly enabled: boolean;
}

/** Готовый вид листа: ровно то, что раскладывает разметка (AC6). */
export interface ConflictSheetView {
  readonly entityId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly versionLabel: string;
  readonly fields: readonly ConflictSheetField[];
  readonly retry: ConflictSheetAction;
  /** Причина, по которой резолюция недоступна; `null` — доступна (AC6). */
  readonly blockedReason: string | null;
  readonly close: ConflictSheetAction;
}

/**
 * Собирает вид листа из снимка конфликта (AC6).
 *
 * Кнопка резолюции доступна только когда резолюция возможна (AC4): иначе рядом
 * показывается причина из словаря, а не исчезающая кнопка без объяснения.
 * `close` доступно всегда — закрытие листа ничего не решает и ничего не меняет.
 */
export function buildConflictSheetView(
  conflict: ConflictSheetConflict,
): ConflictSheetView {
  const enabled = conflict.resolvable;
  // Недоступная кнопка всегда объяснена: причина без текста была бы dead-end'ом
  // (AC6). `null` в причине при недоступной резолюции не встречается у движка;
  // подстановка `INVALID_CONFLICT` — честное «разобрать нечего».
  const blockedReason = enabled
    ? null
    : CONFLICT_SHEET_TEXTS.blocked[conflict.blockedReason ?? 'INVALID_CONFLICT'];

  return {
    entityId: conflict.entityId,
    title: CONFLICT_SHEET_TEXTS.title,
    subtitle: CONFLICT_SHEET_TEXTS.subtitle,
    versionLabel:
      conflict.currentVersion === null
        ? CONFLICT_SHEET_TEXTS.currentVersionUnknown
        : CONFLICT_SHEET_TEXTS.currentVersion(conflict.currentVersion),
    fields: conflict.fields.map((field, index) => ({
      testID: conflictFieldTestId(index),
      path: field.path,
      base: formatConflictValue(field.base),
      local: formatConflictValue(field.local),
      remote: formatConflictValue(field.remote),
    })),
    retry: {
      testID: CONFLICT_SHEET_TEST_IDS.retry,
      label: CONFLICT_SHEET_TEXTS.retry,
      enabled,
    },
    blockedReason,
    close: {
      testID: CONFLICT_SHEET_TEST_IDS.close,
      label: CONFLICT_SHEET_TEXTS.close,
      enabled: true,
    },
  };
}

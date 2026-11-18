/**
 * Чистое решение действия «пропустить/вернуть дату» (E7-S7, AC1, AC2; AD-24,
 * AD-31, AD-38, AD-46, AD-49).
 *
 * Что здесь есть. Одна функция, которая по строке календаря говорит, что видно и
 * что можно нажать: подтверждённый `SKIPPED`, неподтверждённое намерение,
 * конфликт с резолюцией, терминальный отказ с `problem.code` и состояние `gone`
 * для `410`. Плюс одно действие — постановка `PATCH_OCCURRENCE` существующей
 * командой движка.
 *
 * Чего здесь нет и почему:
 * - **локальной правки `status`.** Проекция — подтверждённое (AD-24):
 *   `occurrences` меняет только `OCCURRENCE_UPSERT`, а намерение живёт в outbox и
 *   показывается отдельной пометкой (AC1);
 * - **своей версии.** `baseVersion` берёт движок из `occurrences.version`
 *   (AD-49): экран не подставляет версию заметки и не собирает payload;
 * - **таймера очистки.** `410`/`gone` — состояние строки, а локальная очистка
 *   допустима только по серверному сигналу (AD-46);
 * - **резолюции конфликта.** Резолюция — новая команда против `currentVersion`
 *   ветки occurrence; её ставит существующая дверь E6-S6, а срез только говорит,
 *   что она доступна (AD-31).
 *
 * Сообщения и коды несут `occurrenceId`, тип действия, `baseVersion` и число
 * ключей overlay — ни текста пункта, ни `checklistState` (AD-39).
 */

import type { ProblemCodeValue } from '@/shared/api';
import type { OccurrenceCalendarRow } from '@/entities/occurrence';
import { COPY } from '@/shared/config';
import { openAppDatabase, type SqlDriver } from '@/shared/lib/storage';
import { setOccurrenceStatus } from '@/shared/lib/sync';

/** Состояния строки, которые различает действие (AC1, AC2). */
export const SKIP_OCCURRENCE_STATUSES = [
  'idle',
  'pending',
  'conflict',
  'rejected',
  'gone',
] as const;

/** Состояние строки для действия. */
export type SkipOccurrenceStatus = (typeof SKIP_OCCURRENCE_STATUSES)[number];

/** Целевой статус нажатия: единственное, что уходит в команду. */
export const SKIP_OCCURRENCE_TARGETS = {
  skip: 'SKIPPED',
  restore: 'ACTIVE',
} as const;

/** Целевой статус действия. */
export type SkipOccurrenceTarget =
  (typeof SKIP_OCCURRENCE_TARGETS)[keyof typeof SKIP_OCCURRENCE_TARGETS];

/** Тексты действия: один словарь, а не литералы в JSX (AD-38). */
export const SKIP_OCCURRENCE_TEXTS = {
  skip: COPY.schedule.skip.skip,
  restore: COPY.schedule.skip.restore,
  skipped: COPY.schedule.skip.skipped,
  unsavedSkip: COPY.schedule.skip.unsavedSkip,
  unsavedRestore: COPY.schedule.skip.unsavedRestore,
  conflict: COPY.schedule.conflictNeedsDecision,
  conflictBlocked: COPY.schedule.skip.conflictBlocked,
  gone: COPY.schedule.gone,
  rejectedWithoutCode: COPY.schedule.rejectedWithoutCode,
  resolve: COPY.schedule.skip.resolve,
} as const;

/** Вход решения: строка календаря (E7-S6) уже несёт всё нужное. */
export type SkipOccurrenceInput = Pick<
  OccurrenceCalendarRow,
  | 'status'
  | 'intentStatus'
  | 'syncKind'
  | 'syncCode'
  | 'conflictResolvable'
  | 'conflictCurrentVersion'
>;

/** Готовое решение строки. */
export interface SkipOccurrenceView {
  readonly status: SkipOccurrenceStatus;
  /** Проекция подтверждает `SKIPPED`: строка помечается «пропущено» (AC1). */
  readonly skipped: boolean;
  /** Нажатие ставит этот статус; `null` — действия нет. */
  readonly target: SkipOccurrenceTarget | null;
  /** Подпись действия; `null` — действия нет. */
  readonly actionLabel: string | null;
  readonly showSkip: boolean;
  readonly showRestore: boolean;
  /** Пометка «пропуск не подтверждён» (AC1). */
  readonly showUnsaved: boolean;
  readonly showResolve: boolean;
  /** Строка объясняет состояние: конфликт, отказ, недоступность. */
  readonly statusText: string | null;
  /** `problem.code` отказа как есть (AD-38); `null` — отказа нет. */
  readonly problemCode: ProblemCodeValue | null;
  /** `currentVersion` конфликта для текста; `null` — не разобран. */
  readonly conflictVersion: number | null;
  /** Можно ли нажимать: `false` у конфликта без резолюции и у `gone`. */
  readonly canAct: boolean;
  /** Строка недоступна: `410 GONE` (AC2, AD-46). */
  readonly unavailable: boolean;
}

/**
 * Текст отказа по `problem.code` (AD-38).
 *
 * Код показывается как есть, а известные коды получают пояснение. Неизвестный код
 * не маппится в известный: он и есть ответ сервера.
 */
export function describeSkipProblemCode(code: ProblemCodeValue | null): string {
  if (code === null) {
    return SKIP_OCCURRENCE_TEXTS.rejectedWithoutCode;
  }

  switch (code) {
    case 'VALIDATION_FAILED':
      return COPY.schedule.rejectedValidation;
    case 'METADATA_CONFLICT':
      return SKIP_OCCURRENCE_TEXTS.conflict;
    case 'GONE':
    case 'NOT_FOUND':
      return SKIP_OCCURRENCE_TEXTS.gone;
    default:
      return COPY.schedule.unsavedWithCode(code);
  }
}

/** Действие по подтверждённому или намеренному статусу; `null` — статус вне контракта. */
function targetOf(status: string): SkipOccurrenceTarget | null {
  if (status === 'SKIPPED') {
    return SKIP_OCCURRENCE_TARGETS.restore;
  }

  if (status === 'ACTIVE') {
    return SKIP_OCCURRENCE_TARGETS.skip;
  }

  // Значение вне контракта не подменяется «ACTIVE» (AD-38).
  return null;
}

/**
 * Решает, что видно и что можно нажать (AC1, AC2).
 *
 * Старшинство: `gone` → конфликт → отказ → неподтверждённое намерение → покой.
 * `gone` раньше конфликта потому, что сервер уже сказал «даты нет»: предлагать
 * резолюцию по исчезнувшей строке было бы обещанием, которого не выполнить.
 * Отказ не блокирует действие: жест пользователя после отказа — новое намерение,
 * а не ретрай отклонённого (AD-31).
 */
export function skipOccurrenceState(input: SkipOccurrenceInput): SkipOccurrenceView {
  const skipped = input.status === 'SKIPPED';
  const base = {
    skipped,
    showSkip: false,
    showRestore: false,
    showUnsaved: false,
    showResolve: false,
    statusText: null,
    problemCode: null,
    conflictVersion: input.conflictCurrentVersion,
    unavailable: false,
  } as const;

  if (input.syncCode === 'GONE') {
    return {
      ...base,
      status: 'gone',
      target: null,
      actionLabel: null,
      statusText: SKIP_OCCURRENCE_TEXTS.gone,
      problemCode: input.syncCode,
      canAct: false,
      unavailable: true,
    };
  }

  if (input.syncKind === 'conflict') {
    const resolvable = input.conflictResolvable;

    return {
      ...base,
      status: 'conflict',
      target: null,
      actionLabel: null,
      showResolve: resolvable,
      statusText: resolvable
        ? SKIP_OCCURRENCE_TEXTS.conflict
        : SKIP_OCCURRENCE_TEXTS.conflictBlocked,
      canAct: false,
    };
  }

  if (input.syncKind === 'unsaved') {
    const target = targetOf(input.intentStatus ?? input.status);

    return {
      ...base,
      status: 'rejected',
      target,
      actionLabel: actionLabelOf(target),
      showSkip: target === SKIP_OCCURRENCE_TARGETS.skip,
      showRestore: target === SKIP_OCCURRENCE_TARGETS.restore,
      statusText: describeSkipProblemCode(input.syncCode),
      problemCode: input.syncCode,
      canAct: target !== null,
    };
  }

  if (input.intentStatus !== null) {
    // Намерение расходится с проекцией: показываем его отдельно («не
    // подтверждено»), а действие называется по намерению — повторное нажатие
    // заменяет неотправленную команду (AC1, E7-S3 AC4).
    const target = targetOf(input.intentStatus);

    return {
      ...base,
      status: 'pending',
      target,
      actionLabel: actionLabelOf(target),
      showSkip: target === SKIP_OCCURRENCE_TARGETS.skip,
      showRestore: target === SKIP_OCCURRENCE_TARGETS.restore,
      showUnsaved: true,
      // Текст называет то, что ждёт подтверждения: «пропуск» для намерения
      // `SKIPPED`, «возврат» для `ACTIVE`. Одна общая фраза врала бы в одном из
      // двух случаев.
      statusText:
        input.intentStatus === 'SKIPPED'
          ? SKIP_OCCURRENCE_TEXTS.unsavedSkip
          : SKIP_OCCURRENCE_TEXTS.unsavedRestore,
      canAct: target !== null,
    };
  }

  const target = targetOf(input.status);

  if (target === null) {
    return {
      ...base,
      status: 'idle',
      target: null,
      actionLabel: null,
      statusText: COPY.schedule.unknownStatus(input.status),
      canAct: false,
    };
  }

  return {
    ...base,
    status: 'idle',
    target,
    actionLabel: actionLabelOf(target),
    showSkip: target === SKIP_OCCURRENCE_TARGETS.skip,
    showRestore: target === SKIP_OCCURRENCE_TARGETS.restore,
    canAct: true,
  };
}

/** Подпись действия по целевому статусу. */
export function actionLabelOf(target: SkipOccurrenceTarget | null): string | null {
  if (target === SKIP_OCCURRENCE_TARGETS.skip) {
    return SKIP_OCCURRENCE_TEXTS.skip;
  }

  if (target === SKIP_OCCURRENCE_TARGETS.restore) {
    return SKIP_OCCURRENCE_TEXTS.restore;
  }

  return null;
}

/**
 * Точки, которые подменяет тест: открытие базы и всё.
 *
 * Отдельный параметр, а не синглтон приложения: проводку «жест → одна команда в
 * outbox» нужно проверять на настоящей SQLite без нативного драйвера, ровно как
 * у среза `features/edit-schedule`.
 */
export interface SkipOccurrenceActionOptions {
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
}

/**
 * Ставит `PATCH_OCCURRENCE` со статусом (AC1).
 *
 * Единственная дверь к движку: ни SQL, ни payload, ни `baseVersion` со стороны
 * экрана. `null` — «менять нечего» (движок не ставит no-op команду против той же
 * версии), а не «сохранено».
 */
export async function skipOccurrenceAction(
  occurrenceId: string,
  target: SkipOccurrenceTarget,
  options: SkipOccurrenceActionOptions = {},
): Promise<{ readonly commandId: string | null }> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  const command = await setOccurrenceStatus(db.driver, { occurrenceId, status: target });

  return { commandId: command === null ? null : command.commandId };
}

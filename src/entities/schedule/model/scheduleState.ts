/**
 * Снимок расписания для экрана: подтверждённое отдельно от намерения (E7-S5,
 * AC4; AD-14, AD-24, AD-31, AD-38, AD-41).
 *
 * Что здесь есть. Один чистый решатель `buildScheduleState` над снимком из трёх
 * источников — строки `schedules` (подтверждённое), последней команды расписания
 * в outbox (намерение) и состояния синхронизации заметки (конфликт/отказ) — и
 * чтение этого снимка из SQLite одной функцией. Состояния ровно те, что называет
 * AC4: `empty`, `ready`, `intent-pending`, `conflict`, `rejected`.
 *
 * Почему «подтверждённое» и «намерение» — разные поля, а не одно. Проекция —
 * подтверждённое (AD-24): `schedules` пишется только pull'ом, и оптимистичной
 * записи нет. Намерение живёт в outbox и до следующего pull может отличаться;
 * экран обязан показать оба, иначе он либо врёт «уже сохранено», либо прячет
 * показанное пользователю значение.
 *
 * Почему `intent-pending` не «вечный». `readScheduleIntent` включает `APPLIED`
 * (E7-S3), а `APPLIED`-строка живёт в очереди неограниченно долго. Поэтому
 * «не подтверждено» выдаётся только при расхождении значения намерения с
 * подтверждённым: после pull, принёсшего то же значение, экран снова `ready`.
 *
 * Чего здесь нет: сети, таймеров, записи в `schedules`/`occurrences`, вычисления
 * дат повторения и «сегодня» (это E7-S6). Чтение — только локальная база.
 */

import type { ProblemCodeValue, Schedule } from '@/shared/api';
import {
  listByIds,
  readScheduleByNote,
  type NoteLifecycleValue,
  type SqlDriver,
} from '@/shared/lib/storage';
import {
  readEntitySyncStates,
  readScheduleIntent,
  type EntitySyncState,
  type ScheduleIntent,
} from '@/shared/lib/sync';

import { sameScheduleValue } from './scheduleIntent';

/** Виды состояния расписания на экране (AC4). */
export const SCHEDULE_STATE_KINDS = {
  empty: 'empty',
  ready: 'ready',
  intentPending: 'intent-pending',
  conflict: 'conflict',
  rejected: 'rejected',
} as const;

/** Вид состояния расписания. */
export type ScheduleStateKind =
  (typeof SCHEDULE_STATE_KINDS)[keyof typeof SCHEDULE_STATE_KINDS];

/**
 * Строка заметки в объёме, который нужен экрану.
 *
 * `lifecycle` — значение проекции как есть (незнакомое не подменяется: AD-38);
 * `version` — `notes.version`, то есть `noteBaseVersion` будущей команды.
 */
export interface NoteScheduleNote {
  readonly lifecycle: NoteLifecycleValue;
  readonly version: number;
}

/**
 * Снимок трёх источников.
 *
 * `note === null` — строки нет вовсе (черновик `CREATE_NOTE` ещё не подтверждён);
 * это не ошибка чтения, а состояние (AC3).
 */
export interface NoteScheduleSnapshot {
  readonly note: NoteScheduleNote | null;
  readonly confirmed: Schedule | null;
  readonly intent: ScheduleIntent | null;
  readonly syncState: EntitySyncState | undefined;
}

/** Расписания нет и намерения нет: экран предлагает «Назначить». */
export interface ScheduleEmptyState {
  readonly kind: 'empty';
}

/** Подтверждённое расписание: единственное, что можно показать как факт. */
export interface ScheduleReadyState {
  readonly kind: 'ready';
  readonly schedule: Schedule;
}

/** Намерение есть, подтверждения ещё нет: подтверждённое остаётся видимым. */
export interface ScheduleIntentPendingState {
  readonly kind: 'intent-pending';
  readonly confirmed: Schedule | null;
  readonly intent: ScheduleIntent;
}

/**
 * Конфликт команды расписания (AD-31).
 *
 * `currentVersion` — версия с сервера из сохранённого `MetadataConflict`; `null`
 * означает, что сохранённый конфликт не разобрался, и тогда резолюция не
 * предлагается (`resolvable: false` + причина), а не «повторяем вслепую».
 */
export interface ScheduleConflictState {
  readonly kind: 'conflict';
  readonly confirmed: Schedule | null;
  /** Команда, которую резолюция заменит новой против `currentVersion`. */
  readonly commandId: string;
  readonly currentVersion: number | null;
  readonly resolvable: boolean;
  readonly blockedReason: string | null;
}

/** Терминальный отказ команды расписания: `problem.code` как есть (AD-38). */
export interface ScheduleRejectedState {
  readonly kind: 'rejected';
  readonly confirmed: Schedule | null;
  readonly code: ProblemCodeValue | null;
}

/** Состояние расписания на экране. */
export type ScheduleState =
  | ScheduleEmptyState
  | ScheduleReadyState
  | ScheduleIntentPendingState
  | ScheduleConflictState
  | ScheduleRejectedState;

/** Причины, по которым действия с расписанием недоступны (AC3). */
export const SCHEDULE_ACTION_BLOCKS = {
  /** Заметки ещё нет в проекции: черновик не подтверждён. */
  draft: 'note-not-in-projection',
  /** Заметка в корзине: расписание удалённой заметки не редактируется. */
  deleted: 'note-tombstoned',
  /** Заметка вычищается: контента и расписания уже нет. */
  purging: 'note-purging',
  /** Состояние вне контракта: показываем как «недоступно», а не угадываем. */
  unknown: 'note-state-unknown',
} as const;

/** Причина недоступности действий. */
export type ScheduleActionBlock =
  (typeof SCHEDULE_ACTION_BLOCKS)[keyof typeof SCHEDULE_ACTION_BLOCKS];

/** Доступность действий с расписанием. */
export interface ScheduleAvailability {
  readonly canEdit: boolean;
  /** `null` — действия доступны. */
  readonly reason: ScheduleActionBlock | null;
}

/**
 * Доступны ли действия (AC3).
 *
 * Правило одно и то же для экрана и для движка: `PUT_SCHEDULE`/
 * `DELETE_SCHEDULE` требуют `READY`-заметку в проекции (E7-S3,
 * `SCHEDULE_NOTE_NOT_READY`). Экран не «пробует и показывает ошибку», а
 * показывает состояние — поэтому проверка выражена здесь, а не в JSX.
 */
export function scheduleAvailability(note: NoteScheduleNote | null): ScheduleAvailability {
  if (note === null) {
    return { canEdit: false, reason: SCHEDULE_ACTION_BLOCKS.draft };
  }

  if (note.lifecycle === 'READY') {
    return { canEdit: true, reason: null };
  }

  if (note.lifecycle === 'TOMBSTONED') {
    return { canEdit: false, reason: SCHEDULE_ACTION_BLOCKS.deleted };
  }

  if (note.lifecycle === 'PURGING') {
    return { canEdit: false, reason: SCHEDULE_ACTION_BLOCKS.purging };
  }

  // `PURGED` — клиентское терминальное состояние без строки в серверном enum
  // (AD-46), поэтому оно попадает сюда же: контента и расписания больше нет.
  return { canEdit: false, reason: SCHEDULE_ACTION_BLOCKS.purging };
}

/** Команда расписания: только её состояние синхронизации относится к экрану. */
function isScheduleSyncState(state: EntitySyncState | undefined): boolean {
  return state !== undefined && (state.type === 'PUT_SCHEDULE' || state.type === 'DELETE_SCHEDULE');
}

/**
 * Есть ли расхождение между намерением и подтверждённым значением (AC4).
 *
 * Удаление «в полёте» значимо только пока есть что удалять: если подтверждения
 * уже нет, показывать «не подтверждено» было бы не о чем. Для `PUT` сравниваются
 * `id`, `startDate`, `timezone` и `recurrence` поле в поле; порядок `weekdays`
 * значим, потому что клиент его не переставляет.
 */
function intentDiffersFromConfirmed(
  intent: ScheduleIntent,
  confirmed: Schedule | null,
): boolean {
  if (intent.type === 'DELETE_SCHEDULE') {
    return confirmed !== null;
  }

  if (intent.schedule === null) {
    return confirmed !== null;
  }

  return !sameScheduleValue(confirmed, intent.schedule);
}

/**
 * Решает состояние расписания по снимку (AC4).
 *
 * Порядок старшинства — часть контракта экрана:
 * 1. конфликт команды расписания (`PARKED`): он требует решения;
 * 2. терминальный отказ (`REJECTED`): «не сохранено» — факт, а не очередь;
 * 3. расхождение намерения с подтверждённым: «не подтверждено», подтверждённое
 *    видно рядом;
 * 4. подтверждённое расписание;
 * 5. ничего.
 *
 * Состояние синхронизации заметки по другой ветке (например `DELETE_NOTE`) на
 * этот экран не проецируется: у каждой ветки свой экран, и «заметка удаляется»
 * не делает расписание конфликтным.
 */
export function buildScheduleState(snapshot: NoteScheduleSnapshot): ScheduleState {
  const { confirmed, intent, syncState } = snapshot;

  if (isScheduleSyncState(syncState)) {
    if (syncState !== undefined && syncState.kind === 'conflict') {
      const conflict = syncState.conflict;
      const resolution = syncState.resolution;

      return {
        kind: 'conflict',
        confirmed,
        commandId: syncState.commandId,
        currentVersion: conflict === null ? null : conflict.currentVersion,
        resolvable: resolution.resolvable,
        blockedReason: resolution.resolvable ? null : resolution.reason,
      };
    }

    if (syncState !== undefined && syncState.kind === 'unsaved') {
      return { kind: 'rejected', confirmed, code: syncState.code };
    }
  }

  if (intent !== null && intentDiffersFromConfirmed(intent, confirmed)) {
    return { kind: 'intent-pending', confirmed, intent };
  }

  if (confirmed !== null) {
    return { kind: 'ready', schedule: confirmed };
  }

  return { kind: 'empty' };
}

/** Параметры чтения снимка. */
export interface ReadNoteScheduleOptions {
  /**
   * Коды отказов `REJECTED` из последнего прогона push (E7-S3/S6).
   *
   * Необязательны: без них экран честно показывает «не сохранено» без кода, а не
   * выдуманный код (AD-38).
   */
  readonly problemCodes?: ReadonlyMap<string, ProblemCodeValue>;
}

/**
 * Читает снимок расписания из локальной базы (AC4; AD-24).
 *
 * Четыре чтения, ни одного сетевого вызова и ни одной записи: экран обязан
 * открыться офлайн. `schedules` читает репозиторий (единственный путь к
 * проекции), намерение — движок E7-S3, состояние синхронизации — движок E6-S6.
 * Второго чтения `payload_json` здесь нет.
 */
export async function readNoteSchedule(
  driver: SqlDriver,
  noteId: string,
  options: ReadNoteScheduleOptions = {},
): Promise<NoteScheduleSnapshot> {
  const rows = await listByIds(driver, [noteId]);
  const row = rows[0];
  const note: NoteScheduleNote | null =
    row === undefined ? null : { lifecycle: row.lifecycle, version: row.version };

  // Чтения последовательные: у драйвера одно соединение, и параллельные запросы
  // на нём дали бы очередь, зависящую от реализации, а не снимок в известном
  // порядке. Сеть и запись здесь не участвуют (AD-24).
  const confirmed = await readScheduleByNote(driver, noteId);
  const intent = await readScheduleIntent(driver, noteId);
  const syncStates = await readEntitySyncStates(
    driver,
    options.problemCodes === undefined ? {} : { problemCodes: options.problemCodes },
  );

  return { note, confirmed, intent, syncState: syncStates.get(noteId) };
}

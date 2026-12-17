/**
 * Чистое ядро удаления, восстановления и очистки (E6-S8, AC3–AC6; AD-46).
 *
 * Рендерера в стеке нет, поэтому все решения корзины — «показывать ли
 * `purgeAfter`», «можно ли восстановить», «что значит `409`/`410`» — живут в
 * функциях без React. Здесь нет ни базы, ни сети, ни таймеров: своего retention-
 * окна у клиента нет, `purgeAfter` приходит изменением и только форматируется
 * (AD-46).
 */

import type { NoteProjection } from '@/entities/note';
import { COPY } from '@/shared/config';
import { openAppDatabase } from '@/shared/lib/storage';
import {
  classifyNoteCommandFailure,
  deleteNote,
  purgeNote,
  restoreNote,
  type NoteCommandFailureKind,
} from '@/shared/lib/sync';

/**
 * Подпись «удалить навсегда»: единственное явное действие очистки (AD-46).
 *
 * `testID` сюда не входит: разметка принадлежит странице (`pages/notes-list`), и
 * второй набор идентификаторов в срезе разошёлся бы с тем, что проверяет
 * статический страж (AC6).
 */
export const PURGE_ACTION_LABEL = COPY.notes.purgeAction;

/** Подпись «восстановить» для строки корзины. */
export const RESTORE_ACTION_LABEL = COPY.notes.restoreAction;

/** Текст «уже удаляется»: у `PURGING` действий нет (AC5). */
export const PURGING_ACTION_LABEL = COPY.notes.purgingAction;

/**
 * `purgeAfter` → дата в локали `en-US` (AC3, AC6).
 *
 * `null` — поля нет или он не разбирается: показывать «дата неизвестна» в
 * корзине значит обещать срок, которого сервер не называл. Пустой строки не
 * бывает — она была бы дырой в вёрстке.
 */
export function formatPurgeAfter(
  purgeAfter: string | null,
  formatDate: (iso: string) => string,
): string | null {
  if (purgeAfter === null || purgeAfter.trim() === '') return null;

  const instant = Date.parse(purgeAfter);

  if (!Number.isFinite(instant)) return null;

  // Форматтер приходит от страницы: `entities/note` — владелец формата даты
  // строки списка (AD-47), и второе форматирование разошлось бы с плейсхолдером.
  return COPY.notes.purgeUntil(formatDate(purgeAfter));
}

/**
 * Сколько полных суток осталось до `purgeAfter` (ceiling).
 *
 * `null` — срока нет или он битый. `0` — срок уже наступил или сегодня.
 * Счётчик, а не дата: в строке корзины рядом с бейджами читается быстрее.
 */
export function daysUntilPurge(
  purgeAfter: string | null,
  nowMs: number = Date.now(),
): number | null {
  if (purgeAfter === null || purgeAfter.trim() === '') return null;

  const instant = Date.parse(purgeAfter);

  if (!Number.isFinite(instant)) return null;

  const remainingMs = instant - nowMs;

  if (remainingMs <= 0) return 0;

  return Math.ceil(remainingMs / (24 * 60 * 60 * 1000));
}

/**
 * `purgeAfter` из `raw_json` строки (AC3).
 *
 * `TOMBSTONE` сливает `deletedAt`/`purgeAfter` в `raw_json`, не заводя колонок
 * (E6-S4). Испорченный JSON — `null`, а не исключение: строка списка не имеет
 * права уронить экран из-за одного поля.
 */
export function readPurgeAfter(rawJson: string): string | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (parsed === null || typeof parsed !== 'object') return null;

  const value = (parsed as { readonly purgeAfter?: unknown }).purgeAfter;

  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Что показывает строка корзины (AC3, AC6). */
export interface TrashItemView {
  /** Заметка строки. */
  readonly noteId: string;
  /** Подпись срока очистки; `null` — сервер его не называл. */
  readonly purgeAfterLabel: string | null;
  /** Суток до безвозвратного удаления; `null` — срока нет. */
  readonly purgeDaysLeft: number | null;
  /** Восстановление доступно только у `TOMBSTONED` (AC4, AC5). */
  readonly canRestore: boolean;
  /** Явное «удалить навсегда» — только у `TOMBSTONED` (AD-46). */
  readonly canPurge: boolean;
  /** Подпись действия: «Восстановить», «Удаляется» или пусто. */
  readonly actionLabel: string;
}

/**
 * Собирает вид строки корзины из проекции (AC3, AC5, AC6).
 *
 * `purgeAfter` показывается только у `TOMBSTONED`: у `PURGING`/`PURGED` контента
 * уже нет, и срок восстановления был бы ложью. `PURGED` восстанавливать нельзя —
 * это терминальное клиентское состояние (AD-46).
 */
export function trashItemView(
  note: NoteProjection,
  formatDate: (iso: string) => string,
): TrashItemView {
  if (note.lifecycle !== 'TOMBSTONED') {
    return {
      noteId: note.id,
      purgeAfterLabel: null,
      purgeDaysLeft: null,
      canRestore: false,
      canPurge: false,
      actionLabel: note.lifecycle === 'PURGING' ? PURGING_ACTION_LABEL : '',
    };
  }

  const purgeAfter = readPurgeAfter(note.rawJson);

  return {
    noteId: note.id,
    purgeAfterLabel: formatPurgeAfter(purgeAfter, formatDate),
    purgeDaysLeft: daysUntilPurge(purgeAfter),
    canRestore: true,
    canPurge: true,
    actionLabel: RESTORE_ACTION_LABEL,
  };
}

/** Типизированный ответ на действие с заметкой (AC4). */
export interface NoteLifecycleFailure {
  readonly kind: NoteCommandFailureKind;
  /** Готовая подпись; пустой не бывает. */
  readonly text: string;
  /** Нужно ли обновить версию из pull и повторить действие пользователем. */
  readonly refreshVersion: boolean;
}

/**
 * `409`/`410` в терминах экрана (AC4; AD-31, AD-38).
 *
 * `conflict` — версия разошлась: строка обновляется из pull, действие повторяет
 * пользователь (никакого автоматического цикла). `gone` — сервер очистил
 * заметку: локальная очистка с маркером `PURGED`. Неизвестный код — честное
 * «не удалось», без выдуманного значения (AD-38).
 */
export function describeLifecycleFailure(code: string | null): NoteLifecycleFailure {
  switch (classifyNoteCommandFailure(code)) {
    case 'conflict':
      return {
        kind: 'conflict',
        text: COPY.notes.noteChangedOnServer,
        refreshVersion: true,
      };
    case 'gone':
      return {
        kind: 'gone',
        text: COPY.notes.noteDeletedOnServer,
        refreshVersion: false,
      };
    case 'busy':
      return {
        kind: 'busy',
        text: COPY.notes.deleteBlockedByEditing,
        refreshVersion: false,
      };
    case 'unsupported':
      return {
        kind: 'unsupported',
        text:
          code === null
            ? COPY.notes.actionFailed
            : COPY.notes.actionFailedWithCode(code),
        refreshVersion: false,
      };
  }
}

/**
 * Действия над заметкой через движок (AC3–AC5).
 *
 * Живут в срезе действия, а не в странице: только `features/*` инициируют
 * создание/удаление (AC6, AD-50). Каждое действие — одна дверь к `sync/notes`;
 * второго пути к outbox у экрана нет.
 */
export async function deleteNoteAction(
  noteId: string,
  baseVersion?: number,
): Promise<{ readonly commandId: string | null }> {
  const db = await openAppDatabase();
  const command = await deleteNote(db.driver, {
    noteId,
    ...(baseVersion === undefined ? {} : { baseVersion }),
  });

  return { commandId: command?.commandId ?? null };
}

export async function restoreNoteAction(noteId: string): Promise<{ readonly commandId: string | null }> {
  const db = await openAppDatabase();
  const command = await restoreNote(db.driver, { noteId });

  return { commandId: command?.commandId ?? null };
}

/**
 * Явное «удалить навсегда» (AC5; AD-46).
 *
 * Единственная пользовательская очистка: серверного сигнала здесь нет, но
 * действие явное, поэтому AD-46 его разрешает. Своего таймера оно не заводит.
 */
export async function purgeNoteAction(noteId: string): Promise<boolean> {
  const db = await openAppDatabase();

  return purgeNote(db.driver, noteId);
}

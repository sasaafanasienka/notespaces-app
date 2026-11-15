/**
 * «Что уйдёт»: значение расписания из проверенной формы (E7-S5, AC3; AD-14,
 * AD-29, AD-40).
 *
 * Смысл модуля — ровно один: из `ScheduleFormValue` (то, что принял валидатор) и
 * подтверждённого расписания собрать `PutScheduleValue` контракта. Ни одного
 * вычисления здесь нет: `startDate` — та же строка `YYYY-MM-DD`, `recurrence` —
 * тот же объект формы (или `null` у одноразового), `id` — новый ULID при создании
 * и подтверждённый при замене (контракт: «must equal current immutable schedule
 * ID on replacement»).
 *
 * Чего здесь нет и почему:
 * - **байтов и сериализации.** `PutScheduleValue` — форма входа движка E7-S3;
 *   канонический JSON и `commandId` собирает `outbox`, и второй сериализатор
 *   разошёлся бы с первым (AD-29);
 * - **`baseSchedule`.** Его берёт движок из проекции на момент постановки, а не
 *   экран: версия и подтверждённое значение — не то, что помнит открытый экран
 *   (AD-21);
 * - **дат повторения и occurrence id.** Ни одной (AD-14).
 */

import type { Recurrence, Schedule, ScheduleValue } from '@/shared/api';
import { createUlid } from '@/shared/lib/core';

import type { ScheduleFormValue } from './recurrenceForm';

/**
 * Источник `id` создаваемого расписания.
 *
 * Инъектируется, потому что тест обязан быть детерминированным: ULID в
 * утверждении был бы неповторяемым, а проверяется не значение, а форма и факт
 * «новый идентификатор ровно один».
 */
export type ScheduleIdSource = () => string;

/** Параметры сборки значения расписания. */
export interface BuildScheduleValueInput {
  /** Значение, принятое валидатором формы. */
  readonly value: ScheduleFormValue;
  /** Подтверждённое расписание заметки; `null` — расписания ещё нет. */
  readonly confirmed: Schedule | null;
  /** Источник нового ULID; по умолчанию общий генератор приложения. */
  readonly createId?: ScheduleIdSource;
}

/**
 * Собирает `PutScheduleValue` из формы (AC3).
 *
 * `recurrence` уходит ровно тем, что приняла форма: `null` у одноразового,
 * объект — у повторяющегося. Ничего не достраивается и не «упрощается»: пустой
 * `weekdays` не появляется, `end` не заменяется на `null`.
 */
export function buildScheduleValue(input: BuildScheduleValueInput): ScheduleValue {
  const createId = input.createId ?? createUlid;
  const id = input.confirmed === null ? createId() : input.confirmed.id;

  return {
    id,
    startDate: input.value.startDate,
    timezone: input.value.timezone,
    recurrence: input.value.recurrence,
  };
}

/** `true`, если правило повторения совпадает поле в поле (без вычисления дат). */
export function sameRecurrence(
  left: Recurrence | null | undefined,
  right: Recurrence | null | undefined,
): boolean {
  const a = left ?? null;
  const b = right ?? null;

  if (a === null || b === null) {
    return a === b;
  }

  if (a.frequency !== b.frequency || a.interval !== b.interval) {
    return false;
  }

  const leftDays = a.weekdays ?? [];
  const rightDays = b.weekdays ?? [];

  if (leftDays.length !== rightDays.length) {
    return false;
  }

  for (let index = 0; index < leftDays.length; index += 1) {
    // Порядок значим: клиент его не переставляет, а два разных порядка —
    // разные значения формы, которые сервер вправе прочитать как есть.
    if (leftDays[index] !== rightDays[index]) {
      return false;
    }
  }

  const leftEnd = a.end ?? null;
  const rightEnd = b.end ?? null;

  if (leftEnd === null || rightEnd === null) {
    return leftEnd === rightEnd;
  }

  const leftUntil = 'untilDate' in leftEnd ? leftEnd.untilDate : null;
  const rightUntil = 'untilDate' in rightEnd ? rightEnd.untilDate : null;

  if (leftUntil !== null || rightUntil !== null) {
    return leftUntil === rightUntil;
  }

  return 'count' in leftEnd && 'count' in rightEnd && leftEnd.count === rightEnd.count;
}

/** `true`, если подтверждённое расписание уже отражает это значение. */
export function sameScheduleValue(
  confirmed: Schedule | null,
  value: ScheduleValue,
): boolean {
  if (confirmed === null) {
    return false;
  }

  return (
    confirmed.id === value.id &&
    confirmed.startDate === value.startDate &&
    confirmed.timezone === value.timezone &&
    sameRecurrence(confirmed.recurrence, value.recurrence)
  );
}

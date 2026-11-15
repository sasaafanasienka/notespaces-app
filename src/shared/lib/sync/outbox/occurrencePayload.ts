/**
 * Чтение сохранённой команды occurrence (E7-S4, AC3; AD-29, AD-38, AD-39).
 *
 * Зачем отдельный разбор. `payload_json` — единственный носитель намерения, и
 * двум потребителям нужны его поля: резолюции конфликта (`conflicts.ts`) — прежние
 * `base`/`changes`, чтобы поставить **новую** команду против `currentVersion`, и
 * экрану (`readOccurrenceIntent`) — состояние, которое пользователь выбрал. Оба
 * читают сохранённую строку, а не пересобирают команду: правки payload не
 * существует, поэтому и разбор один.
 *
 * Чего здесь нет:
 * - **нормализации.** Возвращаются ровно те значения, что лежат в строке: карта
 *   overlay — та же карта, `status` — та же строка; клиент не пополняет её
 *   отсутствующими пунктами (это делает модель overlay из документа, не разбор);
 * - **доверия к форме.** Строку могла испортить чужая миграция или прямой SQL;
 *   отсутствующее обязательное поле — типизированный `OUTBOX_INVALID_COMMAND`
 *   (AD-38), а не «примерно та команда». Сообщение называет поле, но не значение
 *   (AD-39): ни карты overlay, ни `status` в тексте ошибки нет.
 *
 * Форма `OccurrenceMutableFields` проверяется здесь одним предикатом
 * (`isOccurrenceMutableFields`), и его же зовёт движок перед постановкой: правило
 * `minProperties: 1` и enum `status` объявлены один раз, а коды отказа у очереди и
 * у движка свои (`OUTBOX_INVALID_COMMAND` — строка испорчена,
 * `OCCURRENCE_INVALID_CHANGES` — значение с экрана вне формы).
 */

import { ULID_PATTERN } from '../../core/ulid';
import {
  OUTBOX_ERROR_CODES,
  OutboxError,
  type OccurrenceMutableFields,
} from './types';

/** Разобранный `PATCH_OCCURRENCE` в объёме, который нужен потребителям. */
export interface ParsedPatchOccurrenceCommand {
  readonly occurrenceId: string;
  readonly baseVersion: number;
  readonly base: OccurrenceMutableFields;
  readonly changes: OccurrenceMutableFields;
}

/** Статусы occurrence по контракту: только `ACTIVE` и `SKIPPED`. */
export const OCCURRENCE_STATUSES = ['ACTIVE', 'SKIPPED'] as const;

/** Поля, которые контракт разрешает менять (`additionalProperties: false`). */
export const OCCURRENCE_MUTABLE_FIELDS = ['status', 'checklistState'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Форма `OccurrenceMutableFields` контракта: непустой объект, только `status` и
 * `checklistState`, `status` из enum, карта overlay — `ULID → boolean`.
 *
 * Пустая карта overlay (`{}`) допустима: это «ни один пункт не отмечен», а не
 * отсутствие поля. `minProperties: 1` относится к самому объекту изменяемых полей,
 * и он проверяется здесь же.
 */
export function isOccurrenceMutableFields(
  value: unknown,
): value is OccurrenceMutableFields {
  if (!isRecord(value)) {
    return false;
  }

  const keys = Object.keys(value);

  if (keys.length === 0) {
    return false;
  }

  for (const key of keys) {
    if (!(OCCURRENCE_MUTABLE_FIELDS as readonly string[]).includes(key)) {
      return false;
    }
  }

  if ('status' in value) {
    const status = value['status'];

    if (typeof status !== 'string' || !(OCCURRENCE_STATUSES as readonly string[]).includes(status)) {
      return false;
    }
  }

  if ('checklistState' in value) {
    const overlay = value['checklistState'];

    if (!isRecord(overlay)) {
      return false;
    }

    for (const [itemId, checked] of Object.entries(overlay)) {
      if (!ULID_PATTERN.test(itemId) || typeof checked !== 'boolean') {
        return false;
      }
    }
  }

  return true;
}

/** Отказ разбора: имя поля без значения (AD-39). */
function invalid(field: string): never {
  throw new OutboxError(
    OUTBOX_ERROR_CODES.invalidCommand,
    `Stored occurrence command has no valid ${field}`,
  );
}

/** Непустая строка: идентификатор без проверки формы — форма проверена при записи. */
function readString(record: Record<string, unknown>, field: string): string {
  const value = record[field];

  if (typeof value !== 'string' || value === '') {
    invalid(field);
  }

  return value;
}

/** Целое ≥ 1: версии в контракте начинаются с единицы. */
function readVersion(record: Record<string, unknown>, field: string): number {
  const value = record[field];

  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    invalid(field);
  }

  return value;
}

/**
 * Разбирает `PATCH_OCCURRENCE` из `payload_json`.
 *
 * `null` — строка не является командой occurrence вовсе (другой `type`):
 * вызывающий сам решает, отказ это или «не наше». Испорченная команда —
 * типизированный отказ, а не `null`: иначе она выглядела бы как отсутствие
 * намерения.
 */
export function parseOccurrenceCommand(
  payloadJson: string,
): ParsedPatchOccurrenceCommand | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(payloadJson);
  } catch {
    invalid('payload');
  }

  if (!isRecord(parsed)) {
    invalid('payload');
  }

  if (parsed['type'] !== 'PATCH_OCCURRENCE') {
    return null;
  }

  const base = parsed['base'];
  const changes = parsed['changes'];

  if (!isOccurrenceMutableFields(base)) {
    invalid('base');
  }

  if (!isOccurrenceMutableFields(changes)) {
    invalid('changes');
  }

  return {
    occurrenceId: readString(parsed, 'occurrenceId'),
    baseVersion: readVersion(parsed, 'baseVersion'),
    base,
    changes,
  };
}

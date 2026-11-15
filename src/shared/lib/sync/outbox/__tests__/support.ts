/**
 * Общие фикстуры тестов очереди (E6-S2).
 *
 * Здесь только то, что должно быть одинаковым во всех пяти файлах: детерминированный
 * источник `commandId` (иначе ожидания не побайтовые), входы трёх команд и чтение
 * сырых строк. Ни одного утверждения — тесты остаются в своих файлах.
 *
 * Детерминированный ULID: фиксированное «сейчас» и фиксированные случайные байты.
 * Генератор монотонен внутри одной миллисекунды, поэтому последовательные вызовы
 * дают разные идентификаторы — как в приложении, только предсказуемые.
 */

import type { Db } from '../../../storage';
import { createUlidGenerator } from '../../../core/ulid';
import type {
  CreateNoteEnqueueInput,
  DeleteNoteEnqueueInput,
  DeleteScheduleEnqueueInput,
  PatchOccurrenceEnqueueInput,
  PutScheduleEnqueueInput,
  PutScheduleValue,
  RestoreNoteEnqueueInput,
} from '../types';

/** Workspace теста: ULID-подобная строка, чтобы фикстура была похожа на контракт. */
export const TEST_WORKSPACE_ID = '01JWORKSPACE0000000000000A';

/** «Сейчас» для генератора идентификаторов: любое фиксированное число. */
const FIXED_NOW = 1_760_000_000_000;

/** Байт, которым заполняется случайная часть: важно, что он фиксирован. */
const FIXED_RANDOM_BYTE = 0x2a;

/**
 * Сдвиг «часов» на каждый запрошенный генератор.
 *
 * Без него два вызова `commandIds()` в одном тесте вернули бы один и тот же
 * ULID: у каждого генератора своё состояние монотонности, а «сейчас» и случайные
 * байты фиксированы. Сдвиг на миллисекунду делает идентификаторы разными и
 * сохраняет их порядок — как в приложении, только предсказуемо.
 */
let clockOffset = 0;

/** Детерминированный источник `commandId` для одного теста. */
export function commandIds(): () => string {
  clockOffset += 1;

  return createUlidGenerator({
    now: () => FIXED_NOW + clockOffset,
    randomBytes: (target) => {
      target.fill(FIXED_RANDOM_BYTE);
    },
  });
}

/** Вход `CREATE_NOTE`: workspace плюс полный `CreateNoteRequest`. */
export function createNoteInput(noteId: string, workspaceId: string = TEST_WORKSPACE_ID): CreateNoteEnqueueInput {
  return {
    type: 'CREATE_NOTE',
    workspaceId,
    note: { id: noteId, type: 'TEXT', contentSchemaVersion: 1 },
  };
}

/** Вход `DELETE_NOTE` с версией по умолчанию. */
export function deleteNoteInput(noteId: string, baseVersion = 1): DeleteNoteEnqueueInput {
  return { type: 'DELETE_NOTE', noteId, baseVersion };
}

/** Вход `RESTORE_NOTE` с версией по умолчанию. */
export function restoreNoteInput(noteId: string, baseVersion = 1): RestoreNoteEnqueueInput {
  return { type: 'RESTORE_NOTE', noteId, baseVersion };
}

/** ULID расписания из примера контракта: форма проверяется движком E7-S3. */
export const TEST_SCHEDULE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

/** Второй ULID расписания: замена и совпадение id проверяются отдельно. */
export const TEST_SCHEDULE_ID_2 = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';

/** `PutScheduleValue` теста: форма контракта, без вычислений дат (AD-14). */
export function scheduleValue(overrides: Partial<PutScheduleValue> = {}): PutScheduleValue {
  return {
    id: TEST_SCHEDULE_ID,
    startDate: '2026-11-14',
    timezone: 'Europe/Warsaw',
    ...overrides,
  };
}

/** Вход `PUT_SCHEDULE`: создание (`baseSchedule: null`) или замена. */
export function putScheduleInput(
  noteId: string,
  overrides: Partial<Omit<PutScheduleEnqueueInput, 'type' | 'noteId'>> = {},
): PutScheduleEnqueueInput {
  return {
    type: 'PUT_SCHEDULE',
    noteId,
    noteBaseVersion: 1,
    baseSchedule: null,
    schedule: scheduleValue(),
    ...overrides,
  };
}

/** Вход `DELETE_SCHEDULE` с версией по умолчанию. */
export function deleteScheduleInput(
  noteId: string,
  noteBaseVersion = 1,
): DeleteScheduleEnqueueInput {
  return { type: 'DELETE_SCHEDULE', noteId, noteBaseVersion };
}

/** ULID пункта чек-листа из фикстуры `yjsSchema` (E7-S4). */
export const TEST_CHECKLIST_ITEM_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

/** Второй ULID пункта: «остальные ключи карты» проверяются на нём. */
export const TEST_CHECKLIST_ITEM_ID_2 = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';

/** Серверный идентификатор occurrence из фикстуры: формула живёт только тут. */
export const TEST_OCCURRENCE_ID = `occ:v1:${TEST_SCHEDULE_ID}:1:2026-11-14`;

/**
 * Вход `PATCH_OCCURRENCE` (E7-S4, AC1).
 *
 * По умолчанию — смена статуса: `base`/`changes` уже формы контракта, поэтому
 * тесты очереди и резолюции не собирают `OccurrenceMutableFields` руками.
 */
export function patchOccurrenceInput(
  occurrenceId: string,
  overrides: Partial<Omit<PatchOccurrenceEnqueueInput, 'type' | 'occurrenceId'>> = {},
): PatchOccurrenceEnqueueInput {
  return {
    type: 'PATCH_OCCURRENCE',
    occurrenceId,
    baseVersion: 1,
    base: { status: 'ACTIVE' },
    changes: { status: 'SKIPPED' },
    ...overrides,
  };
}

/** Сырая строка очереди: ровно колонки миграции v4. */
export interface RawOutboxRow {
  readonly rowid: number;
  readonly command_id: string;
  readonly entity_id: string;
  readonly type: string;
  readonly payload_json: string;
  readonly state: string;
  readonly attempts: number;
  readonly conflict_json: string | null;
}

/** Все строки очереди в порядке `rowid` — для проверок «база не изменилась». */
export async function readRows(db: Db): Promise<readonly RawOutboxRow[]> {
  return db.driver.getAll<RawOutboxRow>(
    `SELECT rowid, command_id, entity_id, type, payload_json, state, attempts, conflict_json
     FROM outbox ORDER BY rowid ASC`,
  );
}

/** Число строк очереди. */
export async function countRows(db: Db): Promise<number> {
  const rows = await db.driver.getAll<{ total: number }>('SELECT COUNT(*) AS total FROM outbox');

  return rows[0]?.total ?? 0;
}

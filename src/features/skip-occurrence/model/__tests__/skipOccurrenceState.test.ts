/**
 * Действие «пропустить/вернуть дату» (E7-S7, AC1, AC2; AD-14, AD-24, AD-31,
 * AD-38, AD-46, AD-49).
 *
 * Что доказывается без рендера:
 * - чистое решение строки: подтверждённый `SKIPPED`, неподтверждённое намерение,
 *   конфликт с резолюцией, отказ с `problem.code` и `gone` для `410`;
 * - на настоящей SQLite: нажатие ставит ровно одну `PATCH_OCCURRENCE` с
 *   `baseVersion` из `occurrences.version`, `base` — то, что клиент видел, и
 *   `changes.status`; строка проекции при этом **не** меняется (AD-24), Yjs не
 *   участвует, а повторное нажатие заменяет неотправленную команду, а не плодит
 *   вторую.
 *
 * В утверждениях нет текста пунктов и карты overlay: только идентификаторы,
 * состояния, версии и коды (AD-39).
 */

import { afterEach, describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';
import type { OccurrenceRecord } from '@/shared/lib/storage';
import type { EntitySyncState } from '@/shared/lib/sync';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  describeSkipProblemCode,
  SKIP_OCCURRENCE_TARGETS,
  SKIP_OCCURRENCE_TEXTS,
  skipOccurrenceAction,
  skipOccurrenceState,
  type SkipOccurrenceInput,
} from '../skipOccurrenceState';

const SCHEDULE_ID = '01JSCHEDULE00000000000000A';
const NOTE_ID = '01JNOTE-OCCURRENCE';
const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const OCCURRENCE_ID = `occ:v1:${SCHEDULE_ID}:1:2026-11-14`;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

/** Строка проекции: её читает движок и никто больше. */
function occurrenceRow(overrides: Partial<OccurrenceRecord> = {}): OccurrenceRecord {
  return {
    id: OCCURRENCE_ID,
    noteId: NOTE_ID,
    scheduleId: SCHEDULE_ID,
    noteType: 'CHECKLIST',
    scheduleKind: 'RECURRING',
    localDate: '2026-11-14',
    status: 'ACTIVE',
    checklistState: {},
    version: 3,
    ...overrides,
  };
}

function input(overrides: Partial<SkipOccurrenceInput> = {}): SkipOccurrenceInput {
  return {
    status: 'ACTIVE',
    intentStatus: null,
    syncKind: 'idle',
    syncCode: null,
    conflictResolvable: false,
    conflictCurrentVersion: null,
    ...overrides,
  };
}

/** Минимальный снимок конфликта: для решения строки нужна только резолюция. */
function conflictState(resolvable: boolean): EntitySyncState {
  return {
    kind: 'conflict',
    entityId: OCCURRENCE_ID,
    commandId: '01JCOMMAND000000000000000A',
    type: 'PATCH_OCCURRENCE',
    conflict: resolvable
      ? {
          entityId: OCCURRENCE_ID,
          currentVersion: 7,
          fields: [{ path: 'status', base: 'ACTIVE', local: 'SKIPPED', remote: 'ACTIVE' }],
        }
      : null,
    resolution: resolvable ? { resolvable: true } : { resolvable: false, reason: 'NOT_PARKED' },
  };
}

describe('подтверждённый статус (AC1)', () => {
  it('на ACTIVE предлагает «Пропустить» и ставит SKIPPED', () => {
    const view = skipOccurrenceState(input());

    expect(view.status).toBe('idle');
    expect(view.skipped).toBe(false);
    expect(view.showSkip).toBe(true);
    expect(view.showRestore).toBe(false);
    expect(view.target).toBe(SKIP_OCCURRENCE_TARGETS.skip);
    expect(view.actionLabel).toBe(SKIP_OCCURRENCE_TEXTS.skip);
    expect(view.canAct).toBe(true);
    expect(view.showUnsaved).toBe(false);
  });

  it('на SKIPPED оставляет строку и предлагает «Вернуть»', () => {
    const view = skipOccurrenceState(input({ status: 'SKIPPED' }));

    expect(view.status).toBe('idle');
    expect(view.skipped).toBe(true);
    expect(view.showSkip).toBe(false);
    expect(view.showRestore).toBe(true);
    expect(view.target).toBe(SKIP_OCCURRENCE_TARGETS.restore);
    expect(view.actionLabel).toBe(SKIP_OCCURRENCE_TEXTS.restore);
  });

  it('показывает значение вне контракта как есть и не даёт действия (AD-38)', () => {
    const view = skipOccurrenceState(input({ status: 'POSTPONED' }));

    expect(view.canAct).toBe(false);
    expect(view.showSkip).toBe(false);
    expect(view.showRestore).toBe(false);
    expect(view.target).toBeNull();
    expect(view.statusText).toContain('POSTPONED');
  });
});

describe('намерение отдельно от проекции (AC1)', () => {
  it('неподтверждённый пропуск виден пометкой, а статус остаётся прежним', () => {
    const view = skipOccurrenceState(input({ status: 'ACTIVE', intentStatus: 'SKIPPED' }));

    expect(view.status).toBe('pending');
    expect(view.showUnsaved).toBe(true);
    expect(view.statusText).toBe(SKIP_OCCURRENCE_TEXTS.unsavedSkip);
    // Проекция всё ещё ACTIVE: строка не выдаёт намерение за факт.
    expect(view.skipped).toBe(false);
    // Действие называется по намерению: нажатие вернёт дату (замена команды).
    expect(view.showRestore).toBe(true);
    expect(view.target).toBe(SKIP_OCCURRENCE_TARGETS.restore);
  });

  it('неподтверждённый возврат предлагает «Пропустить»', () => {
    const view = skipOccurrenceState(input({ status: 'SKIPPED', intentStatus: 'ACTIVE' }));

    expect(view.status).toBe('pending');
    expect(view.showUnsaved).toBe(true);
    expect(view.skipped).toBe(true);
    expect(view.showSkip).toBe(true);
    expect(view.target).toBe(SKIP_OCCURRENCE_TARGETS.skip);
  });
});

describe('типизированные отказы (AC2; AD-31, AD-38, AD-46)', () => {
  it('конфликт показывает резолюцию и не даёт действий строки', () => {
    const view = skipOccurrenceState(
      input({
        syncKind: 'conflict',
        conflictResolvable: true,
        conflictCurrentVersion: 7,
      }),
    );

    expect(view.status).toBe('conflict');
    expect(view.showResolve).toBe(true);
    expect(view.canAct).toBe(false);
    expect(view.showSkip).toBe(false);
    expect(view.showRestore).toBe(false);
    expect(view.statusText).toBe(SKIP_OCCURRENCE_TEXTS.conflict);
    expect(view.conflictVersion).toBe(7);
    expect(view.skipped).toBe(false);
  });

  it('неразобранный конфликт объясняет, почему резолюция недоступна', () => {
    const view = skipOccurrenceState(
      input({ syncKind: 'conflict', conflictResolvable: false }),
    );

    expect(view.showResolve).toBe(false);
    expect(view.statusText).toBe(SKIP_OCCURRENCE_TEXTS.conflictBlocked);
    expect(view.conflictVersion).toBeNull();
  });

  it('422 даёт состояние rejected и код как есть, не запирая действие', () => {
    const view = skipOccurrenceState(
      input({ syncKind: 'unsaved', syncCode: 'VALIDATION_FAILED' }),
    );

    expect(view.status).toBe('rejected');
    expect(view.problemCode).toBe('VALIDATION_FAILED');
    expect(view.statusText).toContain(COPY.schedule.rejectedValidation);
    // Новый жест после терминального отказа — новое намерение, а не ретрай.
    expect(view.canAct).toBe(true);
    expect(view.showSkip).toBe(true);
  });

  it('неизвестный код не подменяется известным (AD-38)', () => {
    const view = skipOccurrenceState(
      input({ syncKind: 'unsaved', syncCode: 'UNSUPPORTED' }),
    );

    expect(view.problemCode).toBe('UNSUPPORTED');
    expect(view.statusText).toContain('UNSUPPORTED');
  });

  it('410 даёт недоступную строку без действий и без таймера (AD-46)', () => {
    const view = skipOccurrenceState(input({ syncKind: 'unsaved', syncCode: 'GONE' }));

    expect(view.status).toBe('gone');
    expect(view.unavailable).toBe(true);
    expect(view.canAct).toBe(false);
    expect(view.showSkip).toBe(false);
    expect(view.showRestore).toBe(false);
    expect(view.statusText).toBe(SKIP_OCCURRENCE_TEXTS.gone);
  });

  it('describeSkipProblemCode переводит известные коды и не трогает неизвестные', () => {
    expect(describeSkipProblemCode(null)).toBe(SKIP_OCCURRENCE_TEXTS.rejectedWithoutCode);
    expect(describeSkipProblemCode('GONE')).toBe(SKIP_OCCURRENCE_TEXTS.gone);
    expect(describeSkipProblemCode('VALIDATION_FAILED')).toContain(
      COPY.schedule.rejectedValidation,
    );
    expect(describeSkipProblemCode('SERVICE_UNAVAILABLE')).toContain('SERVICE_UNAVAILABLE');
  });

  it('конфликт приходит из публичного снимка E6-S6, а не из строки outbox', () => {
    const sync = conflictState(true);

    expect(sync.kind).toBe('conflict');
    expect(
      skipOccurrenceState(
        input({
          syncKind: 'conflict',
          conflictResolvable: sync.kind === 'conflict' && sync.resolution.resolvable,
          conflictCurrentVersion:
            sync.kind === 'conflict' ? (sync.conflict?.currentVersion ?? null) : null,
        }),
      ).status,
    ).toBe('conflict');
  });
});

describe('команда на настоящей SQLite (AC1, AC2; AD-24, AD-29, AD-49)', () => {
  async function openDatabase(): Promise<Db> {
    db = await openTestDatabase();

    return db;
  }

  /** Опции действия: тест отдаёт свою временную базу вместо синглтона. */
  function options(database: Db) {
    return { openDatabase: async () => ({ driver: database.driver }) };
  }

  async function insertNote(database: Db): Promise<void> {
    await database.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        NOTE_ID,
        WORKSPACE_ID,
        null,
        'CHECKLIST',
        'READY',
        1,
        1,
        JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        '2026-11-15T00:00:00.000Z',
      ],
    );
  }

  async function insertOccurrence(database: Db, row: OccurrenceRecord): Promise<void> {
    await database.driver.run(
      `INSERT INTO occurrences (
         id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.noteId,
        row.scheduleId,
        row.noteType,
        row.scheduleKind,
        row.localDate,
        row.status,
        row.checklistState === undefined ? null : JSON.stringify(row.checklistState),
        row.version,
      ],
    );
  }

  async function outboxRows(database: Db) {
    return database.driver.getAll<{
      readonly command_id: string;
      readonly entity_id: string;
      readonly type: string;
      readonly payload_json: string;
      readonly state: string;
    }>(
      `SELECT command_id, entity_id, type, payload_json, state FROM outbox ORDER BY rowid ASC`,
    );
  }

  async function projectionRow(database: Db) {
    const rows = await database.driver.getAll<{ readonly status: string; readonly version: number }>(
      'SELECT status, version FROM occurrences WHERE id = ?',
      [OCCURRENCE_ID],
    );

    return rows[0];
  }

  async function countRows(database: Db, table: string): Promise<number> {
    const rows = await database.driver.getAll<{ readonly total: number }>(
      `SELECT COUNT(*) AS total FROM ${table}`,
    );

    return rows[0]?.total ?? 0;
  }

  it('ставит одну команду с версией occurrence и не меняет проекцию', async () => {
    const database = await openDatabase();

    await insertNote(database);
    await insertOccurrence(database, occurrenceRow());

    const result = await skipOccurrenceAction(
      OCCURRENCE_ID,
      SKIP_OCCURRENCE_TARGETS.skip,
      options(database),
    );

    expect(result.commandId).not.toBeNull();

    const rows = await outboxRows(database);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.type).toBe('PATCH_OCCURRENCE');
    expect(rows[0]?.entity_id).toBe(OCCURRENCE_ID);

    const payload = JSON.parse(rows[0]?.payload_json ?? '{}') as {
      readonly occurrenceId: string;
      readonly baseVersion: number;
      readonly base: { readonly status?: string };
      readonly changes: { readonly status?: string };
    };

    expect(payload.occurrenceId).toBe(OCCURRENCE_ID);
    // baseVersion — версия occurrence, а не заметки (AD-49).
    expect(payload.baseVersion).toBe(3);
    expect(payload.base.status).toBe('ACTIVE');
    expect(payload.changes.status).toBe('SKIPPED');

    // Проекция — подтверждённое: до OCCURRENCE_UPSERT строка не изменилась.
    expect(await projectionRow(database)).toEqual({ status: 'ACTIVE', version: 3 });
    // И ни одного байта контента: пропуск даты — не правка документа (AD-27).
    expect(await countRows(database, 'yjs_updates')).toBe(0);
  });

  it('повторное нажатие заменяет неотправленную команду, а не плодит вторую', async () => {
    const database = await openDatabase();

    await insertNote(database);
    await insertOccurrence(database, occurrenceRow());

    await skipOccurrenceAction(OCCURRENCE_ID, SKIP_OCCURRENCE_TARGETS.skip, options(database));
    const restored = await skipOccurrenceAction(
      OCCURRENCE_ID,
      SKIP_OCCURRENCE_TARGETS.restore,
      options(database),
    );

    expect(restored.commandId).not.toBeNull();

    const rows = await outboxRows(database);

    expect(rows).toHaveLength(1);
    expect(
      (JSON.parse(rows[0]?.payload_json ?? '{}') as { readonly changes: { status?: string } })
        .changes.status,
    ).toBe('ACTIVE');
  });

  it('то же действие по уже поставленной команде не создаёт новую', async () => {
    const database = await openDatabase();

    await insertNote(database);
    await insertOccurrence(database, occurrenceRow());

    await skipOccurrenceAction(OCCURRENCE_ID, SKIP_OCCURRENCE_TARGETS.skip, options(database));
    const second = await skipOccurrenceAction(
      OCCURRENCE_ID,
      SKIP_OCCURRENCE_TARGETS.skip,
      options(database),
    );

    // `null` — «менять нечего», а не «сохранено»: no-op команда против той же
    // версии не ставится.
    expect(second.commandId).toBeNull();
    expect(await outboxRows(database)).toHaveLength(1);
  });

  it('отказ «строки ещё нет» не ставит команду и не трогает проекцию', async () => {
    const database = await openDatabase();

    await insertNote(database);

    await expect(
      skipOccurrenceAction(OCCURRENCE_ID, SKIP_OCCURRENCE_TARGETS.skip, options(database)),
    ).rejects.toMatchObject({ code: 'OCCURRENCE_NOT_PROJECTED' });

    expect(await outboxRows(database)).toEqual([]);
  });
});

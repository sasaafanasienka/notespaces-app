/**
 * Команды occurrence (E7-S4, AC1–AC6; AD-14, AD-20, AD-21, AD-24, AD-29,
 * AD-31, AD-39, AD-49).
 *
 * Что доказывается на настоящей SQLite и `FakeTransport` (без сети, NFR2):
 * - `PATCH_OCCURRENCE` собирается движком из проекции: `entity_id = occurrenceId`,
 *   `baseVersion = occurrences.version`, `base` — то, что клиент видел, `changes` —
 *   новые значения; байты сериализуются один раз и не меняются при рестарте;
 * - `changes.checklistState` — **полная** карта: переключение одного пункта
 *   сохраняет остальные, а два офлайн-переключения не теряют первое;
 * - overlay не читает и не пишет Yjs: настоящий документ остаётся байт-в-байт, а
 *   `yjs_updates` не получает ни строки;
 * - отказы типизированы: `OCCURRENCE_NOT_PROJECTED`, `OCCURRENCE_INVALID_CHANGES`,
 *   `OCCURRENCE_UNKNOWN_ITEM`, `OCCURRENCE_OVERLAY_FORBIDDEN`, `ACCESS_REVOKED`,
 *   причём два «валидационных» несут `problem.code = VALIDATION_FAILED` контракта;
 * - `APPLIED` и `REJECTED`/`422` не трогают строку `occurrences` (AD-24).
 *
 * В утверждениях нет карты overlay как контента: только идентификаторы, состояния,
 * версии и число ключей (AD-39).
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import type { OccurrenceMutableFields } from '@/shared/api';
import {
  fenceNotes,
  readChecklistItems,
  resetFenceForTests,
} from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  OCCURRENCE_ERROR_CODES,
  patchOccurrence,
  readOccurrenceIntent,
  setOccurrenceStatus,
  toggleOccurrenceItem,
} from '..';
import {
  appliedResult,
  openPushFixture,
  pushResponse,
  rejectedResult,
} from './pushSupport';import {
  canonicalJson,
  markApplied,
  markInFlight,
  markParked,
  markResolved,
  OUTBOX_STATE,
  recoverInFlight,
  type OutboxCommand,
} from '../outbox';
import { commandIds, readRows, TEST_SCHEDULE_ID } from '../outbox/__tests__/support';
import { readEntitySyncStates } from '../conflicts';

const NOTE_ID = '01JNOTE-OCCURRENCE';
const OTHER_NOTE_ID = '01JNOTE-OCCURRENCE-OTHER';
const WORKSPACE_ID = '01JWORKSPACE0000000000000A';

/** Серверный идентификатор occurrence: форма из контракта, собранная не нами. */
const OCCURRENCE_ID = `occ:v1:${TEST_SCHEDULE_ID}:1:2026-11-14`;

const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';
const ITEM_IDS = [ITEM_A, ITEM_B, ITEM_C] as const;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
  resetFenceForTests();
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Строка проекции заметки: её читает fence и больше ничего. */
async function insertNote(database: Db, noteId: string = NOTE_ID): Promise<void> {
  await database.driver.run(
    `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      noteId,
      WORKSPACE_ID,
      null,
      'CHECKLIST',
      'READY',
      1,
      1,
      JSON.stringify({ id: noteId, type: 'CHECKLIST' }),
      '2026-11-15T00:00:00.000Z',
    ],
  );
}

/** Строка `occurrences`: её пишет только подтверждение сервера (AD-24). */
async function insertOccurrence(
  database: Db,
  options: {
    readonly id?: string;
    readonly noteId?: string;
    readonly noteType?: string;
    readonly scheduleKind?: string;
    readonly status?: string;
    readonly version?: number;
    readonly checklistState?: Readonly<Record<string, boolean>>;
  } = {},
): Promise<void> {
  await database.driver.run(
    `INSERT INTO occurrences (
       id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      options.id ?? OCCURRENCE_ID,
      options.noteId ?? NOTE_ID,
      TEST_SCHEDULE_ID,
      options.noteType ?? 'CHECKLIST',
      options.scheduleKind ?? 'RECURRING',
      '2026-11-14',
      options.status ?? 'ACTIVE',
      options.checklistState === undefined ? null : JSON.stringify(options.checklistState),
      options.version ?? 3,
    ],
  );
}

/** Строка `occurrences` как она лежит в базе: доказательство «не изменена». */
async function readOccurrenceRow(database: Db, occurrenceId: string = OCCURRENCE_ID) {
  const rows = await database.driver.getAll<{
    readonly status: string;
    readonly version: number;
    readonly checklist_state: string | null;
  }>('SELECT status, version, checklist_state FROM occurrences WHERE id = ?', [occurrenceId]);

  return rows[0];
}

/** Число строк таблицы: контент не должен меняться ни при каком действии. */
async function countRows(database: Db, table: string): Promise<number> {
  const rows = await database.driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM ${table}`,
  );

  return rows[0]?.total ?? 0;
}

/** Единственная строка очереди: «вторая такая не нужна». */
async function onlyRow(database: Db) {
  const rows = await readRows(database);

  expect(rows).toHaveLength(1);

  return rows[0]!;
}

/** Типизированный отказ: код и `problem.code` контракта (fence приходит из очереди). */
async function rejectionOf(
  run: () => Promise<unknown>,
): Promise<{ readonly code: string; readonly problemCode?: string | null }> {
  try {
    await run();
  } catch (error) {
    const typed = error as { readonly code?: unknown; readonly problemCode?: unknown };

    expect(typeof typed.code).toBe('string');

    return {
      code: typed.code as string,
      problemCode: typeof typed.problemCode === 'string' ? typed.problemCode : null,
    };
  }

  throw new Error('Expected the occurrence call to reject');
}

/** Опции с детерминированным `commandId`: ожидания побайтовые (AD-29). */
function options(): { readonly createCommandId: () => string } {
  return { createCommandId: commandIds() };
}

describe('PATCH_OCCURRENCE: байты ветки occurrence (AC1)', () => {
  it('stores the command with occurrenceId as the entity and the projection version', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { version: 3 });

    const command = await setOccurrenceStatus(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, status: 'SKIPPED' },
      options(),
    );

    expect(command).not.toBeNull();

    const row = await onlyRow(database);

    expect(row.entity_id).toBe(OCCURRENCE_ID);
    expect(row.type).toBe('PATCH_OCCURRENCE');
    expect(row.state).toBe(OUTBOX_STATE.pending);
    expect(row.attempts).toBe(0);
    expect(row.conflict_json).toBeNull();

    // Ровно `PatchOccurrenceCommand` контракта: шесть полей, ни одного лишнего.
    expect(JSON.parse(row.payload_json)).toEqual({
      commandId: row.command_id,
      type: 'PATCH_OCCURRENCE',
      occurrenceId: OCCURRENCE_ID,
      baseVersion: 3,
      base: { status: 'ACTIVE' },
      changes: { status: 'SKIPPED' },
    });

    // Одна сериализация: повторная канонизация даёт те же байты.
    expect(canonicalJson(JSON.parse(row.payload_json))).toBe(row.payload_json);

    // Заметка-владелец в payload не попала: у команды контракта такого поля нет.
    expect(row.payload_json).not.toContain(NOTE_ID);
  });

  it('keeps every overlay key when a single item is toggled', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { checklistState: { [ITEM_A]: true } });

    const command = await toggleOccurrenceItem(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, itemId: ITEM_B, checked: true, itemIds: ITEM_IDS },
      options(),
    );

    expect(command).not.toBeNull();

    const payload = JSON.parse((await onlyRow(database)).payload_json) as {
      readonly changes: OccurrenceMutableFields;
    };

    expect(payload.changes.checklistState).toEqual({ [ITEM_A]: true, [ITEM_B]: true });
  });

  it('builds the full map over the pending intent so two offline toggles keep both', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { checklistState: { [ITEM_A]: true } });

    await toggleOccurrenceItem(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, itemId: ITEM_B, checked: true, itemIds: ITEM_IDS },
      options(),
    );
    await toggleOccurrenceItem(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, itemId: ITEM_C, checked: true, itemIds: ITEM_IDS },
      options(),
    );

    // Вторая правка заменила первую (AD-29), но её карта уже содержит оба ключа.
    const payload = JSON.parse((await onlyRow(database)).payload_json) as {
      readonly changes: OccurrenceMutableFields;
      readonly base: OccurrenceMutableFields;
    };

    expect(payload.changes.checklistState).toEqual({
      [ITEM_A]: true,
      [ITEM_B]: true,
      [ITEM_C]: true,
    });

    // `base` — то, что клиент видел в проекции, а не собственная карта намерения.
    expect(payload.base.checklistState).toEqual({ [ITEM_A]: true });
  });

  it('does not enqueue a command when the state already is the requested one', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { status: 'ACTIVE', checklistState: { [ITEM_A]: true } });

    expect(
      await setOccurrenceStatus(
        database.driver,
        { occurrenceId: OCCURRENCE_ID, status: 'ACTIVE' },
        options(),
      ),
    ).toBeNull();
    expect(
      await toggleOccurrenceItem(
        database.driver,
        { occurrenceId: OCCURRENCE_ID, itemId: ITEM_A, checked: true, itemIds: ITEM_IDS },
        options(),
      ),
    ).toBeNull();

    expect(await readRows(database)).toEqual([]);
  });

  it('keeps the same bytes across a restart after a crash in flight', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database);

    const command = await setOccurrenceStatus(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, status: 'SKIPPED' },
      options(),
    );
    const before = await onlyRow(database);

    expect(command).not.toBeNull();

    await markInFlight(database.driver, [command?.commandId ?? '']);
    expect((await readRows(database))[0]?.state).toBe(OUTBOX_STATE.inFlight);

    expect(await recoverInFlight(database.driver)).toBe(1);

    const after = await onlyRow(database);

    expect(after.state).toBe(OUTBOX_STATE.pending);
    expect(after.attempts).toBe(1);
    expect(after.payload_json).toBe(before.payload_json);
  });
});

describe('PATCH_OCCURRENCE: отказы без локальной мутации (AC1, AC6)', () => {
  it('refuses to enqueue without a projected occurrence', async () => {
    const database = await openDatabase();
    await insertNote(database);

    const error = await rejectionOf(() =>
      setOccurrenceStatus(database.driver, { occurrenceId: OCCURRENCE_ID, status: 'SKIPPED' }),
    );

    expect(error.code).toBe(OCCURRENCE_ERROR_CODES.notProjected);
    // `baseVersion` не выдуман: команда, которая гарантированно провалится, не ставится.
    expect(error.problemCode).toBeNull();
    expect(await readRows(database)).toEqual([]);
  });

  it('refuses an unknown item id locally with the contract code and changes nothing', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { checklistState: { [ITEM_A]: true } });
    const before = await readOccurrenceRow(database);

    const error = await rejectionOf(() =>
      toggleOccurrenceItem(
        database.driver,
        { occurrenceId: OCCURRENCE_ID, itemId: ITEM_C, checked: true, itemIds: [ITEM_A, ITEM_B] },
        options(),
      ),
    );

    expect(error.code).toBe(OCCURRENCE_ERROR_CODES.unknownItem);
    // Контракт отвечает на это `422 VALIDATION_FAILED` — код не подменяется (AD-38).
    expect(error.problemCode).toBe('VALIDATION_FAILED');
    expect(await readRows(database)).toEqual([]);
    expect(await readOccurrenceRow(database)).toEqual(before);
  });

  it('refuses an overlay map that names an id outside the document', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database);

    const error = await rejectionOf(() =>
      patchOccurrence(
        database.driver,
        {
          occurrenceId: OCCURRENCE_ID,
          changes: { checklistState: { [ITEM_C]: true } },
          itemIds: [ITEM_A],
        },
        options(),
      ),
    );

    expect(error.code).toBe(OCCURRENCE_ERROR_CODES.unknownItem);
    expect(await readRows(database)).toEqual([]);
  });

  it('refuses an overlay change without the document item ids', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database);

    const error = await rejectionOf(() =>
      patchOccurrence(
        database.driver,
        { occurrenceId: OCCURRENCE_ID, changes: { checklistState: { [ITEM_A]: true } } },
        options(),
      ),
    );

    expect(error.code).toBe(OCCURRENCE_ERROR_CODES.unknownItem);
    expect(await readRows(database)).toEqual([]);
  });

  it.each([
    ['a TEXT note with a recurring schedule', { noteType: 'TEXT', scheduleKind: 'RECURRING' }],
    ['a one-time schedule', { noteType: 'CHECKLIST', scheduleKind: 'ONE_TIME' }],
  ])('refuses the overlay for %s', async (_name, projection) => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, projection);

    const error = await rejectionOf(() =>
      toggleOccurrenceItem(
        database.driver,
        { occurrenceId: OCCURRENCE_ID, itemId: ITEM_A, checked: true, itemIds: ITEM_IDS },
        options(),
      ),
    );

    expect(error.code).toBe(OCCURRENCE_ERROR_CODES.overlayForbidden);
    expect(error.problemCode).toBe('VALIDATION_FAILED');
    expect(await readRows(database)).toEqual([]);
  });

  it('still allows a status change when the overlay is forbidden', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { noteType: 'TEXT', scheduleKind: 'ONE_TIME' });

    const command = await setOccurrenceStatus(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, status: 'SKIPPED' },
      options(),
    );

    expect(command?.type).toBe('PATCH_OCCURRENCE');
  });

  it.each([
    ['an empty object', {}],
    ['an unknown field', { future: true }],
    ['a status outside the enum', { status: 'FUTURE' }],
    ['an overlay with a non-boolean value', { checklistState: { [ITEM_A]: 'yes' } }],
  ])('refuses changes with %s', async (_name, changes) => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database);

    const error = await rejectionOf(() =>
      patchOccurrence(
        database.driver,
        { occurrenceId: OCCURRENCE_ID, changes: changes as unknown as OccurrenceMutableFields },
        options(),
      ),
    );

    expect(error.code).toBe(OCCURRENCE_ERROR_CODES.invalidChanges);
    expect(await readRows(database)).toEqual([]);
  });

  it('refuses changes when the projected status is outside the contract enum', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { status: 'FUTURE' });

    // `base` пришлось бы отправить значением вне enum контракта — это уже не
    // `OccurrenceMutableFields`, поэтому команда не ставится (AD-38).
    const error = await rejectionOf(() =>
      patchOccurrence(
        database.driver,
        { occurrenceId: OCCURRENCE_ID, changes: { status: 'SKIPPED' } },
        options(),
      ),
    );

    expect(error.code).toBe(OCCURRENCE_ERROR_CODES.invalidChanges);
    expect(await readRows(database)).toEqual([]);
  });

  it('refuses a corrupted stored occurrence payload instead of pretending it is an intent', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database);

    await database.driver.run(
      'INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts) VALUES (?, ?, ?, ?, ?, ?)',
      [
        '01JCOMMAND0000000000000000',
        OCCURRENCE_ID,
        'PATCH_OCCURRENCE',
        canonicalJson({
          commandId: '01JCOMMAND0000000000000000',
          type: 'PATCH_OCCURRENCE',
          occurrenceId: OCCURRENCE_ID,
          baseVersion: 1,
        }),
        'PENDING',
        0,
      ],
    );

    // `base`/`changes` в строке нет: `readOccurrenceIntent` обязан отказать
    // типизированно, а не вернуть «примерно то намерение» (AD-38).
    await expect(readOccurrenceIntent(database.driver, OCCURRENCE_ID)).rejects.toMatchObject({
      code: 'OUTBOX_INVALID_COMMAND',
    });
  });

  it('does not seed the next toggle with a rejected overlay (AD-31)', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { checklistState: { [ITEM_A]: true } });

    // Отвергнутая команда отметила B: это «не сохранено», а не намерение.
    const rejected = await toggleOccurrenceItem(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, itemId: ITEM_B, checked: true, itemIds: ITEM_IDS },
      options(),
    );

    await markInFlight(database.driver, [rejected?.commandId ?? '']);
    await database.driver.withExclusiveTransaction(async (tx) => {
      await tx.run('UPDATE outbox SET state = ? WHERE command_id = ?', [
        OUTBOX_STATE.rejected,
        rejected?.commandId ?? '',
      ]);
    });

    const next = await toggleOccurrenceItem(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, itemId: ITEM_C, checked: true, itemIds: ITEM_IDS },
      options(),
    );

    // База — подтверждённая карта проекции, а не карта отвергнутой команды:
    // отвергнутое значение B не возвращается в новую команду.
    const payload = JSON.parse(next?.payloadJson ?? '{}') as {
      readonly changes: OccurrenceMutableFields;
    };

    expect(payload.changes.checklistState).toEqual({ [ITEM_A]: true, [ITEM_C]: true });
  });

  it('refuses a fenced note with the existing contract code (AD-32)', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database);

    fenceNotes([NOTE_ID], WORKSPACE_ID);

    const error = await rejectionOf(() =>
      setOccurrenceStatus(database.driver, { occurrenceId: OCCURRENCE_ID, status: 'SKIPPED' }),
    );

    expect(error.code).toBe('ACCESS_REVOKED');
    expect(await readRows(database)).toEqual([]);
  });
});

describe('overlay не трогает Yjs (AC4)', () => {
  it('leaves a real checklist document byte-identical and writes no yjs rows', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { checklistState: { [ITEM_A]: true } });

    // Настоящий документ `CHECKLIST` с `checked` в Yjs: для recurring он не авторитетен.
    const doc = new Y.Doc();

    try {
      const meta = doc.getMap('meta');
      meta.set('schemaVersion', 1);
      meta.set('noteType', 'CHECKLIST');
      doc.getText('title');
      const items = doc.getArray<Y.Map<unknown>>('items');

      for (const [id, text, checked] of [
        [ITEM_A, 'A', false],
        [ITEM_B, 'B', true],
        [ITEM_C, 'C', true],
      ] as const) {
        const item = new Y.Map<unknown>();
        const ytext = new Y.Text();

        // `text` — `Y.Text` по контракту (E9-S1, AC6): фикстуру читает
        // `readChecklistItems`, и строковый `text` теперь отказ.
        ytext.insert(0, text);
        item.set('id', id);
        item.set('text', ytext);
        item.set('checked', checked);
        items.push([item]);
      }

      const bytesBefore = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
      const vectorBefore = Buffer.from(Y.encodeStateVector(doc)).toString('base64');
      const itemsBefore = readChecklistItems(doc);

      await toggleOccurrenceItem(
        database.driver,
        { occurrenceId: OCCURRENCE_ID, itemId: ITEM_B, checked: false, itemIds: ITEM_IDS },
        options(),
      );

      // Документ не изменился ни на байт: правка ушла в очередь, а не в Yjs.
      expect(Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64')).toBe(bytesBefore);
      expect(Buffer.from(Y.encodeStateVector(doc)).toString('base64')).toBe(vectorBefore);
      expect(readChecklistItems(doc)).toEqual(itemsBefore);

      // И ни одной строки контента: `yjs_updates`/`yjs_snapshot` не появились.
      expect(await countRows(database, 'yjs_updates')).toBe(0);
      expect(await countRows(database, 'yjs_snapshot')).toBe(0);
    } finally {
      doc.destroy();
    }
  });
});

describe('намерение occurrence (AC1, AC3; AD-24)', () => {
  it('reads the latest intent, keeps APPLIED visible and excludes RESOLVED', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database);

    expect(await readOccurrenceIntent(database.driver, OCCURRENCE_ID)).toBeNull();

    const command = await setOccurrenceStatus(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, status: 'SKIPPED' },
      options(),
    );

    expect(command).not.toBeNull();

    expect(await readOccurrenceIntent(database.driver, OCCURRENCE_ID)).toEqual({
      commandId: command?.commandId,
      state: OUTBOX_STATE.pending,
      baseVersion: 3,
      base: { status: 'ACTIVE' },
      changes: { status: 'SKIPPED' },
    });

    // `APPLIED` виден: проекция обновится только следующим pull.
    await markInFlight(database.driver, [command?.commandId ?? '']);
    await markApplied(database.driver, command?.commandId ?? '');

    expect((await readOccurrenceIntent(database.driver, OCCURRENCE_ID))?.state).toBe(
      OUTBOX_STATE.applied,
    );
  });

  it('does not show a resolved conflict as the current intent', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database);

    const command = await setOccurrenceStatus(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, status: 'SKIPPED' },
      options(),
    );

    await markInFlight(database.driver, [command?.commandId ?? '']);
    await markParked(
      database.driver,
      command?.commandId ?? '',
      JSON.stringify({
        entityId: OCCURRENCE_ID,
        currentVersion: 4,
        fields: [{ path: 'status', base: null, local: null, remote: null }],
      }),
    );
    await markResolved(database.driver, command?.commandId ?? '');

    expect((await readRows(database))[0]?.state).toBe(OUTBOX_STATE.resolved);
    expect(await readOccurrenceIntent(database.driver, OCCURRENCE_ID)).toBeNull();
  });
});

describe('APPLIED и 422 не трогают проекцию (AC6; AD-24)', () => {
  it('keeps the occurrence row when the server applies the command', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { status: 'ACTIVE', version: 3 });
    const fixture = await openPushFixture({ db: database });
    const before = await readOccurrenceRow(database);

    const command = await setOccurrenceStatus(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, status: 'SKIPPED' },
      options(),
    );

    fixture.transport.push(
      pushResponse([appliedResult(command?.commandId ?? '', OCCURRENCE_ID, 4)]),
    );

    const result = await fixture.run();

    expect(result.outcome).toBe('sent');
    expect(result.outcome === 'sent' ? result.results[0]?.status : null).toBe('APPLIED');

    // Меняется только `outbox.state`: строку occurrence пишет следующий pull.
    expect((await readRows(database))[0]?.state).toBe(OUTBOX_STATE.applied);
    expect(await readOccurrenceRow(database)).toEqual(before);
    expect(await countRows(database, 'yjs_updates')).toBe(0);
    expect(await countRows(database, 'yjs_snapshot')).toBe(0);
  });

  it('turns a server 422 into a terminal REJECTED without touching the projection', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertOccurrence(database, { checklistState: { [ITEM_A]: true } });
    const fixture = await openPushFixture({ db: database });
    const before = await readOccurrenceRow(database);

    const command = await toggleOccurrenceItem(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, itemId: ITEM_B, checked: true, itemIds: ITEM_IDS },
      options(),
    );

    fixture.transport.push(
      pushResponse([rejectedResult(command?.commandId ?? '', 'VALIDATION_FAILED')]),
    );

    await fixture.run();

    const row = await onlyRow(database);

    expect(row.state).toBe(OUTBOX_STATE.rejected);
    expect(row.payload_json).toBe(command?.payloadJson);
    expect(await readOccurrenceRow(database)).toEqual(before);

    // Экран видит код контракта, а не «понятную» подмену (AD-38).
    const states = await readEntitySyncStates(database.driver, {
      problemCodes: new Map([[command?.commandId ?? '', 'VALIDATION_FAILED']]),
    });
    const state = states.get(OCCURRENCE_ID);

    expect(state?.kind).toBe('unsaved');
    if (state?.kind === 'unsaved') {
      expect(state.code).toBe('VALIDATION_FAILED');
    }
  });

  it('does not change the projection row of any occurrence', async () => {
    const database = await openDatabase();
    await insertNote(database);
    await insertNote(database, OTHER_NOTE_ID);
    await insertOccurrence(database);
    await insertOccurrence(database, { id: OCCURRENCE_ID.replace(':1:', ':2:'), noteId: OTHER_NOTE_ID });
    const before = await readOccurrenceRow(database);
    const beforeOther = await readOccurrenceRow(database, OCCURRENCE_ID.replace(':1:', ':2:'));

    const command: OutboxCommand | null = await setOccurrenceStatus(
      database.driver,
      { occurrenceId: OCCURRENCE_ID, status: 'SKIPPED' },
      options(),
    );

    // Ни своя, ни чужая строка проекции не изменились: движок только читает её.
    expect(await readOccurrenceRow(database)).toEqual(before);
    expect(await readOccurrenceRow(database, OCCURRENCE_ID.replace(':1:', ':2:'))).toEqual(
      beforeOther,
    );
    expect(command?.entityId).toBe(OCCURRENCE_ID);
  });
});

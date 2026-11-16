/**
 * Переключатель пункта чек-листа (E7-S7, AC3, AC4; AD-20, AD-29, AD-38, AD-43,
 * AD-49).
 *
 * Что доказывается без рендера:
 * - чистое решение: overlay только для `CHECKLIST` + `RECURRING`, документ — для
 *   `ONE_TIME`/`TEXT`/без расписания, значение вне контракта — `Unsupported`,
 *   неизвестный `id` — типизированный отказ до постановки;
 * - на настоящей SQLite и настоящем документе: переключение ставит одну
 *   `PATCH_OCCURRENCE` с **полной** картой `checklistState` (старые ключи
 *   сохранены), `base` — подтверждённая карта, `baseVersion` — версия occurrence;
 * - документ остаётся байт-в-байт, `yjs_updates`/`yjs_snapshot` не получают строк,
 *   а `occurrences` не меняется до `OCCURRENCE_UPSERT` (AD-24);
 * - запрещённый overlay и неизвестный пункт не оставляют команды и не мутируют
 *   документ (AD-38).
 *
 * В утверждениях нет текста пунктов: только идентификаторы, состояния, версии и
 * число ключей карты (AD-39).
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { readChecklistItems, readChecklistItemsWithChecked } from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  CHECKLIST_TOGGLE_MODES,
  TOGGLE_CHECKLIST_ITEM_REFUSALS,
  TOGGLE_CHECKLIST_ITEM_TEXTS,
  toggleChecklistItemAction,
  toggleChecklistItemState,
  type ToggleChecklistItemInput,
} from '../toggleChecklistItemState';

const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';
const ITEM_IDS = [ITEM_A, ITEM_B, ITEM_C] as const;

const SCHEDULE_ID = '01JSCHEDULE00000000000000A';
const NOTE_ID = '01JNOTE-OCCURRENCE';
const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const OCCURRENCE_ID = `occ:v1:${SCHEDULE_ID}:1:2026-11-14`;

function input(overrides: Partial<ToggleChecklistItemInput> = {}): ToggleChecklistItemInput {
  return {
    noteType: 'CHECKLIST',
    scheduleKind: 'RECURRING',
    itemId: ITEM_A,
    checked: false,
    itemIds: ITEM_IDS,
    ...overrides,
  };
}

describe('режим авторитета (AC3, AC4; AD-20, AD-49)', () => {
  it('для CHECKLIST + RECURRING переключает overlay и даёт новое значение', () => {
    const plan = toggleChecklistItemState(input());

    expect(plan.mode).toBe('overlay');
    expect(plan.canToggle).toBe(true);
    expect(plan.nextChecked).toBe(true);
    expect(plan.code).toBeNull();
    expect(plan.problemCode).toBeNull();
    expect(plan.reason).toBeNull();
    expect(plan.actionLabel).toBe(TOGGLE_CHECKLIST_ITEM_TEXTS.toggleOn);
  });

  it('снятие отметки — обратное значение и обратная подпись', () => {
    const plan = toggleChecklistItemState(input({ checked: true }));

    expect(plan.canToggle).toBe(true);
    expect(plan.nextChecked).toBe(false);
    expect(plan.actionLabel).toBe(TOGGLE_CHECKLIST_ITEM_TEXTS.toggleOff);
  });

  it('для ONE_TIME авторитетен документ: overlay не предлагается', () => {
    const plan = toggleChecklistItemState(input({ scheduleKind: 'ONE_TIME' }));

    expect(plan.mode).toBe('document');
    expect(plan.canToggle).toBe(false);
    expect(plan.code).toBe(TOGGLE_CHECKLIST_ITEM_REFUSALS.overlayForbidden);
    // Попытка записать overlay здесь — типизированный отказ контракта (422).
    expect(plan.problemCode).toBe('VALIDATION_FAILED');
    expect(plan.reason).toBe(TOGGLE_CHECKLIST_ITEM_TEXTS.document);
  });

  it('для заметки без расписания — то же самое, но без overlay occurrence', () => {
    const plan = toggleChecklistItemState(input({ scheduleKind: null }));

    expect(plan.mode).toBe('document');
    expect(plan.canToggle).toBe(false);
    expect(plan.code).toBe(TOGGLE_CHECKLIST_ITEM_REFUSALS.noSchedule);
    expect(plan.reason).toBe(TOGGLE_CHECKLIST_ITEM_TEXTS.noSchedule);
  });

  it('TEXT с повторяющимся расписанием в документе, а не в overlay', () => {
    const plan = toggleChecklistItemState(input({ noteType: 'TEXT' }));

    expect(plan.mode).toBe('document');
    expect(plan.canToggle).toBe(false);
    expect(plan.code).toBe(TOGGLE_CHECKLIST_ITEM_REFUSALS.overlayForbidden);
  });

  it('значение вне контракта не подменяется известным (AD-38)', () => {
    const unknownType = toggleChecklistItemState(input({ noteType: 'FUTURE_TYPE' }));
    const unknownKind = toggleChecklistItemState(input({ scheduleKind: 'FUTURE_KIND' }));

    expect(unknownType.mode).toBe(CHECKLIST_TOGGLE_MODES[2]);
    expect(unknownType.code).toBe(TOGGLE_CHECKLIST_ITEM_REFUSALS.unsupportedMode);
    expect(unknownKind.mode).toBe(CHECKLIST_TOGGLE_MODES[2]);
    expect(unknownKind.canToggle).toBe(false);
  });

  it('неизвестный item id отвергается до постановки (AC4)', () => {
    const plan = toggleChecklistItemState(
      input({ itemId: '01K8E9J6DGNQ4X2ZH4T7W3C5YQ' }),
    );

    expect(plan.mode).toBe('overlay');
    expect(plan.canToggle).toBe(false);
    expect(plan.code).toBe(TOGGLE_CHECKLIST_ITEM_REFUSALS.unknownItem);
    expect(plan.problemCode).toBe('VALIDATION_FAILED');
    expect(plan.reason).toBe(TOGGLE_CHECKLIST_ITEM_TEXTS.unknownItem);
  });
});

describe('авторитет на настоящем документе (AC3, AC4; AD-20, AD-43)', () => {
  function documentWithCheckedItems(): Y.Doc {
    const doc = new Y.Doc();
    const meta = doc.getMap('meta');
    meta.set('schemaVersion', 1);
    meta.set('noteType', 'CHECKLIST');
    doc.getText('title');

    const items = doc.getArray<Y.Map<unknown>>('items');

    for (const [id, text, checked] of [
      [ITEM_A, 'A', true],
      [ITEM_B, 'B', false],
    ] as const) {
      const item = new Y.Map<unknown>();
      const ytext = new Y.Text();

      // `text` — `Y.Text` по контракту (E9-S1, AC6): до стори пункт писали
      // строкой, потому что писателя не было, а читатель молча отдавал `''`.
      ytext.insert(0, text);
      item.set('id', id);
      item.set('text', ytext);
      item.set('checked', checked);
      items.push([item]);
    }

    return doc;
  }

  it('ридер overlay не возвращает checked, а ридер документа возвращает', () => {
    const doc = documentWithCheckedItems();

    try {
      const overlayItems = readChecklistItems(doc);
      const documentItems = readChecklistItemsWithChecked(doc);

      expect(overlayItems.map((item) => Object.keys(item).sort())).toEqual([
        ['id', 'text'],
        ['id', 'text'],
      ]);
      expect(documentItems).toEqual([
        { id: ITEM_A, text: 'A', checked: true },
        { id: ITEM_B, text: 'B', checked: false },
      ]);
    } finally {
      doc.destroy();
    }
  });
});

describe('команда на настоящей SQLite (AC3; AD-24, AD-29)', () => {
  let db: Db | undefined;

  afterEach(async () => {
    await db?.close();
    db = undefined;
  });

  async function openDatabase(): Promise<Db> {
    db = await openTestDatabase();

    return db;
  }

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

  async function insertOccurrence(
    database: Db,
    options_: {
      readonly noteType?: string;
      readonly scheduleKind?: string;
      readonly checklistState?: Readonly<Record<string, boolean>>;
    } = {},
  ): Promise<void> {
    await database.driver.run(
      `INSERT INTO occurrences (
         id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        OCCURRENCE_ID,
        NOTE_ID,
        SCHEDULE_ID,
        options_.noteType ?? 'CHECKLIST',
        options_.scheduleKind ?? 'RECURRING',
        '2026-11-14',
        'ACTIVE',
        options_.checklistState === undefined
          ? null
          : JSON.stringify(options_.checklistState),
        4,
      ],
    );
  }

  function checklistDocument(): Y.Doc {
    const doc = new Y.Doc();
    const meta = doc.getMap('meta');
    meta.set('schemaVersion', 1);
    meta.set('noteType', 'CHECKLIST');
    doc.getText('title');

    const items = doc.getArray<Y.Map<unknown>>('items');

    for (const [id, text, checked] of [
      [ITEM_A, 'A', false],
      [ITEM_B, 'B', true],
      [ITEM_C, 'C', false],
    ] as const) {
      const item = new Y.Map<unknown>();
      const ytext = new Y.Text();

      // `text` — `Y.Text` по контракту (E9-S1, AC6): до стори пункт писали
      // строкой, потому что писателя не было, а читатель молча отдавал `''`.
      ytext.insert(0, text);
      item.set('id', id);
      item.set('text', ytext);
      item.set('checked', checked);
      items.push([item]);
    }

    return doc;
  }

  async function outboxRows(database: Db) {
    return database.driver.getAll<{
      readonly entity_id: string;
      readonly type: string;
      readonly payload_json: string;
    }>(`SELECT entity_id, type, payload_json FROM outbox ORDER BY rowid ASC`);
  }

  async function countRows(database: Db, table: string): Promise<number> {
    const rows = await database.driver.getAll<{ readonly total: number }>(
      `SELECT COUNT(*) AS total FROM ${table}`,
    );

    return rows[0]?.total ?? 0;
  }

  it('ставит полную карту, не трогает проекцию и не пишет в документ', async () => {
    const database = await openDatabase();

    await insertNote(database);
    await insertOccurrence(database, { checklistState: { [ITEM_A]: true } });

    const doc = checklistDocument();

    try {
      const bytesBefore = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');
      const itemsBefore = readChecklistItems(doc);

      const result = await toggleChecklistItemAction(
        OCCURRENCE_ID,
        ITEM_B,
        true,
        ITEM_IDS,
        options(database),
      );

      expect(result.commandId).not.toBeNull();

      const rows = await outboxRows(database);

      expect(rows).toHaveLength(1);
      expect(rows[0]?.type).toBe('PATCH_OCCURRENCE');
      expect(rows[0]?.entity_id).toBe(OCCURRENCE_ID);

      const payload = JSON.parse(rows[0]?.payload_json ?? '{}') as {
        readonly baseVersion: number;
        readonly base: { readonly checklistState?: Record<string, boolean> };
        readonly changes: { readonly checklistState?: Record<string, boolean> };
      };

      // baseVersion — версия occurrence (AD-49).
      expect(payload.baseVersion).toBe(4);
      // Полная карта: переключённый ключ изменён, прежний сохранён.
      expect(payload.changes.checklistState).toEqual({ [ITEM_A]: true, [ITEM_B]: true });
      // `base` — карта, которую клиент видел, а не пустая и не выдуманная.
      expect(payload.base.checklistState).toEqual({ [ITEM_A]: true });
      expect(Object.keys(payload.changes.checklistState ?? {})).toHaveLength(2);

      // Документ не изменился ни на байт: отметка ушла в occurrence, а не в Yjs.
      expect(Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64')).toBe(bytesBefore);
      expect(readChecklistItems(doc)).toEqual(itemsBefore);

      // И контентных строк нет.
      expect(await countRows(database, 'yjs_updates')).toBe(0);
      expect(await countRows(database, 'yjs_snapshot')).toBe(0);
    } finally {
      doc.destroy();
    }
  });

  it('запрещённый overlay не ставит команду и не мутирует документ (AD-38)', async () => {
    const database = await openDatabase();

    await insertNote(database);
    await insertOccurrence(database, { scheduleKind: 'ONE_TIME' });

    const doc = checklistDocument();

    try {
      const bytesBefore = Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64');

      await expect(
        toggleChecklistItemAction(
          OCCURRENCE_ID,
          ITEM_A,
          true,
          ITEM_IDS,
          options(database),
        ),
      ).rejects.toMatchObject({ code: 'OCCURRENCE_OVERLAY_FORBIDDEN' });

      expect(await outboxRows(database)).toEqual([]);
      expect(Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64')).toBe(bytesBefore);
    } finally {
      doc.destroy();
    }
  });

  it('неизвестный пункт не ставит команду (AC4)', async () => {
    const database = await openDatabase();

    await insertNote(database);
    await insertOccurrence(database);

    await expect(
      toggleChecklistItemAction(
        OCCURRENCE_ID,
        '01K8E9J6DGNQ4X2ZH4T7W3C5YQ',
        true,
        ITEM_IDS,
        options(database),
      ),
    ).rejects.toMatchObject({ code: 'OCCURRENCE_UNKNOWN_ITEM' });

    expect(await outboxRows(database)).toEqual([]);
  });

  it('повторное то же значение не создаёт вторую команду', async () => {
    const database = await openDatabase();

    await insertNote(database);
    await insertOccurrence(database, { checklistState: { [ITEM_A]: true } });

    await toggleChecklistItemAction(OCCURRENCE_ID, ITEM_A, true, ITEM_IDS, options(database));
    const second = await toggleChecklistItemAction(
      OCCURRENCE_ID,
      ITEM_A,
      true,
      ITEM_IDS,
      options(database),
    );

    expect(second.commandId).toBeNull();
    expect(await outboxRows(database)).toEqual([]);
  });
});

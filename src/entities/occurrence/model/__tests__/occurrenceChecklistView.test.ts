/**
 * Секция пунктов чек-листа выбранной даты (E7-S7, AC3, AC4, AC5; AD-20, AD-24,
 * AD-41, AD-43, AD-49).
 *
 * Что доказывается без React и без сети:
 * - overlay-путь читает пункты документа **без** `checked`, а строки берут
 *   `checked` только из карты occurrence (отсутствие ключа — `false`);
 * - document-путь (`ONE_TIME`, `TEXT`, без расписания) берёт `checked` из Yjs, а
 *   overlay не участвует;
 * - мёртвый ключ overlay строки не создаёт, новый пункт читается `false`;
 * - значение вне контракта — `unsupported`, отказ чтения — `error` с кодом, а
 *   отсутствие строки — не ошибка, а состояние;
 * - ответ, обогнанный новым выбором даты, не применяется;
 * - сборка с настоящей SQLite открывает документ через инъектированную дверь и
 *   закрывает его за собой.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { ChecklistReadError, CHECKLIST_ERROR_CODES } from '@/shared/lib/content';
import type { OccurrenceRecord } from '@/shared/lib/storage';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  createAppOccurrenceChecklistController,
  createOccurrenceChecklistController,
  EMPTY_OCCURRENCE_CHECKLIST_VIEW,
  type OccurrenceChecklistControllerDeps,
} from '../occurrenceChecklistView';

const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const ITEM_B = '01K8E9J6DGNQ4X2ZH4T7W3C5YN';
const ITEM_C = '01K8E9J6DGNQ4X2ZH4T7W3C5YP';

const SCHEDULE_ID = '01JSCHEDULE00000000000000A';
const NOTE_ID = '01JNOTE-OCCURRENCE';
const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const OCCURRENCE_ID = `occ:v1:${SCHEDULE_ID}:1:2026-11-14`;

function occurrence(overrides: Partial<OccurrenceRecord> = {}): OccurrenceRecord {
  return {
    id: OCCURRENCE_ID,
    noteId: NOTE_ID,
    scheduleId: SCHEDULE_ID,
    noteType: 'CHECKLIST',
    scheduleKind: 'RECURRING',
    localDate: '2026-11-14',
    status: 'ACTIVE',
    checklistState: {},
    version: 2,
    ...overrides,
  };
}

interface Harness {
  readonly itemsModes: string[];
  readonly controller: ReturnType<typeof createOccurrenceChecklistController>;
}

function makeController(
  overrides: Partial<OccurrenceChecklistControllerDeps> = {},
): Harness {
  const itemsModes: string[] = [];

  const controller = createOccurrenceChecklistController({
    readOccurrence: async () => occurrence(),
    readItems: async (_occurrence, authority) => {
      itemsModes.push(authority);

      // Overlay-путь получает пункты без `checked` — ровно как в контентном слое.
      return [
        { id: ITEM_A, text: 'A' },
        { id: ITEM_B, text: 'B' },
      ];
    },
    ...overrides,
  });

  return { itemsModes, controller };
}

describe('overlay-режим (AC3, AC4)', () => {
  it('берёт checked только из карты occurrence и не читает checked документа', async () => {
    const { controller, itemsModes } = makeController({
      readOccurrence: async () =>
        occurrence({ checklistState: { [ITEM_A]: true, [ITEM_C]: true } }),
    });

    await controller.load(OCCURRENCE_ID);

    const view = controller.getView();

    expect(itemsModes).toEqual(['overlay']);
    expect(view.phase).toBe('ready');
    expect(view.authority).toBe('overlay');
    expect(view.hasOccurrence).toBe(true);
    expect(view.rows).toEqual([
      { id: ITEM_A, text: 'A', checked: true },
      // Новый пункт без ключа — `false` (AD-20).
      { id: ITEM_B, text: 'B', checked: false },
    ]);
    // Мёртвый ключ строки не создаёт, но из карты не удаляется (AC4).
    expect(view.overlayKeyCount).toBe(2);
    expect(view.overlay[ITEM_C]).toBe(true);
    expect(view.itemIds).toEqual([ITEM_A, ITEM_B]);
  });

  it('порядок строк — из документа, а не из карты', async () => {
    const { controller } = makeController({
      readOccurrence: async () =>
        occurrence({ checklistState: { [ITEM_B]: true, [ITEM_A]: true } }),
      readItems: async () => [
        { id: ITEM_B, text: 'B' },
        { id: ITEM_A, text: 'A' },
      ],
    });

    await controller.load(OCCURRENCE_ID);

    expect(controller.getView().rows.map((row) => row.id)).toEqual([ITEM_B, ITEM_A]);
  });
});

describe('режим документа (AC3; AD-49)', () => {
  it('для ONE_TIME читает checked из Yjs и не пускает overlay', async () => {
    const { controller } = makeController({
      readOccurrence: async () =>
        occurrence({
          scheduleKind: 'ONE_TIME',
          checklistState: { [ITEM_A]: false },
        }),
      readItems: async (_occurrence, authority) => {
        expect(authority).toBe('document');

        return [
          { id: ITEM_A, text: 'A', checked: true },
          { id: ITEM_B, text: 'B', checked: false },
        ];
      },
    });

    await controller.load(OCCURRENCE_ID);

    const view = controller.getView();

    expect(view.authority).toBe('document');
    expect(view.rows).toEqual([
      { id: ITEM_A, text: 'A', checked: true },
      { id: ITEM_B, text: 'B', checked: false },
    ]);
  });

  it('для заметки без расписания overlay не мешает документу', async () => {
    const { controller } = makeController({
      readOccurrence: async () => occurrence({ scheduleKind: 'ONE_TIME' }),
      readItems: async () => [{ id: ITEM_A, text: 'A', checked: true }],
    });

    await controller.load(OCCURRENCE_ID);

    expect(controller.getView().rows[0]?.checked).toBe(true);
  });
});

describe('отказы и состояния (AC3, AC4; AD-38)', () => {
  it('без выбранной даты секция пуста, чтений нет', async () => {
    const { controller, itemsModes } = makeController();

    await controller.load(null);

    expect(itemsModes).toEqual([]);
    expect(controller.getView()).toEqual(EMPTY_OCCURRENCE_CHECKLIST_VIEW);
  });

  it('строки нет в проекции — это состояние, а не ошибка (AD-24)', async () => {
    const { controller } = makeController({ readOccurrence: async () => null });

    await controller.load(OCCURRENCE_ID);

    const view = controller.getView();

    expect(view.phase).toBe('idle');
    expect(view.hasOccurrence).toBe(false);
    expect(view.rows).toEqual([]);
  });

  it('значение вне контракта не подменяется известным (AD-38)', async () => {
    const { controller, itemsModes } = makeController({
      readOccurrence: async () => occurrence({ noteType: 'FUTURE_TYPE' }),
    });

    await controller.load(OCCURRENCE_ID);

    const view = controller.getView();

    expect(view.phase).toBe('unsupported');
    expect(view.authority).toBeNull();
    // Пункты не читаются: режим неизвестен, и «наверное, overlay» запрещён.
    expect(itemsModes).toEqual([]);
  });

  it('отказ чтения документа типизирован и не теряет карту overlay', async () => {
    const { controller } = makeController({
      readOccurrence: async () => occurrence({ checklistState: { [ITEM_A]: true } }),
      readItems: async () => {
        throw new ChecklistReadError(
          CHECKLIST_ERROR_CODES.duplicateItemId,
          'duplicate',
        );
      },
    });

    await controller.load(OCCURRENCE_ID);

    const view = controller.getView();

    expect(view.phase).toBe('error');
    expect(view.errorCode).toBe(CHECKLIST_ERROR_CODES.duplicateItemId);
    expect(view.hasOccurrence).toBe(true);
    expect(view.rows).toEqual([]);
  });

  it('отказ чтения строки проекции — `error` без кода контента', async () => {
    const { controller } = makeController({
      readOccurrence: async () => {
        throw new Error('boom');
      },
    });

    await controller.load(OCCURRENCE_ID);

    expect(controller.getView().phase).toBe('error');
    expect(controller.getView().errorCode).toBe('CHECKLIST_READ_FAILED');
  });

  it('ответ, обогнанный новым выбором, не применяется', async () => {
    let releaseFirst: (value: OccurrenceRecord | null) => void = () => undefined;
    const first = new Promise<OccurrenceRecord | null>((resolve) => {
      releaseFirst = resolve;
    });

    const { controller } = makeController({
      readOccurrence: async (occurrenceId) =>
        occurrenceId === OCCURRENCE_ID ? first : occurrence({ id: 'other' }),
    });

    const stale = controller.load(OCCURRENCE_ID);
    const fresh = controller.load('occ:v1:other:1:2026-11-15');

    await fresh;

    const current = controller.getView().occurrenceId;

    releaseFirst(occurrence({ checklistState: { [ITEM_A]: true } }));
    await stale;

    // Пункты прошлой даты не подменили новую: ответ отброшен.
    expect(controller.getView().occurrenceId).toBe(current);
    expect(controller.getView().occurrenceId).toBe('occ:v1:other:1:2026-11-15');
  });
});

describe('сборка с настоящей SQLite и документом (AC3; AD-43)', () => {
  let db: Db | undefined;

  afterEach(async () => {
    await db?.close();
    db = undefined;
  });

  function checklistDocument(): Y.Doc {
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

      // `text` — `Y.Text` по контракту (E9-S1, AC6): строковая фикстура
      // описывала документ, которого контракт не допускает.
      ytext.insert(0, text);
      item.set('id', id);
      item.set('text', ytext);
      item.set('checked', checked);
      items.push([item]);
    }

    return doc;
  }

  it('открывает документ через дверь контентного слоя и закрывает его', async () => {
    db = await openTestDatabase();
    const database = db;

    await database.driver.run(
      `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        NOTE_ID,
        WORKSPACE_ID,
        null,
        'CHECKLIST',
        'READY',
        4,
        1,
        JSON.stringify({ id: NOTE_ID, type: 'CHECKLIST' }),
        '2026-11-15T00:00:00.000Z',
      ],
    );
    await database.driver.run(
      `INSERT INTO occurrences (
         id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        OCCURRENCE_ID,
        NOTE_ID,
        SCHEDULE_ID,
        'CHECKLIST',
        'RECURRING',
        '2026-11-14',
        'ACTIVE',
        JSON.stringify({ [ITEM_A]: false }),
        2,
      ],
    );

    const opened: Array<{ noteId: string; generation: number; noteType: string }> = [];
    const doc = checklistDocument();

    const controller = createAppOccurrenceChecklistController({
      occurrenceId: OCCURRENCE_ID,
      openDatabase: async () => ({ driver: database.driver }),
      openDocument: async (input) => {
        opened.push(input);

        return { doc };
      },
    });

    await controller.load(OCCURRENCE_ID);

    const view = controller.getView();

    // Дверь контентного слоя получила generation и тип заметки из проекции.
    expect(opened).toEqual([{ noteId: NOTE_ID, generation: 4, noteType: 'CHECKLIST' }]);
    // Overlay авторитетен: `checked` документа (true у A) не участвует.
    expect(view.rows).toEqual([
      { id: ITEM_A, text: 'A', checked: false },
      { id: ITEM_B, text: 'B', checked: false },
    ]);
    expect(view.overlayKeyCount).toBe(1);

    controller.dispose();
  });
});

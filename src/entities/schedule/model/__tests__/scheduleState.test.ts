import { afterEach, describe, expect, it } from 'vitest';

import type { Schedule, ScheduleValue } from '@/shared/api';
import { openTestDatabase } from '@/test/database';
import type { Db } from '@/shared/lib/storage';
import { putSchedule } from '@/shared/lib/sync';

import { buildScheduleState, readNoteSchedule, scheduleAvailability } from '../scheduleState';
import type { NoteScheduleSnapshot } from '../scheduleState';

/**
 * Снимок расписания: подтверждённое отдельно от намерения (E7-S5, AC3, AC4;
 * AD-24, AD-31, AD-38).
 *
 * Первая половина — чистый решатель на синтетических снимках: пять состояний
 * AC4, старшинство конфликта и отказа над очередью, доступность действий у
 * неготовой заметки. Вторая — чтение настоящей SQLite: строка `schedules` и
 * команда в outbox складываются в один снимок, а проекция остаётся
 * подтверждённым (AD-24).
 *
 * Утверждения называют идентификаторы, состояния и версии: ни `payload`, ни
 * `recurrence` как контента (AD-39).
 */

const NOTE_ID = '01JNOTE0000000000000000A';
const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const SCHEDULE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

const SCHEDULE: Schedule = {
  id: SCHEDULE_ID,
  noteId: NOTE_ID,
  generation: 1,
  startDate: '2026-10-07',
  timezone: 'Europe/Warsaw',
  recurrence: { frequency: 'WEEKLY', interval: 2, weekdays: ['MO'], end: null },
};

const SCHEDULE_VALUE: ScheduleValue = {
  id: SCHEDULE_ID,
  startDate: '2026-10-07',
  timezone: 'Europe/Warsaw',
  recurrence: null,
};

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

function snapshot(overrides: Partial<NoteScheduleSnapshot> = {}): NoteScheduleSnapshot {
  return {
    note: { lifecycle: 'READY', version: 1 },
    confirmed: null,
    intent: null,
    syncState: undefined,
    ...overrides,
  };
}

async function insertNote(database: Db, lifecycle = 'READY', version = 1): Promise<void> {
  await database.driver.run(
    `INSERT INTO notes (id, workspace_id, title, type, lifecycle, note_generation, version, raw_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [NOTE_ID, WORKSPACE_ID, null, 'TEXT', lifecycle, 1, version, JSON.stringify({ id: NOTE_ID }), '2026-11-15T00:00:00.000Z'],
  );
}

async function insertSchedule(database: Db, recurrence: string | null = null): Promise<void> {
  await database.driver.run(
    `INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [SCHEDULE_ID, NOTE_ID, 1, '2026-10-07', 'Europe/Warsaw', recurrence],
  );
}

describe('buildScheduleState: пять состояний AC4', () => {
  it('empty — ни подтверждения, ни намерения', () => {
    expect(buildScheduleState(snapshot())).toEqual({ kind: 'empty' });
  });

  it('ready — подтверждённое расписание из проекции', () => {
    expect(buildScheduleState(snapshot({ confirmed: SCHEDULE }))).toEqual({
      kind: 'ready',
      schedule: SCHEDULE,
    });
  });

  it('intent-pending — намерение расходится с подтверждённым', () => {
    const state = buildScheduleState(
      snapshot({
        confirmed: SCHEDULE,
        intent: {
          commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
          type: 'PUT_SCHEDULE',
          state: 'PENDING',
          schedule: { ...SCHEDULE_VALUE, startDate: '2026-10-08' },
        },
      }),
    );

    expect(state.kind).toBe('intent-pending');
    expect(state.kind === 'intent-pending' && state.confirmed).toBe(SCHEDULE);
  });

  it('intent-pending — создание ещё не подтверждено', () => {
    const state = buildScheduleState(
      snapshot({
        intent: { commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP', type: 'PUT_SCHEDULE', state: 'IN_FLIGHT', schedule: SCHEDULE_VALUE },
      }),
    );

    expect(state.kind).toBe('intent-pending');
  });

  it('не «не подтверждено», когда APPLIED совпал с подтверждённым', () => {
    const state = buildScheduleState(
      snapshot({
        confirmed: SCHEDULE,
        intent: {
          commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
          type: 'PUT_SCHEDULE',
          state: 'APPLIED',
          schedule: { ...SCHEDULE_VALUE, recurrence: SCHEDULE.recurrence },
        },
      }),
    );

    expect(state.kind).toBe('ready');
  });

  it('удаление в полёте значимо только пока есть что удалять', () => {
    const removal = {
      commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
      type: 'DELETE_SCHEDULE' as const,
      state: 'PENDING' as const,
      schedule: null,
    };

    expect(buildScheduleState(snapshot({ confirmed: SCHEDULE, intent: removal })).kind).toBe(
      'intent-pending',
    );
    expect(buildScheduleState(snapshot({ intent: removal })).kind).toBe('empty');
  });

  it('conflict — команда расписания запаркована, версия из сохранённого конфликта', () => {
    const state = buildScheduleState(
      snapshot({
        confirmed: SCHEDULE,
        syncState: {
          kind: 'conflict',
          entityId: NOTE_ID,
          commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
          type: 'PUT_SCHEDULE',
          conflict: { entityId: NOTE_ID, currentVersion: 7, fields: [] } as never,
          resolution: { resolvable: true },
        },
      }),
    );

    expect(state.kind).toBe('conflict');

    if (state.kind !== 'conflict') return;

    expect(state.currentVersion).toBe(7);
    expect(state.commandId).toBe('01K8E9J6DGNQ4X2ZH4T7W3C5YP');
    expect(state.resolvable).toBe(true);
  });

  it('conflict берёт старшинство над намерением: он требует решения', () => {
    const state = buildScheduleState(
      snapshot({
        intent: { commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP', type: 'PUT_SCHEDULE', state: 'PARKED', schedule: SCHEDULE_VALUE },
        syncState: {
          kind: 'conflict',
          entityId: NOTE_ID,
          commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
          type: 'PUT_SCHEDULE',
          conflict: null,
          resolution: { resolvable: false, reason: 'INVALID_CONFLICT' },
        },
      }),
    );

    expect(state.kind).toBe('conflict');

    if (state.kind !== 'conflict') return;

    expect(state.currentVersion).toBeNull();
    expect(state.resolvable).toBe(false);
    expect(state.blockedReason).toBe('INVALID_CONFLICT');
  });

  it('rejected — терминальный отказ с кодом как есть', () => {
    const state = buildScheduleState(
      snapshot({
        syncState: {
          kind: 'unsaved',
          entityId: NOTE_ID,
          commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
          type: 'PUT_SCHEDULE',
          code: 'VALIDATION_FAILED',
        },
      }),
    );

    expect(state).toEqual({ kind: 'rejected', confirmed: null, code: 'VALIDATION_FAILED' });
  });

  it('конфликт и отказ другой ветки (заметка) не проецируются на расписание', () => {
    expect(
      buildScheduleState(
        snapshot({
          confirmed: SCHEDULE,
          syncState: {
            kind: 'unsaved',
            entityId: NOTE_ID,
            commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
            type: 'DELETE_NOTE',
            code: 'GONE',
          },
        }),
      ).kind,
    ).toBe('ready');
  });
});

describe('scheduleAvailability: действия только у READY-заметки (AC3)', () => {
  it('READY — можно, отсутствие строки и корзина — нельзя', () => {
    expect(scheduleAvailability({ lifecycle: 'READY', version: 1 })).toEqual({
      canEdit: true,
      reason: null,
    });
    expect(scheduleAvailability(null)).toEqual({
      canEdit: false,
      reason: 'note-not-in-projection',
    });
    expect(scheduleAvailability({ lifecycle: 'TOMBSTONED', version: 2 })).toEqual({
      canEdit: false,
      reason: 'note-tombstoned',
    });
    expect(scheduleAvailability({ lifecycle: 'PURGING', version: 3 })).toEqual({
      canEdit: false,
      reason: 'note-purging',
    });
  });

  it('незнакомое состояние не открывает действий', () => {
    expect(scheduleAvailability({ lifecycle: 'PURGED', version: 4 }).canEdit).toBe(false);
    expect(scheduleAvailability({ lifecycle: 'WHATEVER' as never, version: 5 }).canEdit).toBe(false);
  });
});

describe('readNoteSchedule: снимок из настоящей SQLite (AC4, AD-24)', () => {
  it('читает подтверждённое из schedules, намерение из outbox и строку заметки', async () => {
    db = await openTestDatabase();

    await insertNote(db);
    await insertSchedule(db);

    const value: ScheduleValue = { ...SCHEDULE_VALUE, baseSchedule: undefined } as ScheduleValue;
    const placed = await putSchedule(db.driver, {
      noteId: NOTE_ID,
      schedule: { id: value.id, startDate: '2026-10-08', timezone: 'Europe/Warsaw', recurrence: null },
    });

    const read = await readNoteSchedule(db.driver, NOTE_ID);

    expect(read.note).toEqual({ lifecycle: 'READY', version: 1 });
    expect(read.confirmed?.id).toBe(SCHEDULE_ID);
    expect(read.confirmed?.startDate).toBe('2026-10-07');
    expect(read.intent?.commandId).toBe(placed.command.commandId);
    expect(read.intent?.schedule?.startDate).toBe('2026-10-08');
    expect(buildScheduleState(read).kind).toBe('intent-pending');
  });

  it('без команды в outbox — ready, а без строки заметки — пустой снимок', async () => {
    db = await openTestDatabase();

    await insertNote(db);
    await insertSchedule(db);

    const read = await readNoteSchedule(db.driver, NOTE_ID);

    expect(read.intent).toBeNull();
    expect(buildScheduleState(read).kind).toBe('ready');

    const missing = await readNoteSchedule(db.driver, '01JNOTE0000000000000000B');

    expect(missing.note).toBeNull();
    expect(missing.confirmed).toBeNull();
    expect(buildScheduleState(missing).kind).toBe('empty');
    expect(scheduleAvailability(missing.note).reason).toBe('note-not-in-projection');
  });

  it('команда с тем же значением не показывается как «не подтверждено»', async () => {
    db = await openTestDatabase();

    await insertNote(db);
    await insertSchedule(db, JSON.stringify(SCHEDULE.recurrence));

    // Намерение совпадает с подтверждённым поле в поле: проекция уже отражает
    // выбор пользователя, и пометка «не подтверждено» была бы ложью (AC4).
    const placed = await putSchedule(db.driver, {
      noteId: NOTE_ID,
      schedule: {
        id: SCHEDULE_ID,
        startDate: '2026-10-07',
        timezone: 'Europe/Warsaw',
        recurrence: SCHEDULE.recurrence,
      },
    });

    const read = await readNoteSchedule(db.driver, NOTE_ID);

    expect(read.intent?.commandId).toBe(placed.command.commandId);
    expect(buildScheduleState(read).kind).toBe('ready');
    // Проекция не изменилась: команда в очереди ничего в `schedules` не пишет.
    expect(read.confirmed?.startDate).toBe('2026-10-07');
    expect(read.confirmed?.generation).toBe(1);
  });
  it('корзина и вычищение закрывают действия, а не падают отказом движка', async () => {
    db = await openTestDatabase();

    await insertNote(db, 'TOMBSTONED', 2);

    const read = await readNoteSchedule(db.driver, NOTE_ID);

    expect(scheduleAvailability(read.note)).toEqual({
      canEdit: false,
      reason: 'note-tombstoned',
    });
  });
});

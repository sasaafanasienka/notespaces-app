import { describe, expect, it, vi } from 'vitest';

import type { Schedule } from '@/shared/api';

import {
  createNoteScheduleController,
  EMPTY_NOTE_SCHEDULE_VIEW,
} from '../useNoteSchedule';
import type { NoteScheduleSnapshot } from '../scheduleState';

/**
 * Контроллер снимка расписания (E7-S5, AC4; AD-24, AD-31).
 *
 * Рендерера в стеке нет, поэтому связка «чтение → решение → резолюция» проверяется
 * на контроллере с подменяемыми портами: он не знает ни базы, ни `noteId`. Что
 * доказывается: первый кадр — загрузка; ошибка чтения не стирает уже прочитанный
 * снимок; резолюция идёт по `commandId` конфликта и перечитывает снимок; без
 * конфликта резолюция ничего не ставит; после `dispose` действий нет.
 */

const NOTE_ID = '01JNOTE0000000000000000A';

const SCHEDULE: Schedule = {
  id: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
  noteId: NOTE_ID,
  generation: 1,
  startDate: '2026-10-07',
  timezone: 'Europe/Warsaw',
  recurrence: null,
};

function snapshot(overrides: Partial<NoteScheduleSnapshot> = {}): NoteScheduleSnapshot {
  return {
    note: { lifecycle: 'READY', version: 1 },
    confirmed: null,
    intent: null,
    syncState: undefined,
    ...overrides,
  };
}

const CONFLICTED = snapshot({
  confirmed: SCHEDULE,
  syncState: {
    kind: 'conflict',
    entityId: NOTE_ID,
    commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
    type: 'PUT_SCHEDULE',
    conflict: { entityId: NOTE_ID, currentVersion: 4, fields: [] } as never,
    resolution: { resolvable: true },
  },
});

describe('createNoteScheduleController', () => {
  it('начинает с загрузки: «расписания нет» до первого чтения — догадка', () => {
    const controller = createNoteScheduleController({
      read: async () => snapshot(),
      resolve: async () => undefined,
    });

    const view = controller.getView();

    expect(view.loading).toBe(true);
    expect(view.state.kind).toBe('empty');
    expect(view.error).toBeNull();
    expect(view).toEqual(EMPTY_NOTE_SCHEDULE_VIEW);
  });

  it('после чтения отдаёт готовое состояние и снимает загрузку', async () => {
    const controller = createNoteScheduleController({
      read: async () => snapshot({ confirmed: SCHEDULE }),
      resolve: async () => undefined,
    });
    const listener = vi.fn();

    controller.subscribe(listener);
    await controller.refresh();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(controller.getView().loading).toBe(false);
    expect(controller.getView().state.kind).toBe('ready');
    expect(controller.getView().availability.canEdit).toBe(true);
  });

  it('ошибка чтения не стирает уже прочитанный снимок', async () => {
    let fail = false;
    const controller = createNoteScheduleController({
      read: async () => {
        if (fail) throw new Error('db is broken');

        return snapshot({ confirmed: SCHEDULE });
      },
      resolve: async () => undefined,
    });

    await controller.refresh();
    fail = true;
    await controller.refresh();

    const view = controller.getView();

    expect(view.error).not.toBeNull();
    expect(view.error).not.toContain('2026-10-07');
    expect(view.state.kind).toBe('ready');
  });

  it('резолюция идёт по commandId конфликта и перечитывает снимок', async () => {
    const resolve = vi.fn(async () => undefined);
    let current = CONFLICTED;
    const controller = createNoteScheduleController({
      read: async () => current,
      resolve,
    });

    await controller.refresh();
    expect(controller.getView().state.kind).toBe('conflict');

    current = snapshot({ confirmed: SCHEDULE });
    expect(await controller.resolve()).toBe(true);
    expect(resolve).toHaveBeenCalledWith('01K8E9J6DGNQ4X2ZH4T7W3C5YP');
    expect(controller.getView().state.kind).toBe('ready');
  });

  it('без конфликта резолюция ничего не ставит и только перечитывает', async () => {
    const resolve = vi.fn(async () => undefined);
    const controller = createNoteScheduleController({
      read: async () => snapshot({ confirmed: SCHEDULE }),
      resolve,
    });

    await controller.refresh();

    expect(await controller.resolve()).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('неразрешимый конфликт не ставит команду', async () => {
    const resolve = vi.fn(async () => undefined);
    const controller = createNoteScheduleController({
      read: async () =>
        snapshot({
          syncState: {
            kind: 'conflict',
            entityId: NOTE_ID,
            commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
            type: 'DELETE_SCHEDULE',
            conflict: null,
            resolution: { resolvable: false, reason: 'INVALID_CONFLICT' },
          },
        }),
      resolve,
    });

    await controller.refresh();

    expect(await controller.resolve()).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
    expect(controller.getView().state.kind).toBe('conflict');
  });

  it('после dispose чтений и резолюций не происходит', async () => {
    const read = vi.fn(async () => snapshot({ confirmed: SCHEDULE }));
    const resolve = vi.fn(async () => undefined);
    const controller = createNoteScheduleController({ read, resolve });

    await controller.refresh();
    controller.dispose();
    await controller.refresh();

    expect(read).toHaveBeenCalledTimes(1);
    expect(await controller.resolve()).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
  });
});

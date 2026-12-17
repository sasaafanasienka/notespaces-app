import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';

import type { Schedule } from '@/shared/api';
import type { ScheduleState } from '@/entities/schedule';
import type { ScheduleAvailability } from '@/entities/schedule';

import {
  describeScheduleProblemCode,
  SCHEDULE_SCREEN_REQUIRED_TEST_IDS,
  SCHEDULE_SCREEN_TEST_IDS,
  scheduleScreenState,
  type ScheduleScreenInput,
} from '../scheduleScreenState';

/**
 * Решение экрана расписания (E7-S5, AC4, AC5; AD-14, AD-24, AD-38).
 *
 * Что доказывается без рендера: `loading`/`error` идут первыми; `empty` зовёт
 * «Назначить», `ready` показывает подтверждённое и даёт «Изменить»/«Убрать»;
 * незавершённое намерение показывает «не подтверждено» рядом с подтверждённым;
 * конфликт требует резолюции и не предлагает сохранение; отказ показывает
 * `problem.code` как есть; у неготовой заметки действий нет вовсе (AC3); форма
 * открывается только там, где действия доступны.
 */

const SCHEDULE: Schedule = {
  id: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
  noteId: '01JNOTE0000000000000000A',
  generation: 1,
  startDate: '2026-10-07',
  timezone: 'Europe/Warsaw',
  recurrence: { frequency: 'WEEKLY', interval: 2, weekdays: ['MO'], end: null },
};

const AVAILABLE: ScheduleAvailability = { canEdit: true, reason: null };

const READY: ScheduleState = { kind: 'ready', schedule: SCHEDULE };
const EMPTY: ScheduleState = { kind: 'empty' };

function input(overrides: Partial<ScheduleScreenInput> = {}): ScheduleScreenInput {
  return {
    loading: false,
    error: null,
    state: READY,
    availability: AVAILABLE,
    editing: false,
    formValid: true,
    formError: null,
    actionError: null,
    ...overrides,
  };
}

describe('testID-контракт (AC5)', () => {
  it('содержит ровно те 14 идентификаторов, что называет AC', () => {
    expect(SCHEDULE_SCREEN_REQUIRED_TEST_IDS).toEqual([
      'note-schedule-open',
      'schedule-summary',
      'schedule-create',
      'schedule-edit',
      'schedule-delete',
      'schedule-start-date',
      'schedule-timezone',
      'recurrence-frequency',
      'recurrence-interval',
      'recurrence-weekdays',
      'recurrence-end',
      'schedule-save',
      'schedule-error',
      'schedule-unsaved',
    ]);
  });

  it('значения объекта не расходятся со списком', () => {
    for (const testID of SCHEDULE_SCREEN_REQUIRED_TEST_IDS) {
      expect(Object.values(SCHEDULE_SCREEN_TEST_IDS)).toContain(testID);
    }
  });
});

describe('scheduleScreenState: loading и error', () => {
  it('первое чтение показывает загрузку и не предлагает действий', () => {
    const view = scheduleScreenState(input({ loading: true, state: EMPTY }));

    expect(view.kind).toBe('loading');
    expect(view.showCreate).toBe(false);
    expect(view.showForm).toBe(false);
    expect(view.statusText).not.toBeNull();
  });

  it('отказ чтения важнее состояния и не стирает объяснение доступности', () => {
    const view = scheduleScreenState(
      input({
        error: COPY.errors.scheduleRead,
        availability: { canEdit: false, reason: 'note-tombstoned' },
      }),
    );

    expect(view.kind).toBe('error');
    expect(view.errorText).toBe(COPY.errors.scheduleRead);
    expect(view.unavailableText).toContain(COPY.schedule.deleted);
    expect(view.showEdit).toBe(false);
    expect(view.showSave).toBe(false);
  });
});

describe('scheduleScreenState: empty', () => {
  it('предлагает «Назначить» и не показывает форму до нажатия', () => {
    const view = scheduleScreenState(input({ state: EMPTY }));

    expect(view.kind).toBe('empty');
    expect(view.showCreate).toBe(true);
    expect(view.showForm).toBe(false);
    expect(view.showSummary).toBe(false);
    expect(view.statusText).toBe(COPY.schedule.noSchedule);
    expect(view.canRemove).toBe(false);
  });

  it('в режиме формы показывает поля и «Сохранить»', () => {
    const view = scheduleScreenState(input({ state: EMPTY, editing: true }));

    expect(view.showForm).toBe(true);
    expect(view.showSave).toBe(true);
    expect(view.showCreate).toBe(false);
    expect(view.canSave).toBe(true);
  });

  it('невалидная форма выключает сохранение и объясняет причину', () => {
    const view = scheduleScreenState(
      input({ state: EMPTY, editing: true, formValid: false, formError: 'Дата начала: …' }),
    );

    expect(view.canSave).toBe(false);
    expect(view.errorText).toBe('Дата начала: …');
  });
});

describe('scheduleScreenState: ready', () => {
  it('показывает подтверждённое и предлагает изменить или убрать', () => {
    const view = scheduleScreenState(input());

    expect(view.kind).toBe('ready');
    expect(view.showSummary).toBe(true);
    expect(view.showEdit).toBe(true);
    expect(view.showRemove).toBe(true);
    expect(view.showCreate).toBe(false);
    expect(view.showUnsaved).toBe(false);
    expect(view.errorText).toBeNull();
    expect(view.canRemove).toBe(true);
  });

  it('в режиме формы «Изменить» скрывается, а сохранение доступно', () => {
    const view = scheduleScreenState(input({ editing: true }));

    expect(view.showEdit).toBe(false);
    expect(view.showForm).toBe(true);
    expect(view.showSave).toBe(true);
    expect(view.canSave).toBe(true);
  });

  it('ошибка действия показывается даже без формы', () => {
    const view = scheduleScreenState(input({ actionError: 'Не удалось сохранить расписание' }));

    expect(view.errorText).toBe('Не удалось сохранить расписание');
  });
});

describe('scheduleScreenState: intent-pending (AC4)', () => {
  it('оставляет подтверждённое видимым и ставит пометку «не подтверждено»', () => {
    const view = scheduleScreenState(
      input({
        state: {
          kind: 'intent-pending',
          confirmed: SCHEDULE,
          intent: {
            commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
            type: 'PUT_SCHEDULE',
            state: 'PENDING',
            schedule: { id: SCHEDULE.id, startDate: '2026-10-08', timezone: 'Europe/Warsaw', recurrence: null },
          },
        },
      }),
    );

    expect(view.kind).toBe('intent-pending');
    expect(view.showSummary).toBe(true);
    expect(view.showUnsaved).toBe(true);
    expect(view.showRemove).toBe(true);
    expect(view.statusText).toBeNull();
  });

  it('создание без подтверждения показывает пометку без сводки', () => {
    const view = scheduleScreenState(
      input({
        state: {
          kind: 'intent-pending',
          confirmed: null,
          intent: {
            commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
            type: 'PUT_SCHEDULE',
            state: 'IN_FLIGHT',
            schedule: null,
          },
        },
      }),
    );

    expect(view.showSummary).toBe(false);
    expect(view.showUnsaved).toBe(true);
  });
});

describe('scheduleScreenState: conflict (AD-31)', () => {
  it('называет версию, предлагает резолюцию и не даёт сохранять', () => {
    const view = scheduleScreenState(
      input({
        editing: true,
        state: {
          kind: 'conflict',
          confirmed: SCHEDULE,
          commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
          currentVersion: 7,
          resolvable: true,
          blockedReason: null,
        },
      }),
    );

    expect(view.kind).toBe('conflict');
    expect(view.showResolve).toBe(true);
    expect(view.showSummary).toBe(true);
    expect(view.showSave).toBe(false);
    expect(view.canSave).toBe(false);
    expect(view.conflictVersion).toBe(7);
    expect(view.statusText).toContain('7');
  });

  it('неразобранный конфликт не предлагает резолюцию и называет причину', () => {
    const view = scheduleScreenState(
      input({
        state: {
          kind: 'conflict',
          confirmed: null,
          commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
          currentVersion: null,
          resolvable: false,
          blockedReason: 'INVALID_CONFLICT',
        },
      }),
    );

    expect(view.showResolve).toBe(false);
    expect(view.statusText).toContain('INVALID_CONFLICT');
    expect(view.conflictVersion).toBeNull();
  });
});

describe('scheduleScreenState: rejected (AD-38)', () => {
  it('показывает problem.code как есть', () => {
    const view = scheduleScreenState(
      input({ state: { kind: 'rejected', confirmed: null, code: 'VALIDATION_FAILED' } }),
    );

    expect(view.kind).toBe('rejected');
    expect(view.problemCode).toBe('VALIDATION_FAILED');
    expect(view.statusText).toBe(COPY.schedule.rejectedValidation);
  });

  it('неизвестный код не маппится в известный', () => {
    const view = scheduleScreenState(
      input({ state: { kind: 'rejected', confirmed: null, code: 'SOMETHING_NEW' as never } }),
    );

    expect(view.statusText).toContain('SOMETHING_NEW');
    expect(describeScheduleProblemCode('SOMETHING_NEW')).toContain('SOMETHING_NEW');
    expect(describeScheduleProblemCode(null)).toBe(COPY.schedule.rejectedWithoutCode);
  });

  it('после отказа новое намерение возможно: форма доступна', () => {
    const view = scheduleScreenState(
      input({
        editing: true,
        state: { kind: 'rejected', confirmed: SCHEDULE, code: 'VALIDATION_FAILED' },
      }),
    );

    expect(view.showForm).toBe(true);
    expect(view.showSave).toBe(true);
    expect(view.showSummary).toBe(true);
  });

  it('называет действие по факту: «Назначить» без расписания, «Изменить» с ним', () => {
    const withoutSchedule = scheduleScreenState(
      input({ state: { kind: 'rejected', confirmed: null, code: 'VALIDATION_FAILED' } }),
    );
    const withSchedule = scheduleScreenState(
      input({ state: { kind: 'rejected', confirmed: SCHEDULE, code: 'VALIDATION_FAILED' } }),
    );

    expect(withoutSchedule.showCreate).toBe(true);
    expect(withoutSchedule.showEdit).toBe(false);
    expect(withSchedule.showCreate).toBe(false);
    expect(withSchedule.showEdit).toBe(true);
  });
});

describe('scheduleScreenState: неготовая заметка (AC3)', () => {
  const blocked: Array<[ScheduleAvailability['reason'], string]> = [
    ['note-not-in-projection', COPY.schedule.draft],
    ['note-tombstoned', COPY.schedule.deleted],
    ['note-purging', COPY.schedule.purging],
    ['note-state-unknown', COPY.schedule.unknown],
  ];

  it('объясняет состояние и не предлагает ни одного действия', () => {
    for (const [reason, expected] of blocked) {
      const view = scheduleScreenState(
        input({
          state: EMPTY,
          editing: true,
          availability: { canEdit: false, reason },
        }),
      );

      expect(view.unavailableText, String(reason)).toContain(expected);
      expect(view.showCreate).toBe(false);
      expect(view.showEdit).toBe(false);
      expect(view.showRemove).toBe(false);
      expect(view.showForm).toBe(false);
      expect(view.showSave).toBe(false);
      expect(view.canSave).toBe(false);
    }
  });
});

describe('E11-S5: расписание без активной редакции', () => {
  it('hides create/edit/remove/form/save/resolve controls without sessionEditable', () => {
    const ready = scheduleScreenState(input({ sessionEditable: false }));
    expect(ready.showCreate).toBe(false);
    expect(ready.showEdit).toBe(false);
    expect(ready.showRemove).toBe(false);
    expect(ready.showForm).toBe(false);
    expect(ready.showSave).toBe(false);
    expect(ready.showResolve).toBe(false);
    expect(ready.canSave).toBe(false);
    expect(ready.canRemove).toBe(false);

    const empty = scheduleScreenState(input({ sessionEditable: false, state: EMPTY }));
    expect(empty.showCreate).toBe(false);
    expect(empty.showForm).toBe(false);
    expect(empty.showSave).toBe(false);

    const pending = scheduleScreenState(
      input({
        sessionEditable: false,
        state: {
          kind: 'intent-pending',
          confirmed: SCHEDULE,
          intent: {
            commandId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
            type: 'PUT_SCHEDULE',
            state: 'PENDING',
            schedule: SCHEDULE,
          },
        },
      }),
    );
    expect(pending.showEdit).toBe(false);
    expect(pending.showRemove).toBe(false);
    expect(pending.showForm).toBe(false);
  });

  it('keeps schedule controls when the active session grants edit', () => {
    const view = scheduleScreenState(input({ sessionEditable: true }));
    expect(view.showEdit).toBe(true);
    expect(view.showRemove).toBe(true);
    expect(view.canRemove).toBe(true);
  });
});
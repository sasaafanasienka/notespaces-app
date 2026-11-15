/**
 * Секция выбранной даты на экране расписания (E7-S7, AC3, AC5; AD-20, AD-38,
 * AD-50).
 *
 * Отдельный файл, а не дополнение к `scheduleScreenState.test.ts`: тот файл
 * содержит давнюю порчу кодировки части строк, и любая его перезапись
 * переписала бы чужие ожидания. Здесь проверяется ровно добавленное E7-S7:
 * режим `occurrence`, словарь `testID`, выбор состояния секции, пустой чек-лист
 * как состояние и отсутствие секции без выбора.
 */

import { describe, expect, it } from 'vitest';

import type { OccurrenceCalendarRow } from '@/entities/occurrence';

import {
  CALENDAR_SCREEN_TEST_IDS,
  OCCURRENCE_SCREEN_REQUIRED_TEST_IDS,
  OCCURRENCE_SCREEN_TEXTS,
  OCCURRENCE_SCREEN_TEST_IDS,
  OCCURRENCE_SECTION_KINDS,
  occurrenceScreenState,
  scheduleScreenState,
  type OccurrenceChecklistSectionInput,
  type OccurrenceSectionInput,
} from '../scheduleScreenState';

const SELECTED_ID = 'occ:v1:x:1:2026-10-07';

function row(overrides: Partial<OccurrenceCalendarRow> = {}): OccurrenceCalendarRow {
  return {
    id: SELECTED_ID,
    localDate: '2026-10-07',
    status: 'ACTIVE',
    noteType: 'CHECKLIST',
    scheduleKind: 'RECURRING',
    isToday: false,
    skipped: false,
    intentStatus: null,
    syncKind: 'idle',
    syncCode: null,
    conflictResolvable: false,
    conflictCurrentVersion: null,
    ...overrides,
  };
}

function checklist(
  overrides: Partial<OccurrenceChecklistSectionInput> = {},
): OccurrenceChecklistSectionInput {
  return { phase: 'ready', authority: 'overlay', rowCount: 2, errorCode: null, ...overrides };
}

function input(overrides: Partial<OccurrenceSectionInput> = {}): OccurrenceSectionInput {
  return {
    selectedId: SELECTED_ID,
    rows: [row()],
    checklist: checklist(),
    ...overrides,
  };
}

describe('testID-контракт E7-S7 (AC5)', () => {
  it('объявляет десять идентификаторов, шесть из них — новые', () => {
    expect(OCCURRENCE_SCREEN_REQUIRED_TEST_IDS).toEqual([
      'occurrence-list',
      'occurrence-row',
      'occurrence-skip',
      'occurrence-restore',
      'occurrence-skipped',
      'occurrence-checklist',
      'occurrence-checklist-item',
      'occurrence-unsaved',
      'calendar-empty',
      'calendar-no-schedule',
    ]);
  });

  it('не переписывает календарные имена E7-S6', () => {
    expect(OCCURRENCE_SCREEN_TEST_IDS.skip).toBe('occurrence-skip');
    expect(OCCURRENCE_SCREEN_TEST_IDS.restore).toBe('occurrence-restore');
    expect(OCCURRENCE_SCREEN_TEST_IDS.skipped).toBe('occurrence-skipped');
    expect(OCCURRENCE_SCREEN_TEST_IDS.checklist).toBe('occurrence-checklist');
    expect(OCCURRENCE_SCREEN_TEST_IDS.checklistItem).toBe('occurrence-checklist-item');
    expect(OCCURRENCE_SCREEN_TEST_IDS.unsaved).toBe('occurrence-unsaved');
    expect(CALENDAR_SCREEN_TEST_IDS.list).toBe('occurrence-list');
    expect(CALENDAR_SCREEN_TEST_IDS.row).toBe('occurrence-row');
  });
});

describe('выбор даты и пустые состояния (AC5)', () => {
  it('без выбранной даты секции нет', () => {
    const view = occurrenceScreenState(input({ selectedId: null, checklist: null }));

    expect(view.kind).toBe(OCCURRENCE_SECTION_KINDS[0]);
    expect(view.selected).toBeNull();
    expect(view.showChecklist).toBe(false);
    expect(view.showChecklistEmpty).toBe(false);
    expect(view.statusText).toBeNull();
  });

  it('даты нет в проекции — состояние с объяснением, а не ошибка', () => {
    const view = occurrenceScreenState(input({ rows: [] }));

    expect(view.kind).toBe('empty');
    expect(view.selected).toBeNull();
    expect(view.statusText).toBe(OCCURRENCE_SCREEN_TEXTS.noOccurrence);
    expect(view.errorText).toBeNull();
  });

  it('первое чтение пунктов показывает загрузку без строк', () => {
    const view = occurrenceScreenState(input({ checklist: checklist({ phase: 'loading' }) }));

    expect(view.kind).toBe('loading');
    expect(view.statusText).toBe(OCCURRENCE_SCREEN_TEXTS.loading);
    expect(view.showChecklist).toBe(false);
  });

  it('отказ чтения пунктов — ошибка, а не «пунктов нет»', () => {
    const view = occurrenceScreenState(input({ checklist: checklist({ phase: 'error' }) }));

    expect(view.kind).toBe('error');
    expect(view.errorText).toBe(OCCURRENCE_SCREEN_TEXTS.readFailed);
    expect(view.statusText).toBeNull();
  });

  it('значение вне контракта объясняется и не притворяется документом', () => {
    const view = occurrenceScreenState(
      input({ checklist: checklist({ phase: 'unsupported', authority: null }) }),
    );

    expect(view.kind).toBe('unsupported');
    expect(view.statusText).toBe(OCCURRENCE_SCREEN_TEXTS.unsupported);
    expect(view.documentMode).toBe(false);
    expect(view.overlayAllowed).toBe(false);
  });

  it('пустой чек-лист — состояние, а не ошибка', () => {
    const view = occurrenceScreenState(input({ checklist: checklist({ rowCount: 0 }) }));

    expect(view.kind).toBe('ready');
    expect(view.showChecklist).toBe(false);
    expect(view.showChecklistEmpty).toBe(true);
    expect(view.errorText).toBeNull();
  });
});

describe('режим авторитета в секции (AC3; AD-20, AD-49)', () => {
  it('overlay-режим показывает пункты и разрешает переключение', () => {
    const view = occurrenceScreenState(input());

    expect(view.kind).toBe('ready');
    expect(view.selected?.id).toBe(SELECTED_ID);
    expect(view.showChecklist).toBe(true);
    expect(view.documentMode).toBe(false);
    expect(view.overlayAllowed).toBe(true);
    expect(view.statusText).toBeNull();
  });

  it('document-режим показывает checked из документа и объясняет, где правятся отметки', () => {
    const view = occurrenceScreenState(
      input({ checklist: checklist({ authority: 'document' }) }),
    );

    expect(view.kind).toBe('ready');
    expect(view.showChecklist).toBe(true);
    expect(view.documentMode).toBe(true);
    expect(view.overlayAllowed).toBe(false);
    expect(view.statusText).toBe(OCCURRENCE_SCREEN_TEXTS.document);
  });
});

describe('режим экрана (AC5)', () => {
  const EMPTY_SCHEDULE = { kind: 'empty' } as const;

  function screen(occurrence: OccurrenceSectionInput | undefined) {
    return scheduleScreenState({
      loading: false,
      error: null,
      state: EMPTY_SCHEDULE,
      availability: { canEdit: true, reason: null },
      editing: false,
      formValid: true,
      formError: null,
      actionError: null,
      mode: occurrence === undefined ? 'calendar' : 'occurrence',
      ...(occurrence === undefined ? {} : { occurrence }),
    });
  }

  it('режим occurrence доезжает до решения и добавляет секцию даты', () => {
    const view = screen(input());

    expect(view.mode).toBe('occurrence');
    expect(view.occurrence?.kind).toBe('ready');
  });

  it('без секции даты режим календаря остаётся прежним', () => {
    const view = screen(undefined);

    expect(view.mode).toBe('calendar');
    expect(view.occurrence).toBeNull();
  });
});

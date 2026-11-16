/**
 * Вид расписания из подтверждённого ответа (E9-S3, AC3, AC4; AD-14, AD-20, AD-38).
 *
 * Чистая функция без базы и без `Y.Doc`: доказательство того, что режим авторитета
 * `checked` опирается на подтверждённые данные, а неизвестный ответ остаётся
 * неизвестным (а не превращается в «наверное, документ»).
 */

import { describe, expect, it } from 'vitest';

import {
  CHECKLIST_SCHEDULE_KIND_UNKNOWN,
  readChecklistScheduleKind,
} from '../checklistScheduleKind';

/** Заметка с расписанием и правилом повторения. */
function noteWith(schedule: unknown): string {
  return JSON.stringify({ id: 'note-1', type: 'CHECKLIST', schedule });
}

describe('readChecklistScheduleKind (AC3, AC4)', () => {
  it('расписания нет: `schedule` отсутствует или `null`', () => {
    expect(readChecklistScheduleKind(null)).toBeNull();
    expect(readChecklistScheduleKind(undefined)).toBeNull();
    expect(readChecklistScheduleKind(JSON.stringify({ id: 'note-1' }))).toBeNull();
    expect(readChecklistScheduleKind(noteWith(null))).toBeNull();
  });

  it('`recurrence: null` — одноразовое расписание', () => {
    expect(
      readChecklistScheduleKind(
        noteWith({ id: 's1', noteId: 'note-1', startDate: '2026-10-07', timezone: 'Europe/Warsaw', recurrence: null }),
      ),
    ).toBe('ONE_TIME');
  });

  it('непустое правило — повторяющееся расписание', () => {
    expect(
      readChecklistScheduleKind(
        noteWith({
          id: 's1',
          noteId: 'note-1',
          startDate: '2026-10-07',
          timezone: 'Europe/Warsaw',
          recurrence: { freq: 'WEEKLY', interval: 1 },
        }),
      ),
    ).toBe('RECURRING');
  });

  it('неизвестный ответ остаётся неизвестным, а не «без расписания» (AD-38)', () => {
    // Сломанный JSON, не объект, `schedule` не объект, правило не объект — всё это
    // ответы, которых контракт не описывает; подставлять `document` нельзя.
    for (const raw of [
      'not json',
      '[]',
      '42',
      noteWith('строка вместо объекта'),
      noteWith({ id: 's1', recurrence: 'weekly' }),
      noteWith({ id: 's1', recurrence: 7 }),
    ]) {
      expect(readChecklistScheduleKind(raw)).toBe(CHECKLIST_SCHEDULE_KIND_UNKNOWN);
    }
  });

  it('значение остаётся значением контракта: ни режима, ни overlay здесь нет', () => {
    // Функция отвечает видом расписания, а не режимом авторитета: режим выводит
    // `checklistCheckAction`, и второго резолвера не появляется.
    const kind = readChecklistScheduleKind(
      noteWith({ id: 's1', recurrence: { freq: 'DAILY', interval: 1 } }),
    );

    expect(['ONE_TIME', 'RECURRING', null, CHECKLIST_SCHEDULE_KIND_UNKNOWN]).toContain(kind);
  });
});

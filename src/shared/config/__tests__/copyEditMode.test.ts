import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';

/** Тексты режима редактирования 2.0.0 — ровно из таблицы UX-спеки (E11-S2). */
describe('noteView edit-mode copy (E11-S2, UX-DR10)', () => {
  it('declares the exact edit/done/pending/busy/a11y/race texts', () => {
    expect(COPY.noteView.edit).toBe('Edit');
    expect(COPY.noteView.done).toBe('Done');
    expect(COPY.noteView.requestingEdit).toBe('Requesting edit access…');
    expect(COPY.noteView.busyBy('Alice')).toBe('Edited by Alice');
    expect(COPY.noteView.busyAnotherDevice).toBe('Open on another device');
    expect(COPY.noteView.editUnavailableA11y('Edited by Alice')).toBe(
      'Edit unavailable. Edited by Alice',
    );
    expect(COPY.noteView.raceLost).toBe(
      'Someone else started editing this note. You are still viewing it.',
    );
  });
});

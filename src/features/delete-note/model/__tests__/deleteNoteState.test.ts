/**
 * Ядро удаления и корзины (E6-S8, AC3–AC6; AD-31, AD-38, AD-46).
 *
 * Проверяются чистые решения: срок очистки берётся из `raw_json` и только
 * форматируется, `PURGING`/`PURGED` не восстанавливаются, `409`/`410`
 * различаются, а неизвестный код не выдаётся за известный.
 */

import { describe, expect, it, vi } from 'vitest';

import type { NoteProjection } from '@/entities/note';
import { COPY } from '@/shared/config';

import {
  daysUntilPurge,
  describeLifecycleFailure,
  formatPurgeAfter,
  readPurgeAfter,
  trashItemView,
} from '../deleteNoteState';

const PURGE_AFTER = '2026-12-14T11:00:00.000Z';

function projection(overrides: Partial<NoteProjection> = {}): NoteProjection {
  return {
    id: '01JNOTE00000000000000000001',
    workspaceId: '01JWORKSPACE0000000000000A',
    type: 'TEXT',
    lifecycle: 'TOMBSTONED',
    noteGeneration: 1,
    version: 2,
    updatedAt: '2026-11-14T11:00:00.000Z',
    title: 'Заголовок',
    rawJson: JSON.stringify({ lifecycle: 'TOMBSTONED', purgeAfter: PURGE_AFTER }),
    ...overrides,
  };
}

describe('purgeAfter: показывается, а не вычисляется (AC3)', () => {
  it('читает поле из raw_json и не выдумывает срок', () => {
    expect(readPurgeAfter(projection().rawJson)).toBe(PURGE_AFTER);
    expect(readPurgeAfter('{"lifecycle":"TOMBSTONED"}')).toBeNull();
    expect(readPurgeAfter('не json')).toBeNull();
    expect(readPurgeAfter('null')).toBeNull();
  });

  it('форматирует дату без своей константы окна', () => {
    expect(formatPurgeAfter(PURGE_AFTER, () => '14 дек. 2026')).toBe(
      COPY.notes.purgeUntil('14 дек. 2026'),
    );
    expect(formatPurgeAfter(null, () => 'дата')).toBeNull();
    expect(formatPurgeAfter('вчера', () => 'дата')).toBeNull();
  });

  it('не решает формат сама: дата приходит от страницы (AD-47)', () => {
    const formatDate = vi.fn(() => 'дата');

    expect(formatPurgeAfter(PURGE_AFTER, formatDate)).toBe(COPY.notes.purgeUntil('дата'));
    expect(formatDate).toHaveBeenCalledWith(PURGE_AFTER);
  });
});

describe('trashItemView (AC3, AC5, AC6)', () => {
  it('TOMBSTONED восстанавливается и показывает срок', () => {
    const view = trashItemView(projection(), () => '14 дек. 2026');

    expect(view).toMatchObject({
      noteId: projection().id,
      purgeAfterLabel: COPY.notes.purgeUntil('14 дек. 2026'),
      canRestore: true,
      canPurge: true,
      actionLabel: COPY.notes.restoreAction,
    });
    expect(view.purgeDaysLeft).toEqual(expect.any(Number));
  });

  it('daysUntilPurge считает ceiling суток до срока', () => {
    const now = Date.parse('2026-12-12T11:00:00.000Z');

    expect(daysUntilPurge(PURGE_AFTER, now)).toBe(2);
    expect(daysUntilPurge(PURGE_AFTER, Date.parse(PURGE_AFTER))).toBe(0);
    expect(daysUntilPurge(null, now)).toBeNull();
  });

  it('TOMBSTONED без purgeAfter показывает строку без срока', () => {
    const view = trashItemView(projection({ rawJson: '{"lifecycle":"TOMBSTONED"}' }), () => 'дата');

    expect(view.purgeAfterLabel).toBeNull();
    expect(view.canRestore).toBe(true);
  });

  it('PURGING не редактируется и не восстанавливается, PURGED — терминален', () => {
    const purging = trashItemView(projection({ lifecycle: 'PURGING' }), () => 'дата');
    const purged = trashItemView(projection({ lifecycle: 'PURGED' }), () => 'дата');

    expect(purging.canRestore).toBe(false);
    expect(purging.canPurge).toBe(false);
    expect(purging.actionLabel).toBe(COPY.notes.purgingAction);
    expect(purged.canRestore).toBe(false);
    expect(purged.canPurge).toBe(false);
    expect(purged.actionLabel).toBe('');
  });
});

describe('describeLifecycleFailure (AC4; AD-31, AD-38)', () => {
  it('409 — обновить версию и повторить действие пользователем', () => {
    expect(describeLifecycleFailure('CONFLICT')).toMatchObject({
      kind: 'conflict',
      refreshVersion: true,
    });
    expect(describeLifecycleFailure('METADATA_CONFLICT')).toMatchObject({ kind: 'conflict' });
  });

  it('410 — локальная очистка, а не повтор', () => {
    expect(describeLifecycleFailure('GONE')).toMatchObject({
      kind: 'gone',
      refreshVersion: false,
    });
  });

  it('неизвестный код не становится известным', () => {
    expect(describeLifecycleFailure('VALIDATION_FAILED')).toMatchObject({
      kind: 'unsupported',
      refreshVersion: false,
    });
    expect(describeLifecycleFailure(null).text).toBe(COPY.notes.actionFailed);
    expect(describeLifecycleFailure('VALIDATION_FAILED').text).toContain('VALIDATION_FAILED');
  });
});

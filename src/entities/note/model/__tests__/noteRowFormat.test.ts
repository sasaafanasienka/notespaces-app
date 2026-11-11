import { describe, expect, it } from 'vitest';

import type { NoteProjection } from '@/shared/lib/storage';
import {
  formatNoteDate,
  formatNoteDateFallback,
  formatNotePlaceholder,
  formatNoteTitle,
  formatNoteType,
} from '../noteRowFormat';

/**
 * Представление строки списка (AC2, AD-47).
 *
 * Проверяется то, что требует приёмка: плейсхолдер строится из типа и даты и
 * никогда не бывает пустым, дата форматируется в `ru`, неизвестный тип не
 * выдаёт себя за `TEXT`. Таймзона передаётся явно, иначе ожидания зависели бы
 * от машины сборщика.
 */

const UTC = { timeZone: 'UTC' } as const;

function makeNote(overrides: Partial<NoteProjection> = {}): NoteProjection {
  return {
    id: 'note-1',
    workspaceId: 'seed-workspace-a',
    type: 'TEXT',
    lifecycle: 'READY',
    noteGeneration: 1,
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    title: null,
    rawJson: '{}',
    ...overrides,
  };
}

describe('formatNoteType', () => {
  it('labels the two contract types for humans', () => {
    expect(formatNoteType('TEXT')).toBe('Текст');
    expect(formatNoteType('CHECKLIST')).toBe('Чек-лист');
  });

  it('does not disguise an unknown type as a known one', () => {
    expect(formatNoteType('UNSUPPORTED')).toBe('Заметка');
  });
});

describe('formatNoteDate', () => {
  it('formats the instant in the Russian locale', () => {
    expect(formatNoteDate('2026-01-01T00:00:00.000Z', UTC)).toBe('1 янв. 2026');
    expect(formatNoteDate('2025-12-31T23:00:00.000Z', UTC)).toBe('31 дек. 2025');
  });

  it('is deterministic for the same instant', () => {
    const value = '2026-03-09T05:00:00.000Z';

    expect(formatNoteDate(value, UTC)).toBe(formatNoteDate(value, UTC));
  });

  it('never returns an empty string for a broken timestamp', () => {
    expect(formatNoteDate('', UTC)).toBe('дата неизвестна');
    expect(formatNoteDate('not-a-date', UTC)).toBe('дата неизвестна');
  });

  it('has a deterministic fallback without Intl', () => {
    expect(formatNoteDateFallback(Date.parse('2026-01-01T00:00:00.000Z'))).toBe('01.01.2026');
    expect(formatNoteDateFallback(Date.parse('2025-12-31T23:59:59.000Z'))).toBe('31.12.2025');
  });
});

describe('formatNotePlaceholder', () => {
  it('is built from the type and the date', () => {
    expect(formatNotePlaceholder(makeNote({ type: 'TEXT' }), UTC)).toBe('Текст от 1 янв. 2026');
    expect(formatNotePlaceholder(makeNote({ type: 'CHECKLIST' }), UTC)).toBe(
      'Чек-лист от 1 янв. 2026',
    );
  });

  it('is never empty, even for an unknown type or a broken date', () => {
    expect(formatNotePlaceholder(makeNote({ type: 'UNSUPPORTED' }), UTC)).not.toBe('');
    expect(formatNotePlaceholder(makeNote({ updatedAt: '' }), UTC)).toBe(
      'Текст от дата неизвестна',
    );
  });

  it('differs for different types and dates', () => {
    const text = formatNotePlaceholder(makeNote({ type: 'TEXT' }), UTC);
    const checklist = formatNotePlaceholder(makeNote({ type: 'CHECKLIST' }), UTC);
    const other = formatNotePlaceholder(
      makeNote({ updatedAt: '2025-12-31T00:00:00.000Z' }),
      UTC,
    );

    expect(text).not.toBe(checklist);
    expect(text).not.toBe(other);
  });
});

describe('formatNoteTitle', () => {
  it('keeps a real title', () => {
    expect(formatNoteTitle(makeNote({ title: 'План на неделю' }), UTC)).toBe('План на неделю');
  });

  it('falls back to the placeholder when the title is missing or blank', () => {
    const placeholder = 'Текст от 1 янв. 2026';

    expect(formatNoteTitle(makeNote({ title: null }), UTC)).toBe(placeholder);
    expect(formatNoteTitle(makeNote({ title: '' }), UTC)).toBe(placeholder);
    expect(formatNoteTitle(makeNote({ title: '   ' }), UTC)).toBe(placeholder);
  });

  it('never renders an empty first line for any data shape', () => {
    const shapes: Array<Partial<NoteProjection>> = [
      { title: null },
      { title: '' },
      { title: ' ' },
      { title: null, type: 'UNSUPPORTED' },
      { title: null, updatedAt: '' },
    ];

    for (const shape of shapes) {
      expect(formatNoteTitle(makeNote(shape), UTC).trim()).not.toBe('');
    }
  });
});

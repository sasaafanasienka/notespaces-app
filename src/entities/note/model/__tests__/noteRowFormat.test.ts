import { describe, expect, it } from 'vitest';

import type { NoteProjection } from '@/shared/lib/storage';
import {
  NOTE_ROW_CONTENT_NOTICES,
  formatNoteContentNotice,
  formatNoteDate,
  formatNoteDateFallback,
  formatNotePlaceholder,
  formatNoteRow,
  formatNoteTitle,
  formatNoteType,
  resolveNoteRowContentState,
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
    workspaceId: 'ws-test',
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

/**
 * Пометка «контент не загружен» (AC2, UX-DR2).
 *
 * Две подписи обязаны различаться и по тексту, и по `testID`: проверка на
 * устройстве опирается на `testID`, а пользователь — на слова. Пустой пометки не
 * бывает: пустая строка под заголовком была бы дырой в вёрстке.
 */
describe('formatNoteContentNotice', () => {
  it('has no notice when the content is loaded', () => {
    expect(formatNoteContentNotice('loaded')).toBeNull();
  });

  it('distinguishes "ещё не скачано" from "нужна сеть"', () => {
    const missing = formatNoteContentNotice('missing');
    const unavailable = formatNoteContentNotice('unavailable');

    expect(missing).toEqual({
      testID: 'note-row-content-missing',
      text: 'контент не загружен',
    });
    expect(unavailable).toEqual({
      testID: 'note-row-content-unavailable',
      text: 'контент не загружен, нужна сеть',
    });
    expect(missing?.testID).not.toBe(unavailable?.testID);
    expect(missing?.text).not.toBe(unavailable?.text);
  });

  it('never returns an empty notice text', () => {
    for (const state of ['missing', 'unavailable'] as const) {
      expect(formatNoteContentNotice(state)?.text.trim()).not.toBe('');
    }
  });

  it('keeps the two testIDs stable: they are the device contract', () => {
    expect(NOTE_ROW_CONTENT_NOTICES.missing.testID).toBe('note-row-content-missing');
    expect(NOTE_ROW_CONTENT_NOTICES.unavailable.testID).toBe('note-row-content-unavailable');
  });
});

/**
 * Полный вид строки (AC2): заголовок и пометка из одного состояния контента.
 *
 * Здесь же закрывается требование «пустая строка заголовка невозможна ни при
 * каких данных»: перебираются `null`, `''`, `'   '` вместе со всеми состояниями
 * контента.
 */
describe('formatNoteRow', () => {
  it('shows the title without a notice when the content is loaded', () => {
    const view = formatNoteRow(makeNote({ title: 'План на неделю' }), 'loaded', UTC);

    expect(view).toEqual({ title: 'План на неделю', notice: null });
  });

  it('shows the placeholder and the notice when the content is missing', () => {
    const view = formatNoteRow(makeNote({ title: null }), 'missing', UTC);

    expect(view.title).toBe('Текст от 1 янв. 2026');
    expect(view.notice?.testID).toBe('note-row-content-missing');
  });

  it('shows the placeholder and the network notice when the content is unavailable', () => {
    const view = formatNoteRow(makeNote({ title: null }), 'unavailable', UTC);

    expect(view.title).toBe('Текст от 1 янв. 2026');
    expect(view.notice?.testID).toBe('note-row-content-unavailable');
  });

  it('never produces an empty title for any title shape and any content state', () => {
    const titles: Array<string | null> = [null, '', '   ', 'Заголовок'];
    const states = ['loaded', 'missing', 'unavailable'] as const;

    for (const title of titles) {
      for (const state of states) {
        const view = formatNoteRow(makeNote({ title }), state, UTC);

        expect(view.title.trim()).not.toBe('');
      }
    }
  });
});

/**
 * Состояние строки из данных, которые список уже прочитал (AC2).
 *
 * Проверяется различие `missing` и `unavailable` — именно оно требует разных
 * подписей, — и приоритет отметки недоступности над сохранённым заголовком
 * (AD-55: после вытеснения `title` остаётся, контента нет).
 */
describe('resolveNoteRowContentState', () => {
  it('is "unavailable" when the content is marked unavailable, even with a title', () => {
    expect(
      resolveNoteRowContentState({
        unavailable: true,
        sessionTitle: 'Скачанный заголовок',
        projectedTitle: 'Скачанный заголовок',
      }),
    ).toBe('unavailable');
  });

  it('is "loaded" when the content layer wrote a title in this session', () => {
    expect(
      resolveNoteRowContentState({ unavailable: false, sessionTitle: 'Новый', projectedTitle: null }),
    ).toBe('loaded');
  });

  it('is "loaded" for a downloaded document without a title', () => {
    expect(
      resolveNoteRowContentState({ unavailable: false, sessionTitle: '', projectedTitle: null }),
    ).toBe('loaded');
  });

  it('is "loaded" when the projection still has a title from a previous session', () => {
    expect(
      resolveNoteRowContentState({
        unavailable: false,
        sessionTitle: undefined,
        projectedTitle: 'Старый заголовок',
      }),
    ).toBe('loaded');
  });

  it('is "missing" for a note that has no content yet', () => {
    for (const projectedTitle of [null, '', '   ']) {
      expect(
        resolveNoteRowContentState({
          unavailable: false,
          sessionTitle: undefined,
          projectedTitle,
        }),
      ).toBe('missing');
    }
  });

  it('agrees with the notice table: every state has a defined notice or none', () => {
    for (const state of ['loaded', 'missing', 'unavailable'] as const) {
      const notice = formatNoteContentNotice(state);

      expect(state === 'loaded' ? notice === null : notice !== null).toBe(true);
    }
  });
});

import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';
import type { NoteProjection } from '@/shared/lib/storage';
import type { NoteSyncState } from '../useNoteSyncState';
import {
  NOTE_ROW_CONTENT_NOTICES,
  NOTE_ROW_SYNC_NOTICES,
  formatNoteCard,
  formatNoteContentNotice,
  formatNoteDate,
  formatNoteDateFallback,
  formatNotePlaceholder,
  formatNoteRow,
  formatNoteSyncNotice,
  formatNoteTitle,
  formatNoteType,
  resolveNoteListContentState,
  resolveNoteRowContentState,
  resolveNoteTypeChipTone,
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
    expect(formatNoteType('TEXT')).toBe(COPY.notes.textType);
    expect(formatNoteType('CHECKLIST')).toBe(COPY.notes.checklistType);
  });

  it('does not disguise an unknown type as a known one', () => {
    expect(formatNoteType('UNSUPPORTED')).toBe(COPY.notes.unknownType);
  });
});

describe('formatNoteDate', () => {
  it('formats the instant in the English locale', () => {
    expect(formatNoteDate('2026-01-01T00:00:00.000Z', UTC)).toBe('Jan 1, 2026');
    expect(formatNoteDate('2025-12-31T23:00:00.000Z', UTC)).toBe('Dec 31, 2025');
  });

  it('is deterministic for the same instant', () => {
    const value = '2026-03-09T05:00:00.000Z';

    expect(formatNoteDate(value, UTC)).toBe(formatNoteDate(value, UTC));
  });

  it('never returns an empty string for a broken timestamp', () => {
    expect(formatNoteDate('', UTC)).toBe(COPY.notes.dateUnknown);
    expect(formatNoteDate('not-a-date', UTC)).toBe(COPY.notes.dateUnknown);
  });

  it('has a deterministic fallback without Intl', () => {
    expect(formatNoteDateFallback(Date.parse('2026-01-01T00:00:00.000Z'))).toBe('01/01/2026');
    expect(formatNoteDateFallback(Date.parse('2025-12-31T23:59:59.000Z'))).toBe('12/31/2025');
  });
});

describe('formatNotePlaceholder', () => {
  it('is built from the type and the date', () => {
    expect(formatNotePlaceholder(makeNote({ type: 'TEXT' }), UTC)).toBe(
      COPY.notes.placeholder(COPY.notes.textType, 'Jan 1, 2026'),
    );
    expect(formatNotePlaceholder(makeNote({ type: 'CHECKLIST' }), UTC)).toBe(
      COPY.notes.placeholder(COPY.notes.checklistType, 'Jan 1, 2026'),
    );
  });

  it('is never empty, even for an unknown type or a broken date', () => {
    expect(formatNotePlaceholder(makeNote({ type: 'UNSUPPORTED' }), UTC)).not.toBe('');
    expect(formatNotePlaceholder(makeNote({ updatedAt: '' }), UTC)).toBe(
      COPY.notes.placeholder(COPY.notes.textType, COPY.notes.dateUnknown),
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
    const placeholder = COPY.notes.placeholder(COPY.notes.textType, 'Jan 1, 2026');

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

  it('distinguishes "not downloaded yet" from "network required"', () => {
    const missing = formatNoteContentNotice('missing');
    const unavailable = formatNoteContentNotice('unavailable');

    expect(missing).toEqual({
      testID: 'note-row-content-missing',
      text: COPY.notes.contentNotLoaded,
    });
    expect(unavailable).toEqual({
      testID: 'note-row-content-unavailable',
      text: COPY.notes.contentNotLoadedOffline,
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

    // E6-S6: у строки появилось третье решение — пометка синхронизации. Без
    // состояния синхронизации она `null`: «проблем нет» не рисуется.
    expect(view).toEqual({ title: 'План на неделю', notice: null, syncNotice: null });
  });

  it('shows the placeholder and the notice when the content is missing', () => {
    const view = formatNoteRow(makeNote({ title: null }), 'missing', UTC);

    expect(view.title).toBe(COPY.notes.placeholder(COPY.notes.textType, 'Jan 1, 2026'));
    expect(view.notice?.testID).toBe('note-row-content-missing');
  });

  it('shows the placeholder and the network notice when the content is unavailable', () => {
    const view = formatNoteRow(makeNote({ title: null }), 'unavailable', UTC);

    expect(view.title).toBe(COPY.notes.placeholder(COPY.notes.textType, 'Jan 1, 2026'));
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
 * Состояние строки по отметке и факту снимка (E3H-S2, AC1).
 *
 * Раньше непустой `notes.title` или запись заголовка в сессии давали `loaded`
 * без снимка. Это ложь: title отстаёт от снимка (AD-26) и переживает вытеснение.
 * Теперь порядок один: отметка, затем снимок, иначе `missing`.
 */
describe('resolveNoteRowContentState', () => {
  it('is "unavailable" when marked, even if a snapshot exists and the title is not empty', () => {
    const state = resolveNoteRowContentState({ unavailable: true, hasSnapshot: true });
    const view = formatNoteRow(makeNote({ title: 'Живой заголовок' }), state, UTC);

    expect(state).toBe('unavailable');
    expect(view.notice?.testID).toBe('note-row-content-unavailable');
    expect(view.notice?.testID).not.toBe('note-row-content-missing');
    expect(view.title).toBe('Живой заголовок');
  });

  it('is "loaded" with a placeholder and no missing notice when a snapshot exists and the title is blank', () => {
    const state = resolveNoteRowContentState({ unavailable: false, hasSnapshot: true });

    expect(state).toBe('loaded');

    for (const title of [null, '', '   ']) {
      const note = makeNote({ title });
      const view = formatNoteRow(note, state, UTC);

      expect(view.notice).toBeNull();
      expect(view.title).toBe(formatNotePlaceholder(note, UTC));
      expect(view.title).toBe(COPY.notes.placeholder(COPY.notes.textType, 'Jan 1, 2026'));
    }
  });

  it('is "missing" when there is no snapshot, even if the title is not empty (was "loaded" by title)', () => {
    const state = resolveNoteRowContentState({ unavailable: false, hasSnapshot: false });
    const view = formatNoteRow(makeNote({ title: 'Старый заголовок' }), state, UTC);

    expect(state).toBe('missing');
    expect(view.notice?.testID).toBe('note-row-content-missing');
    expect(view.title).toBe('Старый заголовок');
  });

  it('is "missing" when there is no mark and no snapshot', () => {
    const state = resolveNoteRowContentState({ unavailable: false, hasSnapshot: false });
    const view = formatNoteRow(makeNote({ title: null }), state, UTC);

    expect(state).toBe('missing');
    expect(view.notice?.testID).toBe('note-row-content-missing');
    expect(view.title).toBe(COPY.notes.placeholder(COPY.notes.textType, 'Jan 1, 2026'));
  });

  it('agrees with the notice table: every state has a defined notice or none', () => {
    for (const state of ['loaded', 'missing', 'unavailable'] as const) {
      const notice = formatNoteContentNotice(state);

      expect(state === 'loaded' ? notice === null : notice !== null).toBe(true);
    }
  });
});

/**
 * Решение строки списка до пометки (E3H-S2).
 *
 * Title в функцию не входит. Пакет чужого workspace и pending не дают `missing`.
 * Ключ учитывается только как пара `(noteId, generation)`.
 */
describe('resolveNoteListContentState', () => {
  it('is unavailable when marked, even if this generation has a key', () => {
    expect(
      resolveNoteListContentState({
        unavailable: true,
        packReady: true,
        pending: false,
        hasKey: true,
      }),
    ).toBe('unavailable');
  });

  it('is loaded for this generation key; a blank title is not an input and has no missing notice', () => {
    const state = resolveNoteListContentState({
      unavailable: false,
      packReady: true,
      pending: false,
      hasKey: true,
    });

    expect(state).toBe('loaded');

    for (const title of [null, '', '   ']) {
      const note = makeNote({ title });
      const view = formatNoteRow(note, state, UTC);

      expect(view.notice).toBeNull();
      expect(view.title).toBe(formatNotePlaceholder(note, UTC));
    }
  });

  it('is missing without a key even when the title is not empty (title is not an input)', () => {
    const state = resolveNoteListContentState({
      unavailable: false,
      packReady: true,
      pending: false,
      hasKey: false,
    });
    const view = formatNoteRow(makeNote({ title: 'Старый заголовок' }), state, UTC);

    expect(state).toBe('missing');
    expect(view.notice?.testID).toBe('note-row-content-missing');
    expect(view.title).toBe('Старый заголовок');
  });

  it('is not missing while the pack is not ready for this workspace', () => {
    expect(
      resolveNoteListContentState({
        unavailable: false,
        packReady: false,
        pending: false,
        hasKey: false,
      }),
    ).not.toBe('missing');
  });

  it('is not missing while the note id is pending a snapshot read', () => {
    expect(
      resolveNoteListContentState({
        unavailable: false,
        packReady: true,
        pending: true,
        hasKey: false,
      }),
    ).not.toBe('missing');
  });

  it('is missing when the only key is another generation', () => {
    const keys = new Set(['note-1\u00001']);
    const hasKey = keys.has('note-1\u00002');

    expect(hasKey).toBe(false);
    expect(
      resolveNoteListContentState({
        unavailable: false,
        packReady: true,
        pending: false,
        hasKey,
      }),
    ).toBe('missing');
  });
});

/**
 * Пометка синхронизации в строке (E6-S6, AC7).
 *
 * Доказывается то, что требует приёмка: конфликт и «не сохранено» различимы по
 * `testID`, код отказа показывается без разбора `detail`, команда в очереди и
 * отсутствие проблем ничего не показывают, и решение принимает эта функция, а не
 * JSX-ветвление по `problem`.
 */
describe('formatNoteSyncNotice (E6-S6, AC7)', () => {
  const conflictState: NoteSyncState = {
    kind: 'conflict',
    entityId: 'note-1',
    commandId: 'cmd-1',
    type: 'DELETE_NOTE',
    conflict: {
      entityId: 'note-1',
      currentVersion: 3,
      fields: [{ path: 'title', base: 'a', local: 'b', remote: 'c' }],
    },
    resolution: { resolvable: true },
  };

  it('shows "conflict" for a parked note and keeps a stable testID', () => {
    const notice = formatNoteSyncNotice(conflictState);

    expect(notice?.testID).toBe('note-row-conflict');
    expect(notice?.text).toBe(COPY.notes.conflict);
  });

  it('shows "not saved" together with the typed code', () => {
    const notice = formatNoteSyncNotice({
      kind: 'unsaved',
      entityId: 'note-1',
      commandId: 'cmd-1',
      type: 'DELETE_NOTE',
      code: 'FORBIDDEN',
    });

    expect(notice?.testID).toBe('note-row-unsaved');
    expect(notice?.text).toContain(COPY.notes.unsaved);
    expect(notice?.text).toContain('FORBIDDEN');
  });

  it('shows "not saved" without inventing a code when the run did not say', () => {
    const notice = formatNoteSyncNotice({
      kind: 'unsaved',
      entityId: 'note-1',
      commandId: 'cmd-1',
      type: 'DELETE_NOTE',
      code: null,
    });

    expect(notice?.text).toBe(COPY.notes.unsaved);
  });

  it('shows nothing for a queued command, for no state and for an unknown kind', () => {
    expect(
      formatNoteSyncNotice({
        kind: 'pending',
        entityId: 'note-1',
        commandId: 'cmd-1',
        type: 'DELETE_NOTE',
      }),
    ).toBeNull();
    expect(formatNoteSyncNotice(null)).toBeNull();
    expect(formatNoteSyncNotice(undefined)).toBeNull();
  });

  it('carries the notice into the row view and distinguishes it from the content notice', () => {
    const view = formatNoteRow(
      makeNote({ title: 'План' }),
      'loaded',
      UTC,
      conflictState,
    );

    expect(view.notice).toBeNull();
    expect(view.syncNotice?.testID).toBe(NOTE_ROW_SYNC_NOTICES.conflict.testID);
    expect(view.title).toBe('План');
  });

  it('keeps the two testIDs distinct and non-empty: they are the device contract', () => {
    expect(NOTE_ROW_SYNC_NOTICES.conflict.testID).toBe('note-row-conflict');
    expect(NOTE_ROW_SYNC_NOTICES.unsaved.testID).toBe('note-row-unsaved');
    expect(NOTE_ROW_SYNC_NOTICES.conflict.testID).not.toBe(
      NOTE_ROW_SYNC_NOTICES.unsaved.testID,
    );
    expect(NOTE_ROW_SYNC_NOTICES.conflict.text.trim()).not.toBe('');
    expect(NOTE_ROW_SYNC_NOTICES.unsaved.text.trim()).not.toBe('');
  });
});

/*
 * Карточка сетки (CAP-3; `page-layouts.md`, «Список заметок»).
 *
 * Проверяется то, что видит пользователь: заголовок не пустой, начало текста не
 * повторяет заголовок, обе пометки на месте, дата отформатирована, а чип типа
 * получает тон, который проходит контраст.
 */
describe('formatNoteCard (CAP-3)', () => {
  it('uses the downloaded title and shows the body as a preview', () => {
    const view = formatNoteCard({
      note: makeNote(),
      title: 'План',
      preview: 'Первая строка текста',
      contentState: 'loaded',
    });

    expect(view.title).toBe('План');
    expect(view.preview).toBe('Первая строка текста');
    expect(view.notice).toBeNull();
    expect(view.date).toBe(formatNoteDate('2026-01-01T00:00:00.000Z'));
  });

  it('falls back to the existing "type and date" placeholder instead of an empty line', () => {
    for (const title of [null, undefined, '', '   ']) {
      const view = formatNoteCard({
        note: makeNote({ type: 'CHECKLIST' }),
        title,
        preview: '',
        contentState: 'missing',
      });

      expect(view.title, JSON.stringify(title)).toBe(
        formatNotePlaceholder(makeNote({ type: 'CHECKLIST' })),
      );
      expect(view.title).not.toBe('');
      expect(view.title).toContain(formatNoteType('CHECKLIST'));
    }
  });

  it('promotes the body to the title and does not repeat it as a preview', () => {
    const view = formatNoteCard({
      note: makeNote(),
      title: '   ',
      preview: '  Первая строка текста  ',
      contentState: 'missing',
    });

    expect(view.title).toBe('Первая строка текста');
    expect(view.preview).toBeNull();
    // Контент прочитан (текст есть) — пометки «не загружен» быть не может.
    expect(view.notice).toBeNull();
  });

  it('keeps the content notice when the body is not downloaded yet', () => {
    const view = formatNoteCard({
      note: makeNote(),
      title: null,
      preview: '',
      contentState: 'unavailable',
    });

    expect(view.notice).toBe(NOTE_ROW_CONTENT_NOTICES.unavailable);
    expect(view.notice?.testID).toBe('note-row-content-unavailable');
  });

  it('carries the sync notice separately from the content notice', () => {
    const view = formatNoteCard({
      note: makeNote({ title: 'План' }),
      contentState: 'loaded',
      sync: {
        kind: 'conflict',
        entityId: 'note-1',
        commandId: 'cmd-1',
        type: 'DELETE_NOTE',
        conflict: { entityId: 'note-1', currentVersion: 3, fields: [] },
        resolution: { resolvable: true },
      },
    });

    expect(view.notice).toBeNull();
    expect(view.syncNotice?.testID).toBe(NOTE_ROW_SYNC_NOTICES.conflict.testID);
    expect(view.syncNotice?.text).toBe(COPY.notes.conflict);
  });
});

describe('resolveNoteTypeChipTone (CAP-3, «Чипы»)', () => {
  it('gives TEXT the accent fill and CHECKLIST the neutral one', () => {
    expect(resolveNoteTypeChipTone('TEXT')).toBe('accent');
    expect(resolveNoteTypeChipTone('CHECKLIST')).toBe('success-outline');
    expect(resolveNoteTypeChipTone('TEXT')).not.toBe(resolveNoteTypeChipTone('CHECKLIST'));
  });

  it('does not disguise an unknown type as one of the two known kinds', () => {
    expect(resolveNoteTypeChipTone('UNSUPPORTED')).toBe('neutral');
  });
});

describe('E11-S6: NOTE_BUSY в строке списка', () => {
  it('shows the delete-blocked copy with the note-delete-blocked testID', () => {
    const notice = formatNoteSyncNotice({
      kind: 'unsaved',
      code: 'NOTE_BUSY',
    } as NoteSyncState);

    expect(notice).toEqual({
      testID: 'note-delete-blocked',
      text: COPY.notes.deleteBlockedByEditing,
      tone: 'danger',
    });
  });
});
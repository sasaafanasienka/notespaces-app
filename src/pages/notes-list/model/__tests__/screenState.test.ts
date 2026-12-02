import { describe, expect, it } from 'vitest';

import type {
  NoteProjection,
  NoteSyncState,
  NotesListFailureKind,
  NotesListStatus,
} from '@/entities/note';
import type { SessionState } from '@/entities/session';
import type { PersonalWorkspaceStatus } from '@/entities/workspace';
import { COPY } from '@/shared/config';
import {
  NOTES_LIST_FOLDER_TEXTS,
  NOTES_LIST_MIN_SKELETONS,
  NOTES_LIST_RESTART_MESSAGE,
  NOTES_LIST_RESTART_TITLE,
  formatNotesSyncStatus,
  resolveConflictSheet,
  resolveNotesFolderBadge,
  resolveNotesListFlashItems,
  resolveNotesListScreen,
  resolveRowPress,
  shouldHoldNotesListForLocalHydrate,
  toConflictSheetConflict,
  type NotesListScreenInput,
  type NotesListScreenKind,
} from '../screenState';

/**
 * «Состояние сессии + состояние списка → экран» (AC3).
 *
 * Тест без рендера: в закреплённом стеке нет `react-test-renderer`, поэтому
 * правило «`DEGRADED` не уводит на вход, а `REJECTED` уводит» проверяется на
 * чистой функции. Перебираются **все** комбинации входов, а не выбранные: именно
 * пропущенная комбинация дала бы «пустой список с ошибкой» вместо экрана входа.
 */

const SESSION_STATES: readonly SessionState[] = [
  'AUTHENTICATED',
  'DEGRADED',
  'REJECTED',
  'LOGGED_OUT',
];

const WORKSPACE_STATUSES: readonly PersonalWorkspaceStatus[] = [
  'resolving',
  'ready',
  'missing',
  'error',
];

const LIST_STATUSES: readonly NotesListStatus[] = ['loading', 'ready', 'empty', 'error'];

/**
 * Виды отказа (E3H-S4, AC2): `null` — отказа нет, `retry` — повторяемый,
 * `restart-required` — терминальный. Перебираются все три на всех состояниях,
 * чтобы терминальный вид не «протёк» на успешное чтение.
 */
const LIST_FAILURE_KINDS: readonly (NotesListFailureKind | null)[] = [
  null,
  'retry',
  'restart-required',
];

interface Combo {
  readonly input: NotesListScreenInput;
  readonly kind: NotesListScreenKind;
}

function allCombos(): readonly Combo[] {
  const combos: Combo[] = [];

  for (const restoring of [false, true]) {
    for (const sessionState of SESSION_STATES) {
      for (const workspaceStatus of WORKSPACE_STATUSES) {
        for (const listStatus of LIST_STATUSES) {
          for (const listFailureKind of LIST_FAILURE_KINDS) {
            const input: NotesListScreenInput = {
              restoring,
              sessionState,
              workspaceStatus,
              listStatus,
              listFailureKind,
            };

            combos.push({ input, kind: resolveNotesListScreen(input).kind });
          }
        }
      }
    }
  }

  return combos;
}

function screenOf(overrides: Partial<NotesListScreenInput> = {}) {
  return resolveNotesListScreen({
    restoring: false,
    sessionState: 'AUTHENTICATED',
    workspaceStatus: 'ready',
    listStatus: 'ready',
    ...overrides,
  });
}

describe('resolveNotesListScreen — ключевые сценарии AC3', () => {
  it('shows at least eight skeletons while the first page loads', () => {
    const screen = screenOf({ listStatus: 'loading' });

    expect(screen.kind).toBe('loading');
    expect(screen.skeletonCount).toBeGreaterThanOrEqual(8);
    expect(screen.skeletonCount).toBe(NOTES_LIST_MIN_SKELETONS);
  });

  it('holds list rows for local hydrate; trash and ready hydrate do not gate', () => {
    expect(
      shouldHoldNotesListForLocalHydrate({
        mode: 'list',
        screenKind: 'list',
        localHydrateReady: false,
      }),
    ).toBe(true);

    expect(
      shouldHoldNotesListForLocalHydrate({
        mode: 'list',
        screenKind: 'list',
        localHydrateReady: true,
      }),
    ).toBe(false);

    expect(
      shouldHoldNotesListForLocalHydrate({
        mode: 'trash',
        screenKind: 'trash-list',
        localHydrateReady: false,
      }),
    ).toBe(false);

    expect(
      shouldHoldNotesListForLocalHydrate({
        mode: 'list',
        screenKind: 'loading',
        localHydrateReady: false,
      }),
    ).toBe(false);
  });

  it('resolveNotesListFlashItems: hold → min skeletons; ready → note-rows', () => {
    const row = {
      id: '01JNOTEFLASH00000000000001',
      workspaceId: 'ws',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: 1,
      version: 1,
      updatedAt: '2026-11-19T00:00:00.000Z',
      title: null,
    } as NoteProjection;

    const held = resolveNotesListFlashItems({
      screenKind: 'list',
      skeletonCount: 0,
      holdForLocalHydrate: true,
      mode: 'list',
      drafts: [],
      rows: [row],
      loadingMore: false,
      loadMoreSkeletonCount: 3,
    });

    expect(held).toHaveLength(NOTES_LIST_MIN_SKELETONS);
    expect(held.every((item) => item.kind === 'skeleton')).toBe(true);

    const ready = resolveNotesListFlashItems({
      screenKind: 'list',
      skeletonCount: 0,
      holdForLocalHydrate: false,
      mode: 'list',
      drafts: [],
      rows: [row],
      loadingMore: false,
      loadMoreSkeletonCount: 3,
    });

    expect(ready).toEqual([
      { kind: 'note', id: row.id, note: row, draft: false },
    ]);
  });

  it('resolveNotesListFlashItems: догрузка добавляет скелетоны в тот же список', () => {
    const row = {
      id: '01JNOTEFLASH00000000000002',
      workspaceId: 'ws',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: 1,
      version: 1,
      updatedAt: '2026-11-19T00:00:00.000Z',
      title: null,
    } as NoteProjection;

    const loading = resolveNotesListFlashItems({
      screenKind: 'list',
      skeletonCount: 0,
      holdForLocalHydrate: false,
      mode: 'list',
      drafts: [],
      rows: [row],
      loadingMore: true,
      loadMoreSkeletonCount: 3,
    });

    // Прочитанное остаётся на месте, хвост — скелетоны: сетка не схлопывается и
    // карточки не «прыгают» в момент догрузки.
    expect(loading[0]).toEqual({ kind: 'note', id: row.id, note: row, draft: false });
    expect(loading).toHaveLength(4);
    expect(loading.slice(1).every((item) => item.kind === 'skeleton')).toBe(true);
    expect(loading.slice(1).map((item) => item.id)).toEqual([
      'more-skeleton-1',
      'more-skeleton-2',
      'more-skeleton-3',
    ]);
  });

  it('shows the loading state while the workspace is still resolving', () => {
    const screen = screenOf({ workspaceStatus: 'resolving', listStatus: 'ready' });

    expect(screen.kind).toBe('loading');
    expect(screen.skeletonCount).toBeGreaterThanOrEqual(8);
  });

  it('treats an empty workspace as a state, not as an error', () => {
    const screen = screenOf({ listStatus: 'empty' });

    expect(screen.kind).toBe('empty');
    expect(screen.canRetry).toBe(false);
  });

  it('gives the list error a retry', () => {
    const screen = screenOf({ listStatus: 'error' });

    expect(screen.kind).toBe('error');
    expect(screen.canRetry).toBe(true);
  });

  it('shows a restart-required screen without a retry (E3H-S4, AC2)', () => {
    const screen = screenOf({ listStatus: 'error', listFailureKind: 'restart-required' });

    expect(screen.kind).toBe('restart-required');
    expect(screen.canRetry).toBe(false);
    // Текст прямо говорит про перезапуск, а не «не удалось загрузить».
    expect(NOTES_LIST_RESTART_TITLE.toLowerCase()).toContain('restart');
    expect(NOTES_LIST_RESTART_MESSAGE.toLowerCase()).toContain('restart');
    expect(NOTES_LIST_RESTART_MESSAGE.toLowerCase()).toContain('not help');
  });

  it('keeps the retryable error for an explicit retry kind (E3H-S4, AC2)', () => {
    const screen = screenOf({ listStatus: 'error', listFailureKind: 'retry' });

    expect(screen.kind).toBe('error');
    expect(screen.canRetry).toBe(true);
  });

  it('does not give the missing workspace a retry: повтор не поможет', () => {
    const screen = screenOf({ workspaceStatus: 'missing' });

    expect(screen.kind).toBe('workspace-missing');
    expect(screen.canRetry).toBe(false);
  });

  it('gives the workspace error a retry', () => {
    const screen = screenOf({ workspaceStatus: 'error' });

    expect(screen.kind).toBe('workspace-error');
    expect(screen.canRetry).toBe(true);
  });

  it('shows the degraded banner and still shows the list in DEGRADED', () => {
    const screen = screenOf({ sessionState: 'DEGRADED' });

    expect(screen.kind).toBe('list');
    expect(screen.showDegradedBanner).toBe(true);
    expect(screen.showSignOut).toBe(true);
  });

  it('keeps DEGRADED readable when the list is empty or failed', () => {
    for (const listStatus of LIST_STATUSES) {
      const screen = screenOf({ sessionState: 'DEGRADED', listStatus });

      expect(screen.kind).not.toBe('sign-in');
      expect(screen.showDegradedBanner).toBe(true);
    }
  });

  it('sends REJECTED to the sign-in screen instead of an empty list', () => {
    for (const workspaceStatus of WORKSPACE_STATUSES) {
      for (const listStatus of LIST_STATUSES) {
        const screen = screenOf({ sessionState: 'REJECTED', workspaceStatus, listStatus });

        expect(screen.kind).toBe('sign-in');
        expect(screen.kind).not.toBe('empty');
        expect(screen.kind).not.toBe('error');
        expect(screen.showSignOut).toBe(false);
      }
    }
  });

  it('offers sign-out only in AUTHENTICATED and DEGRADED', () => {
    expect(screenOf({ sessionState: 'AUTHENTICATED' }).showSignOut).toBe(true);
    expect(screenOf({ sessionState: 'DEGRADED' }).showSignOut).toBe(true);
    expect(screenOf({ sessionState: 'REJECTED' }).showSignOut).toBe(false);
    expect(screenOf({ sessionState: 'LOGGED_OUT' }).showSignOut).toBe(false);
    expect(screenOf({ restoring: true }).showSignOut).toBe(false);
  });

  it('shows skeletons, not a sign-in screen, while the session is restoring', () => {
    for (const sessionState of SESSION_STATES) {
      const screen = screenOf({ restoring: true, sessionState });

      expect(screen.kind).toBe('restoring');
      expect(screen.skeletonCount).toBeGreaterThanOrEqual(8);
    }
  });

  it('treats an unknown session state as "sign-in needed"', () => {
    const screen = resolveNotesListScreen({
      restoring: false,
      sessionState: 'EXPIRED' as SessionState,
      workspaceStatus: 'ready',
      listStatus: 'ready',
    });

    expect(screen.kind).toBe('sign-in');
  });
});

describe('resolveNotesListScreen — инварианты на всех комбинациях', () => {
  const combos = allCombos();

  it('covers the whole input space', () => {
    expect(combos).toHaveLength(
      2 *
        SESSION_STATES.length *
        WORKSPACE_STATUSES.length *
        LIST_STATUSES.length *
        LIST_FAILURE_KINDS.length,
    );
    expect(combos).toHaveLength(384);
  });

  it('never sends DEGRADED to the sign-in screen', () => {
    for (const { input, kind } of combos) {
      if (input.restoring || input.sessionState !== 'DEGRADED') continue;

      expect(kind).not.toBe('sign-in');
    }
  });

  it('never shows data without a usable session', () => {
    for (const { input, kind } of combos) {
      const usable = input.sessionState === 'AUTHENTICATED' || input.sessionState === 'DEGRADED';

      if (input.restoring || usable) continue;

      expect(kind).toBe('sign-in');
    }
  });

  it('shows the list only when the workspace and the page are ready', () => {
    for (const { input, kind } of combos) {
      if (kind !== 'list') continue;

      expect(input.restoring).toBe(false);
      expect(input.workspaceStatus).toBe('ready');
      expect(input.listStatus).toBe('ready');
      expect(['AUTHENTICATED', 'DEGRADED']).toContain(input.sessionState);
    }
  });

  it('gives skeletons to loading kinds and none elsewhere', () => {
    for (const { input, kind } of combos) {
      const screen = resolveNotesListScreen(input);
      const loads = kind === 'loading' || kind === 'restoring';

      expect(screen.skeletonCount === 0).toBe(!loads);

      if (loads) {
        expect(screen.skeletonCount).toBeGreaterThanOrEqual(8);
      }
    }
  });

  it('shows the degraded banner exactly in DEGRADED on a usable screen', () => {
    for (const { input } of combos) {
      const screen = resolveNotesListScreen(input);
      const expected = !input.restoring && input.sessionState === 'DEGRADED';

      expect(screen.showDegradedBanner).toBe(expected);
    }
  });

  it('keeps sign-out aligned with the session state', () => {
    for (const { input } of combos) {
      const screen = resolveNotesListScreen(input);
      const expected =
        !input.restoring &&
        (input.sessionState === 'AUTHENTICATED' || input.sessionState === 'DEGRADED');

      expect(screen.showSignOut).toBe(expected);
    }
  });

  it('gives a retry only to the two retryable error kinds', () => {
    for (const { input } of combos) {
      const screen = resolveNotesListScreen(input);
      const errorKind = screen.kind === 'error' || screen.kind === 'workspace-error';

      expect(screen.canRetry).toBe(errorKind);
    }
  });

  it('shows the restart-required screen only for a terminal list error', () => {
    for (const { input, kind } of combos) {
      const expected =
        !input.restoring &&
        (input.sessionState === 'AUTHENTICATED' || input.sessionState === 'DEGRADED') &&
        input.workspaceStatus === 'ready' &&
        input.listStatus === 'error' &&
        input.listFailureKind === 'restart-required';

      expect(kind === 'restart-required').toBe(expected);
    }
  });

  it('reaches every kind the screen can show', () => {
    const kinds = new Set(combos.map(({ kind }) => kind));

    expect(kinds).toEqual(
      new Set<NotesListScreenKind>([
        'restoring',
        'sign-in',
        'loading',
        'workspace-missing',
        'workspace-error',
        'empty',
        'error',
        'restart-required',
        'list',
      ]),
    );
  });
});

/**
 * Конфликт и «не сохранено» на экране списка (E6-S6, AC6, AC7).
 *
 * Проверяется без рендера: нажатие по строке, видимость листа и перевод снимка в
 * пропсы виджета. Закрытие листа обязано не менять снимок: `PARKED` снимает только
 * резолюция, а не закрытие окна.
 */
describe('конфликты в списке (E6-S6)', () => {
  const conflict: NoteSyncState = {
    kind: 'conflict',
    entityId: 'note-1',
    commandId: 'cmd-1',
    type: 'DELETE_NOTE',
    conflict: {
      entityId: 'note-1',
      currentVersion: 5,
      fields: [{ path: 'title', base: 'a', local: 'b', remote: 'c' }],
    },
    resolution: { resolvable: true },
  };
  const unsaved: NoteSyncState = {
    kind: 'unsaved',
    entityId: 'note-2',
    commandId: 'cmd-2',
    type: 'DELETE_NOTE',
    code: 'FORBIDDEN',
  };
  const pending: NoteSyncState = {
    kind: 'pending',
    entityId: 'note-3',
    commandId: 'cmd-3',
    type: 'DELETE_NOTE',
  };

  it('opens the sheet only for a conflicted note and the note otherwise', () => {
    expect(resolveRowPress(conflict)).toBe('open-sheet');
    expect(resolveRowPress(unsaved)).toBe('open-note');
    expect(resolveRowPress(pending)).toBe('open-note');
    expect(resolveRowPress(undefined)).toBe('open-note');
  });

  it('shows the sheet only while the entity still has a conflict', () => {
    const states = new Map<string, NoteSyncState>([
      ['note-1', conflict],
      ['note-2', unsaved],
    ]);

    expect(resolveConflictSheet({ states, openEntityId: null })).toEqual({
      visible: false,
      conflict: null,
    });
    expect(resolveConflictSheet({ states, openEntityId: 'note-1' })).toEqual({
      visible: true,
      conflict,
    });
    // Открытый ид, у которого конфликта уже нет (разрешили или вычистили), лист не
    // показывает: устаревший конфликт хуже закрытого листа.
    expect(resolveConflictSheet({ states, openEntityId: 'note-2' })).toEqual({
      visible: false,
      conflict: null,
    });
    expect(resolveConflictSheet({ states, openEntityId: 'note-absent' })).toEqual({
      visible: false,
      conflict: null,
    });
  });

  it('closing the sheet changes no state: PARKED is released only by resolution', () => {
    const states = new Map<string, NoteSyncState>([['note-1', conflict]]);
    const open = resolveConflictSheet({ states, openEntityId: 'note-1' });
    const closed = resolveConflictSheet({ states, openEntityId: null });

    expect(open.visible).toBe(true);
    expect(closed.visible).toBe(false);
    // Тот же объект карты и то же состояние конфликта: закрытие — это флаг UI.
    expect(closed.conflict).toBeNull();
    expect(states.get('note-1')).toBe(conflict);
    expect(open.conflict).toBe(conflict);
  });

  it('translates the public snapshot into the sheet input without losing fields', () => {
    const input = toConflictSheetConflict(conflict);

    expect(input).toEqual({
      entityId: 'note-1',
      currentVersion: 5,
      fields: [{ path: 'title', base: 'a', local: 'b', remote: 'c' }],
      resolvable: true,
      blockedReason: null,
    });
  });

  it('keeps an unparsable conflict visible with its named reason', () => {
    const broken: NoteSyncState = {
      ...conflict,
      conflict: null,
      resolution: { resolvable: false, reason: 'INVALID_CONFLICT' },
    };
    const input = toConflictSheetConflict(broken);

    expect(input.currentVersion).toBeNull();
    expect(input.fields).toEqual([]);
    expect(input.resolvable).toBe(false);
    expect(input.blockedReason).toBe('INVALID_CONFLICT');
  });
});

/*
 * Индикатор прогона синхронизации (E6-S7, AC3).
 *
 * Проверяется без рендера: подпись, тон и доступность кнопки — решение чистой
 * модели. Ни текста заметки, ни payload во входе нет и быть не может (AD-39).
 */
describe('индикатор синхронизации (E6-S7, AC3)', () => {
  it('во время прогона кнопка недоступна, подпись нейтральна', () => {
    const view = formatNotesSyncStatus({
      running: true,
      runs: 0,
      lastOutcome: null,
      lastSkip: null,
      lastFailureCode: null,
    });

    expect(view.label).toBe(COPY.notes.syncRunning);
    expect(view.canSync).toBe(false);
    expect(view.tone).toBe('muted');
  });

  it('отказ показывает код и разрешает повтор', () => {
    const view = formatNotesSyncStatus({
      running: false,
      runs: 1,
      lastOutcome: 'failed',
      lastSkip: null,
      lastFailureCode: 'INITIAL_SYNC_REQUIRED',
    });

    expect(view.label).toContain('INITIAL_SYNC_REQUIRED');
    expect(view.tone).toBe('danger');
    expect(view.canSync).toBe(true);
  });

  it('пропуск без принципала объясняет причину и не предлагает жест', () => {
    const view = formatNotesSyncStatus({
      running: false,
      runs: 1,
      lastOutcome: 'skipped',
      lastSkip: 'no-principal',
      lastFailureCode: null,
    });

    expect(view.label).toContain(COPY.notes.syncUnavailableNoUser);
    expect(view.canSync).toBe(false);
  });

  it('пропуск в DEGRADED не путается с отсутствием пользователя', () => {
    const view = formatNotesSyncStatus({
      running: false,
      runs: 1,
      lastOutcome: 'skipped',
      lastSkip: 'not-authenticated',
      lastFailureCode: null,
    });

    expect(view.label).toContain(COPY.notes.syncUnavailableOffline);
    expect(view.canSync).toBe(false);
  });

  it('завершённый прогон и отсутствие прогонов различимы', () => {
    expect(
      formatNotesSyncStatus({
        running: false,
        runs: 2,
        lastOutcome: 'completed',
        lastSkip: null,
        lastFailureCode: null,
      }).label,
    ).toBe(COPY.notes.synced);

    expect(
      formatNotesSyncStatus({
        running: false,
        runs: 0,
        lastOutcome: null,
        lastSkip: null,
        lastFailureCode: null,
      }).label,
    ).toBe(COPY.notes.notSynced);
  });

  it('отброшенный результат называет причину, а не молчит', () => {
    const view = formatNotesSyncStatus({
      running: false,
      runs: 1,
      lastOutcome: 'discarded',
      lastSkip: null,
      lastFailureCode: null,
    });

    expect(view.label).toContain(COPY.notes.syncDiscarded);
    expect(view.canSync).toBe(true);
  });
});
describe('корзина: режим экрана (E6-S8, AC6; AD-46)', () => {
  const base = {
    restoring: false,
    sessionState: 'AUTHENTICATED' as const,
    workspaceStatus: 'ready' as const,
    listFailureKind: null,
  };

  it('пустая корзина — состояние, а не ошибка', () => {
    const screen = resolveNotesListScreen({ ...base, listStatus: 'empty', mode: 'trash' });

    expect(screen.kind).toBe('trash-empty');
    expect(screen.canRetry).toBe(false);
  });

  it('непустая корзина — список, и он не становится ошибкой без сети', () => {
    const screen = resolveNotesListScreen({ ...base, listStatus: 'ready', mode: 'trash' });

    expect(screen.kind).toBe('trash-list');
    expect(screen.canRetry).toBe(false);
  });

  it('корзина не ждёт резолва области: missing/error не дают workspace-missing', () => {
    for (const workspaceStatus of ['missing', 'error', 'resolving'] as const) {
      expect(
        resolveNotesListScreen({ ...base, workspaceStatus, listStatus: 'ready', mode: 'trash' }),
      ).toMatchObject({ kind: 'trash-list', canRetry: false });

      expect(
        resolveNotesListScreen({ ...base, workspaceStatus, listStatus: 'empty', mode: 'trash' }),
      ).toMatchObject({ kind: 'trash-empty', canRetry: false });
    }
  });

  it('пока корзина читается, экран показывает скелетоны, а не пустоту', () => {
    const screen = resolveNotesListScreen({
      ...base,
      workspaceStatus: 'missing',
      listStatus: 'loading',
      mode: 'trash',
    });

    expect(screen.kind).toBe('loading');
    expect(screen.skeletonCount).toBe(NOTES_LIST_MIN_SKELETONS);
  });

  it('DEGRADED показывает данные корзины с баннером, а не ошибку', () => {
    const screen = resolveNotesListScreen({
      ...base,
      sessionState: 'DEGRADED',
      listStatus: 'ready',
      mode: 'trash',
    });

    expect(screen.kind).toBe('trash-list');
    expect(screen.showDegradedBanner).toBe(true);
    expect(screen.showSignOut).toBe(true);
  });

  it('отказ чтения корзины типизирован: у повтора и перезапуска разные экраны', () => {
    const retry = resolveNotesListScreen({
      ...base,
      listStatus: 'error',
      listFailureKind: 'retry',
      mode: 'trash',
    });
    const restart = resolveNotesListScreen({
      ...base,
      listStatus: 'error',
      listFailureKind: 'restart-required',
      mode: 'trash',
    });

    expect(retry.kind).toBe('error');
    expect(retry.canRetry).toBe(true);
    expect(restart.kind).toBe('restart-required');
    expect(restart.canRetry).toBe(false);
  });

  it('без сессии корзина не показывается: это тот же вход', () => {
    for (const sessionState of ['REJECTED', 'LOGGED_OUT'] as const) {
      expect(
        resolveNotesListScreen({ ...base, sessionState, listStatus: 'ready', mode: 'trash' }).kind,
      ).toBe('sign-in');
    }
  });

  it('обычный режим остался READY-списком', () => {
    expect(resolveNotesListScreen({ ...base, listStatus: 'empty' }).kind).toBe('empty');
    expect(resolveNotesListScreen({ ...base, listStatus: 'ready' }).kind).toBe('list');
  });
});
describe('бейдж папки в шапке списка (E8-S7, AC1–AC3)', () => {
  it('ни имени, ни вида — бейджа нет: подписывать нечего (AC3)', () => {
    expect(resolveNotesFolderBadge({ directoryName: null, routeName: null, kind: null })).toEqual({
      visible: false,
      label: null,
    });
  });

  it('имя из справочника важнее параметра маршрута (AD-24)', () => {
    const view = resolveNotesFolderBadge({
      directoryName: 'Дача у озера',
      routeName: 'Дача',
      kind: 'SHARED',
    });

    expect(view.visible).toBe(true);
    expect(view.label).toBe('Дача у озера');
  });

  it('без справочника подписывает имя из маршрута (холодный переход)', () => {
    const view = resolveNotesFolderBadge({
      directoryName: null,
      routeName: 'Дача',
      kind: 'SHARED',
    });

    expect(view.visible).toBe(true);
    expect(view.label).toBe('Дача');
  });

  it('корень `/` без имени: подпись называет вид (AC1)', () => {
    const view = resolveNotesFolderBadge({
      directoryName: null,
      routeName: null,
      kind: 'PERSONAL',
    });

    expect(view.visible).toBe(true);
    expect(view.label).toBe(NOTES_LIST_FOLDER_TEXTS.personal);
  });

  it('вид общей области тоже подписывается, когда он известен (AC2)', () => {
    const view = resolveNotesFolderBadge({
      directoryName: null,
      routeName: null,
      kind: 'SHARED',
    });

    expect(view.label).toBe(NOTES_LIST_FOLDER_TEXTS.shared);
  });

  it('вид из справочника важнее вида из ссылки: `?kind=` — только подсказка', () => {
    const view = resolveNotesFolderBadge({
      directoryName: null,
      routeName: null,
      directoryKind: 'PERSONAL',
      kind: 'SHARED',
    });

    expect(view.visible).toBe(true);
    expect(view.label).toBe(NOTES_LIST_FOLDER_TEXTS.personal);
  });

  it('без вида в справочнике подписывает вид из маршрута', () => {
    const view = resolveNotesFolderBadge({
      directoryName: null,
      routeName: null,
      directoryKind: null,
      kind: 'SHARED',
    });

    expect(view.label).toBe(NOTES_LIST_FOLDER_TEXTS.shared);
  });

  it('у нарисованного бейджа всегда есть подпись для незрячих (AC4)', () => {
    const withName = resolveNotesFolderBadge({
      directoryName: 'Дача',
      routeName: null,
      kind: 'SHARED',
    });
    const withKind = resolveNotesFolderBadge({
      directoryName: null,
      routeName: null,
      kind: 'PERSONAL',
    });

    expect(withName.visible).toBe(true);
    expect(withKind.visible).toBe(true);
    // Подпись — один и тот же текст для бейджа: она называет роль и метку, а не
    // повторяет видимую строку.
    expect(withName.visible ? withName.accessibilityLabel : null).toBe(
      COPY.notes.folderA11y('Дача'),
    );
    expect(withKind.visible ? withKind.accessibilityLabel : null).toBe(
      COPY.notes.folderA11y(NOTES_LIST_FOLDER_TEXTS.personal),
    );
  });

  it('папка без имени и без вида не подписывается наугад (AC3)', () => {
    // `/workspace/<id>/notes` без `?name=`/`?kind=` и с пустым справочником.
    expect(resolveNotesFolderBadge({ directoryName: null, routeName: null, kind: null })).toEqual(
      { visible: false, label: null },
    );
  });

  it('у скрытого бейджа подписи нет: подписывать нечего', () => {
    const view = resolveNotesFolderBadge({
      directoryName: null,
      routeName: null,
      kind: null,
    });

    expect(view).toEqual({ visible: false, label: null });
    expect('accessibilityLabel' in view).toBe(false);
  });
});

/*
 * Мёртвая папка (AC1, AC2, AC5).
 *
 * `gone` не заводит новый вид экрана: это `workspace-missing` с флагом, потому
 * что списка, который можно показать, у папки нет, а повторять нечего. `unknown`
 * (пустой справочник) обязан оставить поведение прежним — иначе холодный старт
 * офлайн объявлял бы любую папку удалённой.
 */
describe('состояние папки в решении экрана (AC1, AC2)', () => {
  it('`gone` — экран `workspace-missing` без повтора и с флагом', () => {
    const screen = screenOf({ folderState: 'gone', listStatus: 'ready' });

    expect(screen.kind).toBe('workspace-missing');
    expect(screen.folderGone).toBe(true);
    expect(screen.canRetry).toBe(false);
  });

  it('`gone` важнее пустого и прочитанного списка: причина, а не «заметок нет»', () => {
    for (const listStatus of LIST_STATUSES) {
      const screen = screenOf({ folderState: 'gone', listStatus });

      expect(screen.kind, listStatus).toBe('workspace-missing');
      expect(screen.folderGone).toBe(true);
    }
  });

  it('`ready` — обычный список, создания и чтения не блокируем', () => {
    const screen = screenOf({ folderState: 'ready', listStatus: 'ready' });

    expect(screen.kind).toBe('list');
    expect(screen.folderGone).toBe(false);
  });

  it('`unknown` — прежнее поведение: пустой список, а не «папки нет»', () => {
    for (const listStatus of LIST_STATUSES) {
      const screen = screenOf({ folderState: 'unknown', listStatus });

      expect(screen.folderGone, listStatus).toBe(false);
    }

    expect(screenOf({ folderState: 'unknown', listStatus: 'empty' }).kind).toBe('empty');
    expect(screenOf({ folderState: 'unknown', listStatus: 'ready' }).kind).toBe('list');
  });

  it('отсутствие состояния — то же, что `unknown`', () => {
    expect(screenOf({ listStatus: 'ready' }).folderGone).toBe(false);
    expect(screenOf({ listStatus: 'ready' }).kind).toBe('list');
  });

  it('корзина папку не читает: её состояние на вид не влияет (E6-S8, AC6)', () => {
    for (const folderState of ['ready', 'gone', 'unknown'] as const) {
      expect(
        resolveNotesListScreen({
          restoring: false,
          sessionState: 'AUTHENTICATED',
          workspaceStatus: 'ready',
          listStatus: 'ready',
          listFailureKind: null,
          mode: 'trash',
          folderState,
        }),
      ).toMatchObject({ kind: 'trash-list', folderGone: false });
    }
  });

  it('без сессии экран входа важнее мёртвой папки', () => {
    for (const sessionState of ['REJECTED', 'LOGGED_OUT'] as const) {
      const screen = screenOf({ sessionState, folderState: 'gone' });

      expect(screen.kind).toBe('sign-in');
      expect(screen.folderGone).toBe(false);
    }
  });
});

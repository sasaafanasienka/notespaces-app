import { describe, expect, it } from 'vitest';

import type { NotesListFailureKind, NotesListStatus } from '@/entities/note';
import type { SessionState } from '@/entities/session';
import type { ActiveWorkspaceStatus } from '@/entities/workspace';
import {
  NOTES_LIST_MIN_SKELETONS,
  NOTES_LIST_RESTART_MESSAGE,
  NOTES_LIST_RESTART_TITLE,
  resolveNotesListScreen,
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

const WORKSPACE_STATUSES: readonly ActiveWorkspaceStatus[] = [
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
    expect(NOTES_LIST_RESTART_TITLE.toLowerCase()).toContain('перезапуск');
    expect(NOTES_LIST_RESTART_MESSAGE.toLowerCase()).toContain('перезапуск');
    expect(NOTES_LIST_RESTART_MESSAGE.toLowerCase()).not.toContain('повторить');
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

import { describe, expect, it } from 'vitest';

import type { ProjectionSnapshot } from '@/shared/lib/sync';
import {
  createInitialPersonalWorkspaceView,
  isProjectionEnabled,
  shouldResetProjection,
  toPersonalWorkspaceView,
} from '../personalWorkspaceState';

/**
 * Ядро среза `entities/workspace` без рендера (AC5, AC6, AC7).
 *
 * Хук здесь только привязка к React; правило «что показать» живёт в
 * `toPersonalWorkspaceView`, поэтому проверяется без `react-test-renderer` (его в
 * закреплённом стеке нет).
 */

const WORKSPACE_ID = '01M75ZGGNQ9419TA45QD8SFEFF';

function snapshot(overrides: Partial<ProjectionSnapshot> = {}): ProjectionSnapshot {
  return {
    phase: 'idle',
    workspaceId: null,
    workspaceSource: null,
    workspaceError: null,
    error: null,
    revision: 0,
    appliedRows: 0,
    ...overrides,
  };
}

describe('isProjectionEnabled (AC6)', () => {
  it('starts the projection only for AUTHENTICATED', () => {
    expect(isProjectionEnabled('AUTHENTICATED')).toBe(true);
  });

  it('does not start for DEGRADED, REJECTED and LOGGED_OUT', () => {
    // `DEGRADED` разрешает чтение, но не выгрузку: access-токен не обновлён.
    expect(isProjectionEnabled('DEGRADED')).toBe(false);
    expect(isProjectionEnabled('REJECTED')).toBe(false);
    expect(isProjectionEnabled('LOGGED_OUT')).toBe(false);
    expect(isProjectionEnabled('unknown-state')).toBe(false);
  });
});

describe('shouldResetProjection (AD-37)', () => {
  it('forgets the workspace only when the session is gone', () => {
    expect(shouldResetProjection('LOGGED_OUT')).toBe(true);
    expect(shouldResetProjection('REJECTED')).toBe(true);
  });

  it('keeps the resolved workspace for reading and for DEGRADED', () => {
    // `DEGRADED` — рабочее состояние: список читается из базы (AD-24).
    expect(shouldResetProjection('DEGRADED')).toBe(false);
    expect(shouldResetProjection('AUTHENTICATED')).toBe(false);
  });
});

describe('toPersonalWorkspaceView (AC5, AC7)', () => {
  it('shows resolving for an authenticated session before the first pass', () => {
    const view = createInitialPersonalWorkspaceView({ sessionState: 'AUTHENTICATED' });

    expect(view.status).toBe('resolving');
    expect(view.workspaceId).toBeNull();
    // Проход ещё не начат (`idle`): индикатор «обновляю» не врёт.
    expect(view.isRefreshing).toBe(false);
  });

  it('reports missing when the session cannot start a pass and the projection is empty', () => {
    // Холодный старт без сети даёт `DEGRADED` (AD-36): обновление не начинается,
    // локальной проекции нет — определять workspace нечем, скелетоны вечно были
    // бы хуже честного «не найдено» (AD-24, AC7).
    const view = createInitialPersonalWorkspaceView({ sessionState: 'DEGRADED' });

    expect(view.status).toBe('missing');
    expect(view.workspaceId).toBeNull();
    expect(view.workspaceSource).toBeNull();
  });

  it('shows the cached projection on a cold start without network (AD-24)', () => {
    // Холодный старт в авиарежиме: session `DEGRADED`, обновления нет, но id
    // личного workspace восстановлен из локальной проекции — список читается.
    const view = toPersonalWorkspaceView(
      snapshot({
        phase: 'ready',
        workspaceId: WORKSPACE_ID,
        workspaceSource: 'local',
        revision: 1,
        appliedRows: 0,
      }),
      { sessionState: 'DEGRADED' },
    );

    expect(view.status).toBe('ready');
    expect(view.workspaceId).toBe(WORKSPACE_ID);
    expect(view.workspaceSource).toBe('local');
    expect(view.error).toBeNull();
  });

  it('reports ready with a workspace id once it is resolved', () => {
    const view = toPersonalWorkspaceView(
      snapshot({ phase: 'ready', workspaceId: WORKSPACE_ID, revision: 3, appliedRows: 25 }),
      { sessionState: 'AUTHENTICATED' },
    );

    expect(view.status).toBe('ready');
    expect(view.workspaceId).toBe(WORKSPACE_ID);
    expect(view.revision).toBe(3);
    expect(view.error).toBeNull();
    expect(view.isRefreshing).toBe(false);
  });

  it('keeps the list readable when the last refresh failed (AC7)', () => {
    const view = toPersonalWorkspaceView(
      snapshot({
        phase: 'ready',
        workspaceId: WORKSPACE_ID,
        error: 'Network request failed',
        revision: 2,
      }),
      { sessionState: 'DEGRADED' },
    );

    // Статус `ready`: строки лежат в SQLite, ошибка — баннером рядом (AC7).
    expect(view.status).toBe('ready');
    expect(view.workspaceId).toBe(WORKSPACE_ID);
    expect(view.error).toBe('Network request failed');
  });

  it('reports missing for zero personal workspaces and for ambiguity (AC1)', () => {
    const missing = toPersonalWorkspaceView(
      snapshot({ phase: 'missing', workspaceError: 'WORKSPACE_MISSING' }),
      { sessionState: 'AUTHENTICATED' },
    );
    const ambiguous = toPersonalWorkspaceView(
      snapshot({ phase: 'missing', workspaceError: 'WORKSPACE_AMBIGUOUS' }),
      { sessionState: 'AUTHENTICATED' },
    );

    expect(missing.status).toBe('missing');
    expect(missing.workspaceError).toBe('WORKSPACE_MISSING');
    expect(ambiguous.status).toBe('missing');
    expect(ambiguous.workspaceError).toBe('WORKSPACE_AMBIGUOUS');
  });

  it('reports a retryable error when the network failed before the workspace was known', () => {
    const view = toPersonalWorkspaceView(
      snapshot({ phase: 'error', error: 'Network request failed' }),
      { sessionState: 'AUTHENTICATED' },
    );

    expect(view.status).toBe('error');
    expect(view.error).toBe('Network request failed');
  });

  it('marks the view as refreshing while a pass is running', () => {
    const view = toPersonalWorkspaceView(
      snapshot({ phase: 'refreshing', workspaceId: WORKSPACE_ID }),
      { sessionState: 'AUTHENTICATED' },
    );

    expect(view.status).toBe('ready');
    expect(view.isRefreshing).toBe(true);
  });
});

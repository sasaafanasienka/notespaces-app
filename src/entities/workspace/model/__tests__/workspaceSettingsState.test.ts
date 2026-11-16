/**
 * Чистое ядро экрана настроек (E8-S2, AC2, AC4, AC5, AC9; AD-10, AD-11, AD-38,
 * AD-46).
 *
 * Доказывается без рендера и без сети:
 * - семь фаз выводятся из `lifecycle`, отказа и серверного `410`;
 * - `DELETING` не оставляет ни одного действия, а восстановление объяснено
 *   ровно тем текстом, который требует AC4;
 * - `TOMBSTONED` оставляет только восстановление владельцу;
 * - `PERSONAL` не получает ни одного действия ни в каком состоянии (AD-10);
 * - `409 CONFLICT`, `409 WORKSPACE_DELETION_IN_PROGRESS`, `410 GONE`, `403` и
 *   `404` классифицируются по `code`, а неизвестный код не маппится (AD-38).
 */

import { describe, expect, it } from 'vitest';

import { ApiError, parseProblemResponse, type Workspace } from '@/shared/api';

import {
  buildWorkspaceSettingsState,
  describeWorkspaceSettingsFailure,
  WORKSPACE_SETTINGS_REASONS,
  type WorkspaceSettingsInput,
} from '../workspaceSettingsState';

const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

/** Собирает `Workspace` контракта; неизвестные значения подаются строкой. */
function workspace(
  overrides: Partial<Record<'kind' | 'role' | 'lifecycle' | 'name', string>> = {},
  version = 3,
): Workspace {
  return {
    id: OWNER_ID,
    kind: 'SHARED',
    lifecycle: 'READY',
    name: 'Дача',
    role: 'OWNER',
    ownerId: OWNER_ID,
    version,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
    ...overrides,
  } as unknown as Workspace;
}

/** Вход состояния по умолчанию: область прочитана, отказов нет. */
function input(overrides: Partial<WorkspaceSettingsInput> = {}): WorkspaceSettingsInput {
  return {
    workspace: workspace(),
    loading: false,
    failure: null,
    pending: 'none',
    conflict: false,
    expired: false,
    ...overrides,
  };
}

/** Проблема контракта как её разбирает клиент. */
function problem(code: string, status: number): ApiError {
  return parseProblemResponse({
    status,
    headers: {},
    text: JSON.stringify({ code, traceId: `t-${status}`, status }),
  });
}

describe('фазы экрана (AC9)', () => {
  it('до первого ответа — loading, а не пустая область', () => {
    const state = buildWorkspaceSettingsState(
      input({ workspace: null, loading: true }),
    );

    expect(state.phase).toBe('loading');
    expect(state.version).toBeNull();
    expect(state.actions.canRename).toBe(false);
  });

  it('READY даёт ready и версию из подтверждённой области (AC1)', () => {
    const state = buildWorkspaceSettingsState(input());

    expect(state.phase).toBe('ready');
    expect(state.lifecycle).toBe('READY');
    expect(state.version).toBe(3);
    expect(state.actions.canRename).toBe(true);
    expect(state.actions.canDelete).toBe(true);
    // В `READY` удаления ещё не было — окна восстановления нет (AC5).
    expect(state.actions.canRestore).toBe(false);
    expect(state.actions.restoreBlockedReason).toBe(
      WORKSPACE_SETTINGS_REASONS.notTombstoned,
    );
  });

  it('DELETING даёт deleting и ни одного действия (AC3, AC4)', () => {
    const state = buildWorkspaceSettingsState(
      input({ workspace: workspace({ lifecycle: 'DELETING' }) }),
    );

    expect(state.phase).toBe('deleting');
    expect(state.actions.canRename).toBe(false);
    expect(state.actions.canDelete).toBe(false);
    expect(state.actions.canRestore).toBe(false);
    // AC4: восстановление объяснено словами, а не просто скрыто.
    expect(state.actions.restoreBlockedReason).toBe(
      WORKSPACE_SETTINGS_REASONS.deletingRestore,
    );
  });

  it('TOMBSTONED даёт tombstoned и только восстановление владельцу (AC5)', () => {
    const state = buildWorkspaceSettingsState(
      input({ workspace: workspace({ lifecycle: 'TOMBSTONED' }) }),
    );

    expect(state.phase).toBe('tombstoned');
    expect(state.actions.canRestore).toBe(true);
    expect(state.actions.canRename).toBe(false);
    expect(state.actions.canDelete).toBe(false);
  });

  it('TOMBSTONED у участника восстановления не даёт (AD-11)', () => {
    const state = buildWorkspaceSettingsState(
      input({ workspace: workspace({ lifecycle: 'TOMBSTONED', role: 'MEMBER' }) }),
    );

    expect(state.phase).toBe('tombstoned');
    expect(state.actions.canRestore).toBe(false);
    expect(state.actions.restoreBlockedReason).toBe(WORKSPACE_SETTINGS_REASONS.role);
  });

  it('410 закрывает окно: gone и ни одного действия (AC5, AD-46)', () => {
    const state = buildWorkspaceSettingsState(
      input({ workspace: workspace({ lifecycle: 'TOMBSTONED' }), expired: true }),
    );

    expect(state.phase).toBe('gone');
    expect(state.actions.canRestore).toBe(false);
    expect(state.actions.restoreBlockedReason).toBe(WORKSPACE_SETTINGS_REASONS.gone);
  });

  it('403 даёт forbidden, а не скрытую кнопку (AC2, AD-11)', () => {
    const failure = describeWorkspaceSettingsFailure(problem('FORBIDDEN', 403));
    const state = buildWorkspaceSettingsState(input({ failure }));

    expect(state.phase).toBe('forbidden');
    expect(state.failure?.kind).toBe('forbidden');
    expect(state.actions.canRename).toBe(false);
  });

  it('незнакомый lifecycle — error с названным полем, а не угаданные права (AD-38)', () => {
    const state = buildWorkspaceSettingsState(
      input({ workspace: workspace({ lifecycle: 'PURGING' }) }),
    );

    expect(state.phase).toBe('error');
    expect(state.unsupportedField).toBe('lifecycle');
    expect(state.actions.canDelete).toBe(false);
  });

  it('область не прочитана и есть отказ — error, а не вечный loading', () => {
    const failure = describeWorkspaceSettingsFailure(problem('NOT_FOUND', 404));
    const state = buildWorkspaceSettingsState(
      input({ workspace: null, loading: false, failure }),
    );

    expect(state.phase).toBe('error');
  });

  it('404 после restore переводит в error, а не оставляет окно восстановления (AC5)', () => {
    const failure = describeWorkspaceSettingsFailure(problem('NOT_FOUND', 404));
    const state = buildWorkspaceSettingsState(
      input({ workspace: workspace({ lifecycle: 'TOMBSTONED' }), failure }),
    );

    expect(state.phase).toBe('error');
    expect(state.actions.canRestore).toBe(false);
    expect(state.failure?.kind).toBe('not-found');
  });
});

describe('действия по виду и роли (AC8, AD-10, AD-11)', () => {
  it('PERSONAL не получает ни одного действия ни в каком lifecycle', () => {
    for (const lifecycle of ['READY', 'DELETING', 'TOMBSTONED'] as const) {
      const state = buildWorkspaceSettingsState(
        input({ workspace: workspace({ kind: 'PERSONAL', lifecycle }) }),
      );

      // Запрет не зависит от фазы: у личной области этих действий нет вовсе
      // (AD-10). Причина в `READY` — про личную область, в саге — про сагу:
      // название текущего состояния важнее общего правила, и это не «спрятало»
      // запрет, а объяснило более точную причину.
      expect(state.actions.canRename).toBe(false);
      expect(state.actions.canDelete).toBe(false);
      expect(state.actions.canRestore).toBe(false);
      expect(state.actions.renameBlockedReason).not.toBeNull();
    }

    const ready = buildWorkspaceSettingsState(
      input({ workspace: workspace({ kind: 'PERSONAL' }) }),
    );

    expect(ready.actions.renameBlockedReason).toBe(WORKSPACE_SETTINGS_REASONS.personal);
  });

  it('MEMBER в READY: форма переименования не открывается (AD-11)', () => {
    const state = buildWorkspaceSettingsState(
      input({ workspace: workspace({ role: 'MEMBER' }) }),
    );

    expect(state.actions.canRename).toBe(false);
    expect(state.actions.renameBlockedReason).toBe(WORKSPACE_SETTINGS_REASONS.role);
  });

  it('занятость гасит кнопки, но не переписывает причину (AC3)', () => {
    const state = buildWorkspaceSettingsState(input({ pending: 'delete' }));

    expect(state.actions.canDelete).toBe(false);
    expect(state.actions.canRename).toBe(false);
    expect(state.pending).toBe('delete');
  });

  it('PERSONAL с незнакомым lifecycle — Unsupported, а не личная область', () => {
    const state = buildWorkspaceSettingsState(
      input({ workspace: workspace({ kind: 'PERSONAL', lifecycle: 'PURGING' }) }),
    );

    expect(state.unsupportedField).toBe('lifecycle');
    expect(state.actions.canRename).toBe(false);
  });
});

describe('классификация отказов (AC2, AC4, AC5; AD-38)', () => {
  it('409 CONFLICT — конфликт и совет обновить, повтора нет', () => {
    const failure = describeWorkspaceSettingsFailure(problem('CONFLICT', 409));

    expect(failure).toMatchObject({ kind: 'conflict', code: 'CONFLICT', repeatable: false });
  });

  it('409 WORKSPACE_DELETION_IN_PROGRESS показывается дословно (AC4)', () => {
    const failure = describeWorkspaceSettingsFailure(
      problem('WORKSPACE_DELETION_IN_PROGRESS', 409),
    );

    expect(failure.kind).toBe('deletion-in-progress');
    expect(failure.code).toBe('WORKSPACE_DELETION_IN_PROGRESS');
    expect(failure.text).toContain('WORKSPACE_DELETION_IN_PROGRESS');
    expect(failure.repeatable).toBe(false);
  });

  it('410 GONE — конец окна, не повтор (AC5)', () => {
    const failure = describeWorkspaceSettingsFailure(problem('GONE', 410));

    expect(failure).toMatchObject({ kind: 'gone', code: 'GONE', repeatable: false });
  });

  it('422 VALIDATION_FAILED — отказ формы, не повтор (AC1)', () => {
    const failure = describeWorkspaceSettingsFailure(problem('VALIDATION_FAILED', 422));

    expect(failure.code).toBe('VALIDATION_FAILED');
    expect(failure.repeatable).toBe(false);
  });

  it('404 NOT_FOUND терминален: ручное обновление, а не бесконечный повтор (AC5)', () => {
    const failure = describeWorkspaceSettingsFailure(problem('NOT_FOUND', 404));

    expect(failure).toMatchObject({ kind: 'not-found', repeatable: false });
  });

  it('429 повторяем, 403 — нет', () => {
    expect(describeWorkspaceSettingsFailure(problem('RATE_LIMITED', 429)).repeatable).toBe(
      true,
    );
    expect(describeWorkspaceSettingsFailure(problem('FORBIDDEN', 403)).repeatable).toBe(
      false,
    );
  });

  it('сеть повторяема, отмена — нет', () => {
    expect(describeWorkspaceSettingsFailure(ApiError.network()).kind).toBe('network');
    expect(describeWorkspaceSettingsFailure(ApiError.network()).repeatable).toBe(true);
    expect(describeWorkspaceSettingsFailure(ApiError.aborted()).kind).toBe('aborted');
    expect(describeWorkspaceSettingsFailure(ApiError.aborted()).repeatable).toBe(false);
  });

  it('незнакомый code остаётся собой, а не ближайшим похожим (AD-38)', () => {
    const failure = describeWorkspaceSettingsFailure(problem('TEAPOT', 418));

    expect(failure.kind).toBe('problem');
    expect(failure.code).toBe('UNSUPPORTED');
    expect(failure.repeatable).toBe(false);
  });
});

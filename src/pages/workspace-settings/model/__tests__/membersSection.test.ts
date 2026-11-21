/**
 * Секция участников на экране настроек (E8-S3, AC1, AC2, AC4, AC6, AC8;
 * AD-10, AD-11, AD-38).
 *
 * Доказывается без рендера: входы собираются литералами, как в
 * `workspaceSettingsScreenState.test.ts`, потому что `entities/workspace` тянет
 * React Native через `usePersonalWorkspace`. Проверяется ровно то, что решают две
 * чистые функции:
 * - секция есть только у `SHARED` в `READY`: у `PERSONAL` её нет вовсе, поэтому
 *   и запроса `GET …/members` не бывает (AC6);
 * - «скрытая по роли кнопка» и «`403` показан» — два разных теста и два разных
 *   состояния (AC2);
 * - `items: []` — пустое состояние, а не ошибка (AC1);
 * - `409` показывается своим кодом, а отказ действия не стирает список (AC4).
 */

import { describe, expect, it } from 'vitest';

import type { Workspace } from '@/shared/api';
import type { WorkspaceMembersState, WorkspaceSettingsState } from '@/entities/workspace';

import {
  membersSectionState,
  WORKSPACE_SETTINGS_SCREEN_TEST_IDS as IDS,
  WORKSPACE_SETTINGS_SCREEN_TEXTS as TEXTS,
  workspaceSettingsScreenState,
  type WorkspaceSettingsScreenInput,
} from '../workspaceSettingsScreenState';

const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const MEMBER_ID = '01KMEMBER0000000000000001';

/** Область контракта. */
function workspace(
  overrides: Partial<Record<'kind' | 'role' | 'lifecycle', string>> = {},
): Workspace {
  return {
    id: '01JWORKSPACE000000000000001',
    kind: 'SHARED',
    lifecycle: 'READY',
    name: 'Дача',
    role: 'OWNER',
    ownerId: OWNER_ID,
    version: 3,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
    ...overrides,
  } as unknown as Workspace;
}

/** Состояние экрана настроек: минимально достаточное для решения о секции. */
function settingsState(
  overrides: Partial<WorkspaceSettingsState> = {},
): WorkspaceSettingsState {
  const base = workspace();
  const kind = String(base.kind);
  const role = String(base.role);

  return {
    phase: 'ready',
    lifecycle: 'READY',
    workspace: base,
    version: 3,
    capabilities: {
      kind: kind === 'PERSONAL' ? 'personal' : 'shared',
      role: role === 'MEMBER' ? 'member' : 'owner',
      canCreateNotes: true,
      canRename: role === 'OWNER',
      canDelete: role === 'OWNER',
      canRestore: false,
      canManageMembers: role === 'OWNER',
      canInvite: role === 'OWNER',
      unsupportedField: null,
    },
    actions: {
      canRename: true,
      canDelete: true,
      canRestore: false,
      renameBlockedReason: null,
      deleteBlockedReason: null,
      restoreBlockedReason: null,
    },
    pending: 'none',
    failure: null,
    conflict: false,
    expired: false,
    unsupportedField: null,
    ...overrides,
  };
}

/** Вход экрана: формы закрыты, имя пустое. */
function screenInput(
  overrides: Partial<WorkspaceSettingsScreenInput> = {},
): WorkspaceSettingsScreenInput {
  return {
    state: settingsState(),
    online: true,
    renameOpen: false,
    deleteOpen: false,
    name: '',
    ...overrides,
  };
}

/** Состояние секции: одна строка участника, отказа нет. */
function membersState(
  overrides: Partial<WorkspaceMembersState> = {},
): WorkspaceMembersState {
  return {
    phase: 'ready',
    rows: [
      {
        userId: MEMBER_ID,
        email: 'member@example.test',
        role: 'MEMBER',
        roleLabel: 'Участник',
        joinedAt: '2026-11-16T09:00:00Z',
        canRemove: true,
        blockedReason: null,
        blockedText: null,
        pending: false,
      },
    ],
    failure: null,
    failureScope: null,
    pendingUserId: null,
    deletionInProgress: false,
    unsupportedRole: false,
    canRemoveAny: true,
    ...overrides,
  };
}

/** Строка владельца: действие запрещено причиной `self`. */
function ownerRow(): WorkspaceMembersState['rows'][number] {
  return {
    userId: OWNER_ID,
    email: 'owner@example.test',
    role: 'OWNER',
    roleLabel: 'Владелец',
    joinedAt: '2026-11-16T08:00:00Z',
    canRemove: false,
    blockedReason: 'self',
    blockedText: 'Владелец не может убрать себя из своей рабочей области.',
    pending: false,
  };
}

describe('видимость секции (AC6)', () => {
  it('SHARED + READY: секция есть', () => {
    expect(workspaceSettingsScreenState(screenInput()).members.visible).toBe(true);
  });

  it('PERSONAL: секции нет вовсе', () => {
    const state = settingsState({
      phase: 'ready',
      lifecycle: 'READY',
      workspace: workspace({ kind: 'PERSONAL' }),
      capabilities: {
        kind: 'personal',
        role: 'owner',
        canCreateNotes: true,
        canRename: false,
        canDelete: false,
        canRestore: false,
        canManageMembers: false,
        canInvite: false,
        unsupportedField: null,
      },
    });

    expect(workspaceSettingsScreenState(screenInput({ state })).members.visible).toBe(
      false,
    );
  });

  it('DELETING и TOMBSTONED: секции нет, состояние объясняет экран', () => {
    const deleting = settingsState({
      phase: 'deleting',
      lifecycle: 'DELETING',
      workspace: workspace({ lifecycle: 'DELETING' }),
    });
    const tombstoned = settingsState({
      phase: 'tombstoned',
      lifecycle: 'TOMBSTONED',
      workspace: workspace({ lifecycle: 'TOMBSTONED' }),
    });

    expect(workspaceSettingsScreenState(screenInput({ state: deleting })).members.visible).toBe(
      false,
    );
    expect(
      workspaceSettingsScreenState(screenInput({ state: tombstoned })).members.visible,
    ).toBe(false);
  });

  it('MEMBER: секция есть — читать список можно любой роли (AC2)', () => {
    const state = settingsState({
      capabilities: {
        kind: 'shared',
        role: 'member',
        canCreateNotes: true,
        canRename: false,
        canDelete: false,
        canRestore: false,
        canManageMembers: false,
        canInvite: false,
        unsupportedField: null,
      },
    });

    expect(workspaceSettingsScreenState(screenInput({ state })).members.visible).toBe(true);
  });
});

describe('скрытая по роли кнопка ≠ серверный 403 (AC2)', () => {
  it('роль MEMBER: строки есть, действия нет, причина названа словами', () => {
    const rows = membersState({
      canRemoveAny: false,
      rows: [
        {
          ...ownerRow(),
          roleLabel: 'Владелец',
          blockedReason: 'owner-only',
          blockedText: 'Убирать участников может только владелец рабочей области.',
        },
      ],
    });

    const view = membersSectionState({ members: rows, online: true });

    expect(view.rows[0]?.removable).toBe(false);
    expect(view.rows[0]?.blockedText).toBe(
      'Убирать участников может только владелец рабочей области.',
    );
    expect(view.roleNote).toBe(TEXTS.membersRoleNote);
    expect(view.forbiddenText).toBeNull();
  });

  it('403 на чтении: отдельный текст состояния, а не «участников нет»', () => {
    const forbidden = membersState({
      phase: 'forbidden',
      rows: [],
      canRemoveAny: false,
      failure: {
        kind: 'forbidden',
        code: 'FORBIDDEN',
        repeatable: false,
        text: 'Сервер отказал в доступе к участникам.',
      },
      failureScope: 'read',
    });

    const view = membersSectionState({ members: forbidden, online: true });

    expect(view.forbiddenText).toBe('Сервер отказал в доступе к участникам.');
    // Код — отдельным полем, а не склейкой с объяснением (AD-38).
    expect(view.forbiddenCode).toBe('FORBIDDEN');
    expect(view.forbiddenText).not.toContain('FORBIDDEN');
    expect(view.emptyText).toBeNull();
    expect(view.rows).toEqual([]);
  });
});

describe('строки и пустое состояние (AC1, AC8)', () => {
  it('строка показывает email, роль и joinedAt, а userId остаётся ключом', () => {
    const view = membersSectionState({ members: membersState(), online: true });

    expect(view.rows[0]).toMatchObject({
      userId: MEMBER_ID,
      email: 'member@example.test',
      roleLabel: 'Участник',
      joinedAt: '2026-11-16T09:00:00Z',
      removable: true,
      removeLabel: TEXTS.memberRemove,
    });
  });

  it('items: [] — пустое состояние, а не ошибка (AC1)', () => {
    const view = membersSectionState({
      members: membersState({ phase: 'empty', rows: [], canRemoveAny: false }),
      online: true,
    });

    expect(view.emptyText).toBe(TEXTS.membersEmpty);
    expect(view.errorText).toBeNull();
    expect(view.forbiddenText).toBeNull();
  });

  it('загрузка: строк ещё нет и пустого состояния нет', () => {
    const view = membersSectionState({
      members: membersState({ phase: 'loading', rows: [], canRemoveAny: false }),
      online: true,
    });

    expect(view.loading).toBe(true);
    expect(view.rows).toEqual([]);
    expect(view.emptyText).toBeNull();
  });

  it('идущее удаление помечает строку и меняет подпись (AC3)', () => {
    const view = membersSectionState({
      members: membersState({
        pendingUserId: MEMBER_ID,
        rows: [{ ...membersState().rows[0]!, pending: true }],
      }),
      online: true,
    });

    expect(view.rows[0]?.pending).toBe(true);
    expect(view.rows[0]?.removeLabel).toBe(TEXTS.memberRemovePending);
  });
});

describe('отказы действия (AC4)', () => {
  it('403 на удалении: код и текст, список остаётся', () => {
    const view = membersSectionState({
      members: membersState({
        failure: {
          kind: 'forbidden',
          code: 'FORBIDDEN',
          repeatable: false,
          text: 'Сервер отказал в доступе к участникам.',
        },
        failureScope: 'action',
      }),
      online: true,
    });

    expect(view.rows).toHaveLength(1);
    expect(view.forbiddenText).toBe('Сервер отказал в доступе к участникам.');
    expect(view.forbiddenCode).toBe('FORBIDDEN');
    expect(view.conflictText).toBeNull();
  });

  it('409 CONFLICT: своя строка с кодом, список остаётся', () => {
    const view = membersSectionState({
      members: membersState({
        failure: {
          kind: 'conflict',
          code: 'CONFLICT',
          repeatable: false,
          text: 'Список участников изменился — обновите его и повторите действие.',
        },
        failureScope: 'action',
      }),
      online: true,
    });

    expect(view.conflictCode).toBe('CONFLICT');
    expect(view.conflictText).toBe(
      'Список участников изменился — обновите его и повторите действие.',
    );
    // Код печатается один раз — отдельной строкой, а не внутри объяснения.
    expect(view.conflictText).not.toContain('CONFLICT');
    expect(view.rows).toHaveLength(1);
    expect(view.showRetry).toBe(false);
  });

  it('409 WORKSPACE_DELETION_IN_PROGRESS: код дословно и действий нет', () => {
    const view = membersSectionState({
      members: membersState({
        canRemoveAny: false,
        deletionInProgress: true,
        rows: [
          {
            ...membersState().rows[0]!,
            canRemove: false,
            blockedReason: null,
            blockedText: null,
          },
        ],
        failure: {
          kind: 'deletion-in-progress',
          code: 'WORKSPACE_DELETION_IN_PROGRESS',
          repeatable: false,
          text: 'Идёт удаление рабочей области — участников изменить нельзя.',
        },
        failureScope: 'action',
      }),
      online: true,
    });

    expect(view.conflictCode).toBe('WORKSPACE_DELETION_IN_PROGRESS');
    expect(view.conflictText).toBe(
      'Идёт удаление рабочей области — участников изменить нельзя.',
    );
    expect(view.rows[0]?.removable).toBe(false);
  });

  it('503: отказ с ручным повтором (AC4)', () => {
    const view = membersSectionState({
      members: membersState({
        failure: {
          kind: 'problem',
          code: 'SERVICE_UNAVAILABLE',
          repeatable: true,
          text: 'Сервер отказал.',
        },
        failureScope: 'action',
      }),
      online: true,
    });

    expect(view.errorCode).toBe('SERVICE_UNAVAILABLE');
    expect(view.showRetry).toBe(true);
    expect(view.rows).toHaveLength(1);
    // Заголовок говорит про удаление, а не про чтение: отказ действия и отказ
    // чтения — разные вещи.
    expect(view.errorTitle).toBe(TEXTS.memberRemoveErrorTitle);
  });

  it('незнакомая роль названа, а не спрятана (AD-38)', () => {
    const view = membersSectionState({
      members: membersState({
        unsupportedRole: true,
        canRemoveAny: false,
        rows: [
          {
            ...membersState().rows[0]!,
            role: 'GUEST',
            roleLabel: 'GUEST',
            canRemove: false,
            blockedReason: 'unsupported',
            blockedText: 'Эта сборка не понимает роль участника или вид рабочей области, поэтому действие недоступно.',
          },
        ],
      }),
      online: true,
    });

    expect(view.rows[0]?.roleLabel).toBe('GUEST');
    expect(view.unsupportedRoleNote).toBe(TEXTS.membersUnsupportedRole);
  });

  it('сессия без права мутации объясняет, почему кнопки не работают (AD-48)', () => {
    const view = membersSectionState({ members: membersState(), online: false });

    expect(view.needsNetworkText).toBe(TEXTS.needsNetwork);
  });
});

describe('словарь testID секции (AC8)', () => {
  it('десять идентификаторов объявлены значениями словаря', () => {
    expect(IDS.membersList).toBe('workspace-members-list');
    expect(IDS.memberRow).toBe('workspace-member-row');
    expect(IDS.memberEmail).toBe('workspace-member-email');
    expect(IDS.memberRole).toBe('workspace-member-role');
    expect(IDS.memberJoined).toBe('workspace-member-joined');
    expect(IDS.memberRemove).toBe('workspace-member-remove');
    expect(IDS.membersEmpty).toBe('workspace-members-empty');
    expect(IDS.membersForbidden).toBe('workspace-members-forbidden');
    expect(IDS.membersError).toBe('workspace-members-error');
    expect(IDS.memberConflict).toBe('workspace-member-conflict');
  });
});

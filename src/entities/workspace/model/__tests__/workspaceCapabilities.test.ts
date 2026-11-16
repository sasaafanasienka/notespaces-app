/**
 * Модель ролей и `PERSONAL` (E8-S1, AC7; AD-10, AD-11, AD-38).
 *
 * Доказывается ровно то, что решает функция, — без рендера и без сети:
 * - `PERSONAL` не имеет ни переименования, ни удаления, ни восстановления, ни
 *   участников, ни приглашений, но заметки в нём создаются (AD-10);
 * - `SHARED`+`OWNER` — все шесть действий, `SHARED`+`MEMBER` — только заметки
 *   (AD-11);
 * - неизвестное `kind`/`role`/`lifecycle` — `Unsupported` со всеми `false` и
 *   названным полем, а не «сойдёт за `MEMBER`» (AD-38).
 */

import { describe, expect, it } from 'vitest';

import type { Workspace } from '@/shared/api';

import {
  isSupportedWorkspace,
  workspaceCapabilities,
} from '../workspaceCapabilities';

const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

/** Собирает `Workspace` контракта; неизвестные значения подаются строкой. */
function workspace(
  overrides: Partial<Record<'kind' | 'role' | 'lifecycle', string>> = {},
): Workspace {
  return {
    id: OWNER_ID,
    kind: 'SHARED',
    lifecycle: 'READY',
    name: 'Дача',
    role: 'OWNER',
    ownerId: OWNER_ID,
    version: 1,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
    ...overrides,
  } as unknown as Workspace;
}

describe('PERSONAL — инвариант (AC7, AD-10)', () => {
  it('разрешает заметки и запрещает остальные пять действий', () => {
    const capabilities = workspaceCapabilities(
      workspace({ kind: 'PERSONAL', role: 'OWNER' }),
    );

    expect(capabilities.kind).toBe('personal');
    expect(capabilities.canCreateNotes).toBe(true);
    expect(capabilities.canRename).toBe(false);
    expect(capabilities.canDelete).toBe(false);
    expect(capabilities.canRestore).toBe(false);
    expect(capabilities.canManageMembers).toBe(false);
    expect(capabilities.canInvite).toBe(false);
    expect(capabilities.unsupportedField).toBeNull();
  });

  it('не расширяется ролью: «владелец личной» не получает удаления', () => {
    const asMember = workspaceCapabilities(workspace({ kind: 'PERSONAL', role: 'MEMBER' }));
    const asOwner = workspaceCapabilities(workspace({ kind: 'PERSONAL', role: 'OWNER' }));

    // Роль остаётся видимой, но набор действий от неё не зависит.
    expect(asMember.role).toBe('member');
    expect(asOwner.role).toBe('owner');
    expect(asMember.canDelete).toBe(false);
    expect(asOwner.canDelete).toBe(false);
    expect(asOwner.canInvite).toBe(false);
    expect(asOwner.canManageMembers).toBe(false);
  });
});

describe('SHARED и две роли (AC7, AD-11)', () => {
  it('OWNER в READY получает управление областью, но не восстановление', () => {
    const capabilities = workspaceCapabilities(workspace({ role: 'OWNER' }));

    // Ожидание переписано в E8-S2 (было `canRestore: true`): восстановление
    // объявлено контрактом только для `TOMBSTONED`-области в окне retention, и
    // кнопка, которая в `READY` гарантированно получила бы отказ, — это ложь о
    // возможностях, а не забота (AC5). Остальные пять действий у владельца есть.
    expect(capabilities).toMatchObject({
      kind: 'shared',
      role: 'owner',
      canCreateNotes: true,
      canRename: true,
      canDelete: true,
      canRestore: false,
      canManageMembers: true,
      canInvite: true,
      unsupportedField: null,
    });
  });

  it('MEMBER получает только создание заметок', () => {
    const capabilities = workspaceCapabilities(workspace({ role: 'MEMBER' }));

    expect(capabilities).toMatchObject({
      kind: 'shared',
      role: 'member',
      canCreateNotes: true,
      canRename: false,
      canDelete: false,
      canRestore: false,
      canManageMembers: false,
      canInvite: false,
      unsupportedField: null,
    });
  });

  it('распознаёт DELETING и TOMBSTONED, а не считает их Unsupported', () => {
    for (const lifecycle of ['DELETING', 'TOMBSTONED'] as const) {
      const capabilities = workspaceCapabilities(workspace({ lifecycle }));

      expect(capabilities.kind).toBe('shared');
      expect(capabilities.unsupportedField).toBeNull();
    }
  });
});

describe('жизненный цикл сужает набор действий (E8-S2, AC3–AC5; AD-11)', () => {
  it('DELETING не оставляет ни одного действия: сага идёт', () => {
    const capabilities = workspaceCapabilities(
      workspace({ role: 'OWNER', lifecycle: 'DELETING' }),
    );

    // Фикстура `workspaceLifecycle`: во время саги мутации данных — `CONFLICT`,
    // восстановление — `409 WORKSPACE_DELETION_IN_PROGRESS`. Показать действие
    // значило бы обещать отказ.
    expect(capabilities).toMatchObject({
      kind: 'shared',
      role: 'owner',
      canCreateNotes: false,
      canRename: false,
      canDelete: false,
      canRestore: false,
      canManageMembers: false,
      canInvite: false,
    });
  });

  it('TOMBSTONED оставляет только восстановление — и только владельцу', () => {
    const owner = workspaceCapabilities(
      workspace({ role: 'OWNER', lifecycle: 'TOMBSTONED' }),
    );
    const member = workspaceCapabilities(
      workspace({ role: 'MEMBER', lifecycle: 'TOMBSTONED' }),
    );

    expect(owner.canRestore).toBe(true);
    expect(owner.canRename).toBe(false);
    expect(owner.canDelete).toBe(false);
    expect(owner.canCreateNotes).toBe(false);
    expect(member.canRestore).toBe(false);
  });

  it('PERSONAL остаётся неприкосновенным в любом lifecycle (AD-10)', () => {
    for (const lifecycle of ['READY', 'DELETING', 'TOMBSTONED'] as const) {
      const capabilities = workspaceCapabilities(
        workspace({ kind: 'PERSONAL', role: 'OWNER', lifecycle }),
      );

      expect(capabilities.kind).toBe('personal');
      expect(capabilities.canRename).toBe(false);
      expect(capabilities.canDelete).toBe(false);
      expect(capabilities.canRestore).toBe(false);
    }
  });
});

describe('Unsupported вместо маппинга (AC7, AD-38)', () => {
  it('незнакомый kind', () => {
    const capabilities = workspaceCapabilities(workspace({ kind: 'TEAM' }));

    expect(capabilities).toMatchObject({
      kind: 'unsupported',
      role: 'none',
      unsupportedField: 'kind',
      canCreateNotes: false,
      canRename: false,
      canDelete: false,
      canRestore: false,
      canManageMembers: false,
      canInvite: false,
    });
  });

  it('незнакомый role не становится MEMBER', () => {
    const capabilities = workspaceCapabilities(workspace({ role: 'ADMIN' }));

    expect(capabilities.kind).toBe('unsupported');
    expect(capabilities.role).toBe('none');
    expect(capabilities.unsupportedField).toBe('role');
    expect(capabilities.canCreateNotes).toBe(false);
    expect(capabilities.canRename).toBe(false);
  });

  it('незнакомый lifecycle', () => {
    const capabilities = workspaceCapabilities(workspace({ lifecycle: 'PURGING' }));

    expect(capabilities.kind).toBe('unsupported');
    expect(capabilities.unsupportedField).toBe('lifecycle');
    expect(capabilities.canDelete).toBe(false);
  });

  it('порядок проверок: kind раньше role, role раньше lifecycle', () => {
    // Один и тот же вход с двумя незнакомыми полями обязан назвать первое:
    // иначе причина отказа зависела бы от порядка полей в объекте.
    const capabilities = workspaceCapabilities(
      workspace({ kind: 'TEAM', role: 'ADMIN', lifecycle: 'PURGING' }),
    );

    expect(capabilities.unsupportedField).toBe('kind');
  });
});

describe('isSupportedWorkspace — одна дверь для разметки (AC7)', () => {
  it('отделяет распознанные области от Unsupported', () => {
    expect(isSupportedWorkspace(workspaceCapabilities(workspace()))).toBe(true);
    expect(
      isSupportedWorkspace(workspaceCapabilities(workspace({ kind: 'PERSONAL' }))),
    ).toBe(true);
    expect(isSupportedWorkspace(workspaceCapabilities(workspace({ role: 'ADMIN' })))).toBe(
      false,
    );
  });
});

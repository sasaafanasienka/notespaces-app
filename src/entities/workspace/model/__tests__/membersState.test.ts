/**
 * Чистое ядро секции участников (E8-S3, AC1, AC2, AC4, AC5; AD-10, AD-11,
 * AD-38).
 *
 * Доказывается без рендера и без сети: входы собираются литералами контракта, а
 * проверяется ровно то, что решает модель:
 * - пять фаз: `loading`, `ready`, `empty`, `forbidden`, `error` — и `items: []`
 *   никогда не выдаётся за отказ (AC1, AC2);
 * - `canRemoveMember` возвращает причину, а не «просто false»: `owner-only`,
 *   `self`, `unsupported` (AC5, AD-11, AD-38);
 * - `409 WORKSPACE_DELETION_IN_PROGRESS` гасит действия (AC4);
 * - отказ действия не стирает прочитанный список и не меняет фазу.
 */

import { describe, expect, it } from 'vitest';

import { ApiError } from '@/shared/api';
import type { WorkspaceMember } from '@/shared/api';
import { COPY } from '@/shared/config';

import {
  buildWorkspaceMembersState,
  canRemoveMember,
  describeWorkspaceMembersFailure,
  WORKSPACE_MEMBERS_REASONS,
  type WorkspaceMembersInput,
  type WorkspaceMembersWorkspace,
} from '../membersState';

const WORKSPACE_ID = '01JWORKSPACE000000000000001';
const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const MEMBER_ID = '01KMEMBER0000000000000001';

/** Участник контракта: ровно пять обязательных полей (AC1). */
function member(overrides: Partial<WorkspaceMember> = {}): WorkspaceMember {
  return {
    workspaceId: WORKSPACE_ID,
    userId: MEMBER_ID,
    email: 'member@example.test',
    role: 'MEMBER',
    joinedAt: '2026-11-16T09:00:00Z',
    ...overrides,
  } as WorkspaceMember;
}

/** Значение enum, которого эта сборка не знает: сервер вправе прислать новое. */
function foreign<T extends string>(value: string): T {
  return value as unknown as T;
}

/** Документ `application/problem+json` как типизированная ошибка. */
function problem(code: string, status: number): ApiError {
  return ApiError.problem({ code: foreign(code), status, traceId: 't-1' });
}

/** Область, которой достаточно решению о строке (AC5). */
function workspace(
  overrides: Partial<WorkspaceMembersWorkspace> = {},
): WorkspaceMembersWorkspace {
  return { kind: 'SHARED', role: 'OWNER', ownerId: OWNER_ID, ...overrides };
}

/** Вход состояния: список прочитан, отказа нет. */
function input(overrides: Partial<WorkspaceMembersInput> = {}): WorkspaceMembersInput {
  return {
    members: [member()],
    loading: false,
    failure: null,
    failureScope: null,
    pendingUserId: null,
    workspace: workspace(),
    currentUserId: OWNER_ID,
    deletionInProgress: false,
    ...overrides,
  };
}

describe('фазы секции (AC1, AC2)', () => {
  it('список прочитан: одна строка — фаза ready, поля контракта на месте', () => {
    const state = buildWorkspaceMembersState(input());

    expect(state.phase).toBe('ready');
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]).toMatchObject({
      userId: MEMBER_ID,
      email: 'member@example.test',
      role: 'MEMBER',
      roleLabel: COPY.workspaces.member,
      joinedAt: '2026-11-16T09:00:00Z',
    });
  });

  it('items: [] — фаза empty, а не ошибка (AC1)', () => {
    const state = buildWorkspaceMembersState(input({ members: [] }));

    expect(state.phase).toBe('empty');
    expect(state.rows).toEqual([]);
  });

  it('ответа ещё нет — loading, а не пустой список', () => {
    const state = buildWorkspaceMembersState(
      input({ members: null, loading: true }),
    );

    expect(state.phase).toBe('loading');
  });

  it('403 на чтении — отдельная фаза forbidden, а не empty (AC2)', () => {
    const failure = describeWorkspaceMembersFailure(
      problem('FORBIDDEN', 403),
    );
    const state = buildWorkspaceMembersState(
      input({ members: null, loading: false, failure, failureScope: 'read' }),
    );

    expect(state.phase).toBe('forbidden');
    expect(state.failure).toBe(failure);
    expect(state.failure?.code).toBe('FORBIDDEN');
  });

  it('сетевой отказ чтения — error, а не «участников нет»', () => {
    const failure = describeWorkspaceMembersFailure(ApiError.network());
    const state = buildWorkspaceMembersState(
      input({ members: null, loading: false, failure, failureScope: 'read' }),
    );

    expect(state.phase).toBe('error');
    expect(failure.repeatable).toBe(true);
  });

  it('отказ действия не стирает уже прочитанный список (AC4)', () => {
    const failure = describeWorkspaceMembersFailure(problem('FORBIDDEN', 403));
    const state = buildWorkspaceMembersState(
      input({ failure, failureScope: 'action' }),
    );

    expect(state.phase).toBe('ready');
    expect(state.rows).toHaveLength(1);
  });
});

describe('canRemoveMember: причины, а не «просто false» (AC5; AD-10, AD-11, AD-38)', () => {
  it('владелец убирает чужого участника', () => {
    expect(
      canRemoveMember({
        workspace: workspace(),
        currentUserId: OWNER_ID,
        member: member(),
      }),
    ).toEqual({ allowed: true, reason: null });
  });

  it('строка владельца — причина self (AC5)', () => {
    expect(
      canRemoveMember({
        workspace: workspace(),
        currentUserId: OWNER_ID,
        member: member({ userId: OWNER_ID, role: 'OWNER' }),
      }),
    ).toEqual({ allowed: false, reason: 'self' });
  });

  it('свой userId — тоже self, даже если ownerId другой', () => {
    expect(
      canRemoveMember({
        workspace: workspace({ ownerId: '01JOTHEROWNER0000000000001' }),
        currentUserId: MEMBER_ID,
        member: member(),
      }),
    ).toEqual({ allowed: false, reason: 'self' });
  });

  it('участник не убирает никого — причина owner-only', () => {
    expect(
      canRemoveMember({
        workspace: workspace({ role: 'MEMBER' }),
        currentUserId: MEMBER_ID,
        member: member({ userId: '01JTHIRD0000000000000001' }),
      }),
    ).toEqual({ allowed: false, reason: 'owner-only' });
  });

  it('личная область участников не имеет — причина unsupported (AD-10)', () => {
    expect(
      canRemoveMember({
        workspace: workspace({ kind: 'PERSONAL' }),
        currentUserId: OWNER_ID,
        member: member(),
      }),
    ).toEqual({ allowed: false, reason: 'unsupported' });
  });

  it('незнакомый kind — unsupported, а не «сойдёт за SHARED» (AD-38)', () => {
    expect(
      canRemoveMember({
        workspace: workspace({ kind: foreign('TEAM') }),
        currentUserId: OWNER_ID,
        member: member(),
      }),
    ).toEqual({ allowed: false, reason: 'unsupported' });
  });

  it('незнакомая роль участника — unsupported, без маппинга в MEMBER (AD-38)', () => {
    expect(
      canRemoveMember({
        workspace: workspace(),
        currentUserId: OWNER_ID,
        member: member({ role: foreign('GUEST') }),
      }),
    ).toEqual({ allowed: false, reason: 'unsupported' });
  });
});

describe('строки и занятость (AC1, AC3, AC4)', () => {
  it('вид области PERSONAL запрещает действие во всех строках', () => {
    const state = buildWorkspaceMembersState(
      input({ workspace: workspace({ kind: 'PERSONAL' }) }),
    );

    expect(state.rows[0]?.canRemove).toBe(false);
    expect(state.rows[0]?.blockedReason).toBe('unsupported');
    expect(state.canRemoveAny).toBe(false);
  });

  it('роль MEMBER в области запрещает действие, но список показывается (AC2)', () => {
    const state = buildWorkspaceMembersState(
      input({ workspace: workspace({ role: 'MEMBER' }) }),
    );

    expect(state.phase).toBe('ready');
    expect(state.rows[0]?.canRemove).toBe(false);
    expect(state.rows[0]?.blockedReason).toBe('owner-only');
  });

  it('409 WORKSPACE_DELETION_IN_PROGRESS гасит действия (AC4)', () => {
    const state = buildWorkspaceMembersState(
      input({ deletionInProgress: true }),
    );

    expect(state.deletionInProgress).toBe(true);
    expect(state.rows[0]?.canRemove).toBe(false);
    expect(state.canRemoveAny).toBe(false);
  });

  it('строка с идущим запросом помечена pending: второй не отправится (AC3)', () => {
    const state = buildWorkspaceMembersState(input({ pendingUserId: MEMBER_ID }));

    expect(state.rows[0]?.pending).toBe(true);
  });

  it('незнакомая роль показана как есть и названа в состоянии (AD-38)', () => {
    const state = buildWorkspaceMembersState(
      input({ members: [member({ role: foreign('GUEST') })] }),
    );

    expect(state.rows[0]?.roleLabel).toBe('GUEST');
    expect(state.unsupportedRole).toBe(true);
    expect(state.rows[0]?.canRemove).toBe(false);
  });
});

describe('классификация отказов (AC4; AD-38)', () => {

  it.each([
    ['FORBIDDEN', 403, 'forbidden', false],
    ['NOT_FOUND', 404, 'not-found', false],
    ['CONFLICT', 409, 'conflict', false],
    [
      'WORKSPACE_DELETION_IN_PROGRESS',
      409,
      'deletion-in-progress',
      false,
    ],
    ['SERVICE_UNAVAILABLE', 503, 'problem', true],
  ] as const)(
    '%s → %s',
    (code, status, kind, repeatable) => {
      const described = describeWorkspaceMembersFailure(problem(code, status));

      expect(described.kind).toBe(kind);
      expect(described.code).toBe(code);
      expect(described.repeatable).toBe(repeatable);
    },
  );

  it('неизвестный код остаётся собой и не повторяется (AD-38)', () => {
    const described = describeWorkspaceMembersFailure(
      ApiError.problem({
        code: 'UNSUPPORTED',
        status: 418,
        traceId: 't-418',
        detail: 'teapot',
      }),
    );

    expect(described.kind).toBe('problem');
    expect(described.code).toBe('UNSUPPORTED');
    expect(described.repeatable).toBe(false);
  });

  it('сетевой отказ повторяем, отмена — нет', () => {
    expect(describeWorkspaceMembersFailure(ApiError.network()).repeatable).toBe(true);
    expect(describeWorkspaceMembersFailure(ApiError.aborted()).kind).toBe('aborted');
    expect(describeWorkspaceMembersFailure(ApiError.aborted()).repeatable).toBe(false);
  });

  it('тексты причин не содержат email и кодовой строки запроса (AD-39)', () => {
    for (const text of Object.values(WORKSPACE_MEMBERS_REASONS)) {
      expect(text).not.toContain('@');
      expect(text).not.toContain('/workspaces/');
    }
  });
});

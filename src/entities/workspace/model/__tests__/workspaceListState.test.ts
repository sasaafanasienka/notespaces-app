/**
 * Состояние списка workspace'ов (E8-S1, AC1, AC2, AC7, AC8; AD-38, AD-51).
 *
 * Доказывается без рендера, без сети и без базы:
 * - пять состояний и их порядок (загрузка → отказ → нераспознанное → пусто →
 *   данные);
 * - личные и общие области разведены в две группы, порядок строк сохранён;
 * - отказ прохода типизирован: предел страниц не повторяется, сеть — повторяется,
 *   неизвестный `Problem.code` остаётся `UNSUPPORTED`.
 */

import { describe, expect, it } from 'vitest';

import { ApiError, WorkspacePageLimitError, type Workspace } from '@/shared/api';

import {
  buildWorkspaceListState,
  describeWorkspaceListFailure,
} from '../workspaceListState';

const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

function workspace(
  id: string,
  overrides: Partial<Record<'kind' | 'role' | 'lifecycle' | 'name', string>> = {},
): Workspace {
  return {
    id,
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

describe('пять состояний (AC1, AC8)', () => {
  it('до первого ответа — loading, а не empty', () => {
    const state = buildWorkspaceListState({ loading: true, failure: null, items: [] });

    expect(state.phase).toBe('loading');
    expect(state.rows).toEqual([]);
    expect(state.count).toBe(0);
  });

  it('loading старше данных: старые строки не выдают себя за свежие', () => {
    const state = buildWorkspaceListState({
      loading: true,
      failure: null,
      items: [workspace('01JWS1')],
    });

    expect(state.phase).toBe('loading');
    expect(state.rows).toEqual([]);
  });

  it('пустой список — состояние, а не ошибка', () => {
    const state = buildWorkspaceListState({ loading: false, failure: null, items: [] });

    expect(state.phase).toBe('empty');
    expect(state.error).toBeNull();
    expect(state.rows).toEqual([]);
  });

  it('отказ старше данных и нераспознанного', () => {
    const failure = describeWorkspaceListFailure(ApiError.network());
    const state = buildWorkspaceListState({
      loading: false,
      failure,
      items: [workspace('01JWS1', { role: 'ADMIN' })],
    });

    expect(state.phase).toBe('error');
    expect(state.error).toBe(failure);
    expect(state.rows).toEqual([]);
  });

  it('данные: строки в порядке сервера, личные и общие разведены', () => {
    const state = buildWorkspaceListState({
      loading: false,
      failure: null,
      items: [
        workspace('01JPERSONAL', { kind: 'PERSONAL', name: 'Личная' }),
        workspace('01JSHARED1', { name: 'Дача' }),
        workspace('01JSHARED2', { name: 'Работа', role: 'MEMBER' }),
      ],
    });

    expect(state.phase).toBe('ready');
    expect(state.rows.map((row) => row.id)).toEqual([
      '01JPERSONAL',
      '01JSHARED1',
      '01JSHARED2',
    ]);
    expect(state.personal.map((row) => row.id)).toEqual(['01JPERSONAL']);
    expect(state.shared.map((row) => row.id)).toEqual(['01JSHARED1', '01JSHARED2']);
    expect(state.count).toBe(3);
    expect(state.rows[2]?.role).toBe('member');
    expect(state.rows[1]?.capabilities.canInvite).toBe(true);
  });

  it('незнакомое значение enum — unsupported, а не строка с угаданными правами', () => {
    const state = buildWorkspaceListState({
      loading: false,
      failure: null,
      items: [workspace('01JWS1'), workspace('01JWS2', { role: 'ADMIN' })],
    });

    expect(state.phase).toBe('unsupported');
    expect(state.unsupportedField).toBe('role');
    expect(state.rows).toEqual([]);
    expect(state.personal).toEqual([]);
    expect(state.shared).toEqual([]);
  });

  it('PERSONAL без действий, SHARED+OWNER с действиями — в одном списке', () => {
    const state = buildWorkspaceListState({
      loading: false,
      failure: null,
      items: [
        workspace('01JPERSONAL', { kind: 'PERSONAL' }),
        workspace('01JSHARED', { role: 'OWNER' }),
      ],
    });

    const personal = state.personal[0]?.capabilities;
    const shared = state.shared[0]?.capabilities;

    expect(personal?.canDelete).toBe(false);
    expect(personal?.canInvite).toBe(false);
    expect(personal?.canCreateNotes).toBe(true);
    expect(shared?.canDelete).toBe(true);
    expect(shared?.canInvite).toBe(true);
  });
});

describe('типизированный отказ прохода (AC1, AD-38)', () => {
  it('предел страниц не повторяется', () => {
    const failure = describeWorkspaceListFailure(new WorkspacePageLimitError(1000, 1000));

    expect(failure).toMatchObject({
      kind: 'page-limit',
      code: 'WORKSPACE_LIST_PAGE_LIMIT',
      repeatable: false,
    });
    expect(failure.text).toContain('1000');
  });

  it('сеть повторяется и не выдаёт код сервера', () => {
    const failure = describeWorkspaceListFailure(ApiError.network());

    expect(failure.kind).toBe('network');
    expect(failure.code).toBeNull();
    expect(failure.repeatable).toBe(true);
  });

  it('Problem.code сохраняется как есть, 403 не ретраится', () => {
    const failure = describeWorkspaceListFailure(
      ApiError.problem({ code: 'FORBIDDEN', status: 403, traceId: 'trace-403' }),
    );

    expect(failure).toMatchObject({ kind: 'problem', code: 'FORBIDDEN', repeatable: false });
  });

  it('429 остаётся ретраибельным', () => {
    const failure = describeWorkspaceListFailure(
      ApiError.problem({ code: 'RATE_LIMITED', status: 429, traceId: 'trace-429' }),
    );

    expect(failure.repeatable).toBe(true);
  });

  it('неизвестный код — UNSUPPORTED, не «ближайший похожий»', () => {
    const failure = describeWorkspaceListFailure(
      ApiError.problem({ code: 'UNSUPPORTED', status: 418, traceId: '' }),
    );

    expect(failure.code).toBe('UNSUPPORTED');
  });

  it('нарушение контракта ответа не ретраится', () => {
    const failure = describeWorkspaceListFailure(
      ApiError.invalidResponse(200, 'workspace page items do not match the contract'),
    );

    expect(failure).toMatchObject({ kind: 'invalid-response', repeatable: false });
    // Текст отказа контракта не уезжает на экран: там общее объяснение (AD-39).
    expect(failure.text).not.toContain('items do not match');
  });

  it('отмена не ретраится', () => {
    const failure = describeWorkspaceListFailure(ApiError.aborted());

    expect(failure).toMatchObject({ kind: 'aborted', repeatable: false });
  });

  it('неизвестный отказ не выдаётся за сетевой', () => {
    const failure = describeWorkspaceListFailure(new Error('boom'));

    expect(failure.kind).not.toBe('network');
    expect(failure.code).toBe('UNSUPPORTED');
    expect(failure.repeatable).toBe(false);
  });
});

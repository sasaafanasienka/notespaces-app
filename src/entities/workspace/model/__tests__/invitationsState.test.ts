/**
 * Чистое ядро секции приглашений (E8-S4, AC1–AC6; AD-11, AD-13, AD-38).
 *
 * Доказывается без рендера и без сети: входы собираются литералами контракта, а
 * проверяется ровно то, что решает модель:
 * - пять фаз: `loading`, `ready`, `empty`, `forbidden`, `error` — и `items: []`
 *   никогда не выдаётся за отказ (AC5);
 * - `status` показывается как есть, а незнакомый — `Unsupported`, не `PENDING`
 *   (AC5, AD-38);
 * - `403` на чтении — состояние `forbidden`, а не пустой список (AD-11);
 * - `409 WORKSPACE_DELETION_IN_PROGRESS` гасит действия (AC4);
 * - ключ идемпотентности принадлежит намерению, а не попытке (AC2, AC3).
 */

import { describe, expect, it } from 'vitest';

import { ApiError, type Invitation } from '@/shared/api';
import { COPY } from '@/shared/config';

import {
  buildWorkspaceInvitationsState,
  createInvitationIntent,
  describeWorkspaceInvitationsFailure,
  invitationEmailIssueCode,
  invitationEmailIssueText,
  invitationStatusLabel,
  WORKSPACE_INVITATIONS_REASONS,
  type WorkspaceInvitationsInput,
} from '../invitationsState';

const WORKSPACE_ID = '01JWORKSPACE000000000000001';
const INVITATION_ID = '01JINVITATION00000000000001';

/** Приглашение контракта: ровно шесть обязательных полей (AC2, AC5). */
function invitation(overrides: Partial<Invitation> = {}): Invitation {
  return {
    id: INVITATION_ID,
    workspaceId: WORKSPACE_ID,
    email: 'friend@example.test',
    status: 'PENDING',
    expiresAt: '2026-11-23T09:00:00Z',
    createdAt: '2026-11-16T09:00:00Z',
    ...overrides,
  } as Invitation;
}

/** Значение, которого эта сборка не знает: сервер вправе прислать новое. */
function foreign<T extends string>(value: string): T {
  return value as unknown as T;
}

/** Документ `application/problem+json` как типизированная ошибка. */
function problem(code: string, status: number): ApiError {
  return ApiError.problem({ code: foreign(code), status, traceId: 't-1' });
}

/** Вход модели: «ответа ещё нет», `OWNER` уже подтверждён чтением. */
function input(
  overrides: Partial<WorkspaceInvitationsInput> = {},
): WorkspaceInvitationsInput {
  return {
    invitations: null,
    loading: true,
    failure: null,
    failureScope: null,
    pendingInvitationId: null,
    creating: false,
    deletionInProgress: false,
    email: '',
    ...overrides,
  };
}

describe('фазы секции (AC5)', () => {
  it('is loading until the first answer arrives', () => {
    expect(buildWorkspaceInvitationsState(input()).phase).toBe('loading');
  });

  it('is ready with rows and empty with items: []', () => {
    const ready = buildWorkspaceInvitationsState(
      input({ invitations: [invitation()], loading: false }),
    );
    const empty = buildWorkspaceInvitationsState(input({ invitations: [], loading: false }));

    expect(ready.phase).toBe('ready');
    expect(ready.rows).toHaveLength(1);
    expect(empty.phase).toBe('empty');
    expect(empty.rows).toEqual([]);
  });

  it('treats 403 on read as forbidden, not as an empty list (AD-11)', () => {
    const state = buildWorkspaceInvitationsState(
      input({
        loading: false,
        failure: describeWorkspaceInvitationsFailure(problem('FORBIDDEN', 403)),
        failureScope: 'read',
      }),
    );

    expect(state.phase).toBe('forbidden');
    expect(state.failure?.code).toBe('FORBIDDEN');
  });

  it('treats another read failure as error and keeps the failure for the screen', () => {
    const state = buildWorkspaceInvitationsState(
      input({
        loading: false,
        failure: describeWorkspaceInvitationsFailure(problem('SERVICE_UNAVAILABLE', 503)),
        failureScope: 'read',
      }),
    );

    expect(state.phase).toBe('error');
    expect(state.failure?.repeatable).toBe(true);
    expect(state.failure?.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('keeps the read list when the failure belongs to an action', () => {
    const state = buildWorkspaceInvitationsState(
      input({
        invitations: [invitation()],
        loading: false,
        failure: describeWorkspaceInvitationsFailure(problem('FORBIDDEN', 403)),
        failureScope: 'revoke',
      }),
    );

    // Отказ действия не стирает подтверждённые строки и не меняет фазу.
    expect(state.phase).toBe('ready');
    expect(state.rows).toHaveLength(1);
    expect(state.failureScope).toBe('revoke');
  });
});

describe('статусы как есть (AC5, AD-38)', () => {
  it('labels the four contract statuses without changing the value', () => {
    expect(invitationStatusLabel('PENDING')).toBe(
      COPY.workspaces.invitations.status.pending,
    );
    expect(invitationStatusLabel('ACCEPTED')).toBe(
      COPY.workspaces.invitations.status.accepted,
    );
    expect(invitationStatusLabel('REVOKED')).toBe(
      COPY.workspaces.invitations.status.revoked,
    );
    expect(invitationStatusLabel('EXPIRED')).toBe(
      COPY.workspaces.invitations.status.expired,
    );
  });

  it('keeps an unknown status as its own label instead of mapping it to PENDING', () => {
    const state = buildWorkspaceInvitationsState(
      input({ invitations: [invitation({ status: foreign('WAITING') })], loading: false }),
    );

    const row = state.rows[0];
    expect(row?.status).toBe('WAITING');
    expect(row?.statusLabel).toBe('WAITING');
    expect(row?.statusSupported).toBe(false);
    expect(state.unsupportedStatus).toBe(true);
    // Незнакомый статус не получает прав на действие (AD-38).
    expect(row?.revocable).toBe(false);
  });

  it('offers revoke only for PENDING, because the rest has nothing to revoke', () => {
    const states = (['PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED'] as const).map((status) =>
      buildWorkspaceInvitationsState(
        input({ invitations: [invitation({ status })], loading: false }),
      ),
    );

    expect(states.map((state) => state.rows[0]?.revocable)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it('does not offer revoke while the deletion saga is running (AC4)', () => {
    const state = buildWorkspaceInvitationsState(
      input({ invitations: [invitation()], loading: false, deletionInProgress: true }),
    );

    expect(state.rows[0]?.revocable).toBe(false);
    expect(state.canSubmit).toBe(false);
  });
});

describe('отказы типизированы (AD-38)', () => {
  it.each([
    ['FORBIDDEN', 403, 'forbidden'],
    ['NOT_FOUND', 404, 'not-found'],
    ['CONFLICT', 409, 'conflict'],
    ['WORKSPACE_DELETION_IN_PROGRESS', 409, 'deletion-in-progress'],
    ['IDEMPOTENCY_KEY_REUSED', 409, 'idempotency-reused'],
    ['VALIDATION_FAILED', 422, 'validation'],
    ['GONE', 410, 'problem'],
  ] as const)('classifies %s as %s', (code, status, kind) => {
    const failure = describeWorkspaceInvitationsFailure(problem(code, status));

    expect(failure.kind).toBe(kind);
    expect(failure.code).toBe(code);
  });

  it('does not retry IDEMPOTENCY_KEY_REUSED or FORBIDDEN (AC3, AD-48)', () => {
    expect(
      describeWorkspaceInvitationsFailure(problem('IDEMPOTENCY_KEY_REUSED', 409)).repeatable,
    ).toBe(false);
    expect(describeWorkspaceInvitationsFailure(problem('FORBIDDEN', 403)).repeatable).toBe(
      false,
    );
  });

  it('marks network failures repeatable and aborted terminal', () => {
    expect(describeWorkspaceInvitationsFailure(ApiError.network()).repeatable).toBe(true);
    expect(describeWorkspaceInvitationsFailure(ApiError.aborted())).toMatchObject({
      kind: 'aborted',
      repeatable: false,
    });
  });

  it('does not map an unknown code into a known one', () => {
    const failure = describeWorkspaceInvitationsFailure(problem('NEW_SERVER_CODE', 418));

    expect(failure.kind).toBe('problem');
    expect(failure.code).toBe('NEW_SERVER_CODE');
    expect(failure.repeatable).toBe(false);
  });

  it('keeps the server code out of the refusal text so it is printed once', () => {
    for (const code of ['FORBIDDEN', 'NOT_FOUND', 'CONFLICT', 'VALIDATION_FAILED'] as const) {
      const failure = describeWorkspaceInvitationsFailure(problem(code, 400));

      expect(failure.text).not.toContain(code);
    }
  });

  it('never puts an email into a refusal text (AD-39)', () => {
    for (const code of ['FORBIDDEN', 'VALIDATION_FAILED', 'IDEMPOTENCY_KEY_REUSED'] as const) {
      const failure = describeWorkspaceInvitationsFailure(problem(code, 409));

      expect(failure.text).not.toContain('@');
    }
  });
});

describe('локальный запрет и проверка формы (AC1, AC4)', () => {
  it('has a reason for each form issue and a distinct code per issue', () => {
    expect(invitationEmailIssueCode('empty')).toBe('EMAIL_EMPTY');
    expect(invitationEmailIssueCode('too-long')).toBe('EMAIL_TOO_LONG');
    expect(invitationEmailIssueCode('not-ascii')).toBe('EMAIL_NOT_ASCII');
    expect(invitationEmailIssueCode('at-count')).toBe('EMAIL_AT_COUNT');

    for (const issue of ['empty', 'too-long', 'not-ascii', 'at-count'] as const) {
      expect(invitationEmailIssueText(issue).length).toBeGreaterThan(0);
    }
  });

  it('explains why the deletion saga blocks invitations (AC4)', () => {
    expect(WORKSPACE_INVITATIONS_REASONS.deletionInProgress).toContain(
      'WORKSPACE_DELETION_IN_PROGRESS',
    );
  });
});

describe('форма: email и готовность отправки (AC1, AC3)', () => {
  it('reports the issue of the typed value and blocks submit', () => {
    const state = buildWorkspaceInvitationsState(
      input({ invitations: [], loading: false, email: 'друг@example.com' }),
    );

    expect(state.emailIssue).toBe('not-ascii');
    expect(state.canSubmit).toBe(false);
    // Значение остаётся тем, что ввёл пользователь: модель его не переписывает.
    expect(state.email).toBe('друг@example.com');
  });

  it('allows submit with a valid email, a read list and no request in flight', () => {
    const state = buildWorkspaceInvitationsState(
      input({ invitations: [], loading: false, email: 'friend@example.com' }),
    );

    expect(state.emailIssue).toBeNull();
    expect(state.canSubmit).toBe(true);
  });

  it('blocks submit while a request is in flight or the saga is running', () => {
    const valid = { invitations: [], loading: false, email: 'friend@example.com' } as const;

    expect(buildWorkspaceInvitationsState(input({ ...valid, creating: true })).canSubmit).toBe(
      false,
    );
    expect(
      buildWorkspaceInvitationsState(input({ ...valid, deletionInProgress: true })).canSubmit,
    ).toBe(false);
  });

  it('does not submit before the list is read: the role is confirmed by the server', () => {
    const state = buildWorkspaceInvitationsState(
      input({ invitations: null, loading: true, email: 'friend@example.com' }),
    );

    expect(state.canSubmit).toBe(false);
  });

  it('explains a broken value before the press, and stays silent on an empty field', () => {
    const broken = buildWorkspaceInvitationsState(
      input({ invitations: [], loading: false, email: 'friend@@example' }),
    );
    const empty = buildWorkspaceInvitationsState(input({ invitations: [], loading: false }));

    // Иначе кнопка гаснет без объяснения, и пользователь не знает, что не так.
    expect(broken.emailIssueText).toBe(invitationEmailIssueText('at-count'));
    // Пустое поле — не ошибка, а подсказка в плейсхолдере.
    expect(empty.emailIssue).toBe('empty');
    expect(empty.emailIssueText).toBeNull();
  });
});

describe('ключ идемпотентности принадлежит намерению (AC2, AC3)', () => {
  it('creates one key per intent, inside the contract range 16…128', () => {
    const intent = createInvitationIntent('friend@example.com', () => '01JINTENT00000000000000001');

    expect(intent.email).toBe('friend@example.com');
    expect(intent.idempotencyKey).toHaveLength(26);
    expect(intent.idempotencyKey.length).toBeGreaterThanOrEqual(16);
    expect(intent.idempotencyKey.length).toBeLessThanOrEqual(128);
  });

  it('does not rewrite the email inside the intent', () => {
    const intent = createInvitationIntent('Friend+Tag@Example.COM', () => 'k'.repeat(26));

    expect(intent.email).toBe('Friend+Tag@Example.COM');
  });
});

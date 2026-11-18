/**
 * Чистое ядро приёма приглашения (E8-S5, AC2–AC6; AD-13, AD-36, AD-38, AD-39).
 *
 * Доказывается без рендера и без сети: восемь фаз, пять разных ответов сервера,
 * стирание секрета, роль как UX и `Unsupported` вместо догадки. Тексты
 * проверяются на отсутствие токена: сообщение об ошибке не должно само стать
 * утечкой.
 */

import { describe, expect, it } from 'vitest';

import { ApiError, type Workspace } from '@/shared/api';
import { COPY } from '@/shared/config';

import {
  blockedAcceptFailure,
  buildInvitationAcceptState,
  describeAcceptInvitationFailure,
  invalidTokenFailure,
  invitationRoleLabel,
  isKnownInvitationRole,
  type InvitationAcceptInput,
} from '../invitationAcceptState';

const WORKSPACE_ID = '01JWORKSPACE000000000000001';

/** Маркерное значение вместо настоящего секрета: в текстах его быть не должно. */
const TOKEN = 'MarkerToken0123456789abcdefghijklmnop';

/** Область контракта: ровно обязательные поля `Workspace`. */
function workspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: WORKSPACE_ID,
    kind: 'SHARED',
    lifecycle: 'READY',
    name: 'Дача',
    role: 'MEMBER',
    ownerId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    version: 1,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
    ...overrides,
  } as Workspace;
}

/** Значение, которого эта сборка не знает: сервер вправе прислать новое. */
function foreign<T extends string>(value: string): T {
  return value as unknown as T;
}

/** Документ `application/problem+json` как типизированная ошибка. */
function problem(code: string, status: number): ApiError {
  return ApiError.problem({ code: foreign(code), status, traceId: 't-1' });
}

/** Вход модели: валидный токен, запроса ещё не было. */
function input(overrides: Partial<InvitationAcceptInput> = {}): InvitationAcceptInput {
  return {
    token: TOKEN,
    submitting: false,
    failure: null,
    accepted: null,
    ...overrides,
  };
}

describe('фазы экрана (AC2–AC4)', () => {
  it('`idle`: запроса не было, форма готова', () => {
    const state = buildInvitationAcceptState(input());

    expect(state.phase).toBe('idle');
    expect(state.failure).toBeNull();
    expect(state.accepted).toBeNull();
    expect(state.canSubmit).toBe(true);
  });

  it('`submitting`: запрос идёт, второй не начинается', () => {
    const state = buildInvitationAcceptState(input({ submitting: true }));

    expect(state.phase).toBe('submitting');
    expect(state.canSubmit).toBe(false);
  });

  it('`accepted`: показаны name и role, отправлять больше нечего', () => {
    const state = buildInvitationAcceptState(input({ accepted: workspace() }));

    expect(state.phase).toBe('accepted');
    expect(state.accepted).toEqual({
      workspaceId: WORKSPACE_ID,
      name: 'Дача',
      role: 'MEMBER',
      roleLabel: COPY.workspaces.member,
      roleSupported: true,
    });
    expect(state.canSubmit).toBe(false);
  });

  it('`invalid-token`: отказ формы, запрос не отправлялся', () => {
    const state = buildInvitationAcceptState(
      input({ failure: invalidTokenFailure('too-short', 'INVITATION_TOKEN_TOO_SHORT') }),
    );

    expect(state.phase).toBe('invalid-token');
    expect(state.failure?.code).toBe('INVITATION_TOKEN_TOO_SHORT');
    expect(state.canSubmit).toBe(true);
  });

  it.each([
    ['forbidden', problem('FORBIDDEN', 403)],
    ['conflict', problem('CONFLICT', 409)],
    ['expired', problem('GONE', 410)],
  ] as const)('`%s`: отдельная фаза экрана', (phase, error) => {
    const state = buildInvitationAcceptState(
      input({ failure: describeAcceptInvitationFailure(error) }),
    );

    expect(state.phase).toBe(phase);
  });

  it('`error`: сетевой отказ и всё, что не названо отдельно', () => {
    const network = buildInvitationAcceptState(
      input({ failure: describeAcceptInvitationFailure(ApiError.network()) }),
    );
    const unknown = buildInvitationAcceptState(
      input({ failure: describeAcceptInvitationFailure(problem('METADATA_CONFLICT', 409)) }),
    );

    expect(network.phase).toBe('error');
    expect(unknown.phase).toBe('error');
  });

  it('принятая область важнее любого прошлого отказа', () => {
    const state = buildInvitationAcceptState(
      input({
        accepted: workspace(),
        failure: describeAcceptInvitationFailure(problem('CONFLICT', 409)),
      }),
    );

    expect(state.phase).toBe('accepted');
  });
});

describe('классификация отказов (AC4; AD-38)', () => {
  it('`403 FORBIDDEN` — отказ в доступе, не повторяется', () => {
    const failure = describeAcceptInvitationFailure(problem('FORBIDDEN', 403));

    expect(failure.kind).toBe('forbidden');
    expect(failure.code).toBe('FORBIDDEN');
    expect(failure.repeatable).toBe(false);
  });

  it('`403 EMAIL_NOT_VERIFIED` — та же причина, свой код', () => {
    const failure = describeAcceptInvitationFailure(problem('EMAIL_NOT_VERIFIED', 403));

    expect(failure.kind).toBe('forbidden');
    expect(failure.code).toBe('EMAIL_NOT_VERIFIED');
    expect(failure.repeatable).toBe(false);
  });

  it('`409 CONFLICT` и `409 WORKSPACE_DELETION_IN_PROGRESS` — конфликт', () => {
    for (const code of ['CONFLICT', 'WORKSPACE_DELETION_IN_PROGRESS'] as const) {
      const failure = describeAcceptInvitationFailure(problem(code, 409));

      expect(failure.kind).toBe('conflict');
      expect(failure.code).toBe(code);
      expect(failure.repeatable).toBe(false);
    }
  });

  it('`410 GONE` — истёкший срок', () => {
    const failure = describeAcceptInvitationFailure(problem('GONE', 410));

    expect(failure.kind).toBe('expired');
    expect(failure.code).toBe('GONE');
    expect(failure.repeatable).toBe(false);
  });

  it('сеть повторяема, `503` повторяема, прочие `4xx` — нет', () => {
    expect(describeAcceptInvitationFailure(ApiError.network()).repeatable).toBe(true);
    expect(
      describeAcceptInvitationFailure(problem('SERVICE_UNAVAILABLE', 503)).repeatable,
    ).toBe(true);
    expect(describeAcceptInvitationFailure(problem('VALIDATION_FAILED', 422)).repeatable).toBe(
      false,
    );
  });

  it('неизвестный код остаётся собой и не маппится (AD-38)', () => {
    const failure = describeAcceptInvitationFailure(problem('SOMETHING_NEW', 409));

    expect(failure.kind).toBe('problem');
    expect(failure.code).toBe('SOMETHING_NEW');
    expect(failure.repeatable).toBe(false);
  });

  it('нарушение формы ответа — `invalid-response`, не «сеть»', () => {
    const failure = describeAcceptInvitationFailure(
      ApiError.invalidResponse(200, 'acceptInvitation must answer 200'),
    );

    expect(failure.kind).toBe('invalid-response');
    expect(failure.repeatable).toBe(false);
  });

  it('отмена и не-`ApiError` не выдаются за сетевой отказ', () => {
    const aborted = describeAcceptInvitationFailure(ApiError.aborted());
    const foreignError = describeAcceptInvitationFailure(new Error('boom'));

    expect(aborted.kind).toBe('aborted');
    expect(aborted.repeatable).toBe(false);
    expect(foreignError.kind).toBe('invalid-response');
    expect(foreignError.repeatable).toBe(false);
  });

  it('ни один текст отказа не содержит значения токена (AC5, AD-39)', () => {
    const failures = [
      describeAcceptInvitationFailure(problem('FORBIDDEN', 403)),
      describeAcceptInvitationFailure(problem('CONFLICT', 409)),
      describeAcceptInvitationFailure(problem('GONE', 410)),
      describeAcceptInvitationFailure(ApiError.network()),
      describeAcceptInvitationFailure(new Error(TOKEN)),
      blockedAcceptFailure('NEEDS_NETWORK', 'Нужно соединение с сервером.'),
      invalidTokenFailure('too-short', 'INVITATION_TOKEN_TOO_SHORT'),
    ];

    for (const failure of failures) {
      expect(failure.text).not.toContain(TOKEN);
    }
  });

  it('код показывается отдельным полем, а не внутри текста', () => {
    const failure = describeAcceptInvitationFailure(problem('FORBIDDEN', 403));

    expect(failure.code).toBe('FORBIDDEN');
    expect(failure.text).not.toContain('FORBIDDEN');
    expect(failure.text).not.toContain('403');
  });
});

describe('роль как UX (AC3; AD-11, AD-38)', () => {
  it('знакомые роли подписаны, значение не переписано', () => {
    expect(invitationRoleLabel('OWNER')).toBe(COPY.workspaces.owner);
    expect(invitationRoleLabel('MEMBER')).toBe(COPY.workspaces.member);
    expect(isKnownInvitationRole('OWNER')).toBe(true);
    expect(isKnownInvitationRole('MEMBER')).toBe(true);
  });

  it('незнакомая роль называется собой и помечается `Unsupported`', () => {
    const state = buildInvitationAcceptState(
      input({ accepted: workspace({ role: foreign('GUEST') }) }),
    );

    expect(state.accepted?.role).toBe('GUEST');
    expect(state.accepted?.roleLabel).toBe('GUEST');
    expect(state.accepted?.roleSupported).toBe(false);
  });
});

describe('форма токена (AC2)', () => {
  it('пустое поле не объясняется: подсказка живёт плейсхолдером', () => {
    const state = buildInvitationAcceptState(input({ token: '' }));

    expect(state.tokenIssue).toBe('empty');
    expect(state.tokenIssueText).toBeNull();
    expect(state.canSubmit).toBe(false);
  });

  it('короткое значение объясняется текстом причины', () => {
    const state = buildInvitationAcceptState(input({ token: 'a'.repeat(31) }));

    expect(state.tokenIssue).toBe('too-short');
    expect(state.tokenIssueText).toContain('32');
    expect(state.tokenIssueText).not.toContain('a'.repeat(31));
  });

  it('слишком длинное значение объясняется своим текстом', () => {
    const state = buildInvitationAcceptState(input({ token: 'a'.repeat(513) }));

    expect(state.tokenIssue).toBe('too-long');
    expect(state.tokenIssueText).toContain('512');
  });

  it('валидная форма разрешает отправку, пока запроса не было', () => {
    expect(buildInvitationAcceptState(input()).canSubmit).toBe(true);
  });
});

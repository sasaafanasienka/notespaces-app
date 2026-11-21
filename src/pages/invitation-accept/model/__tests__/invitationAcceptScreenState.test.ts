/**
 * Экран приёма приглашения: чистые решения и словарь `testID` (E8-S5, AC2–AC4,
 * AC8; AD-38, AD-48, AD-50).
 *
 * Рендерера в стеке нет, поэтому проверяется то, что решает модель: какое
 * сообщение видно, активна ли кнопка, что показывает принятая область и какие
 * идентификаторы обязаны существовать в разметке.
 *
 * Входы собираются литералами контракта, а не вызовами среза: публичный API
 * `entities/workspace` тянет React Native через `usePersonalWorkspace`, а обход
 * публичного API по прямому пути запрещён правилом Steiger (тот же приём, что в
 * `workspaceSettingsScreenState.test.ts`). Типы приходят из среза, поэтому форма
 * входа проверяется компилятором.
 */

import { describe, expect, it } from 'vitest';

import type {
  AcceptedInvitationView,
  InvitationAcceptState,
  InvitationAcceptFailure,
  InvitationAcceptPhase,
} from '@/entities/workspace';

import {
  INVITATION_ACCEPT_SCREEN_REQUIRED_TEST_IDS,
  INVITATION_ACCEPT_SCREEN_TEST_IDS,
  INVITATION_ACCEPT_SCREEN_TEXTS,
  invitationAcceptScreenState,
  type InvitationAcceptScreenInput,
} from '../invitationAcceptScreenState';

const WORKSPACE_ID = '01JWORKSPACE000000000000001';
const TOKEN = 'MarkerToken0123456789abcdefghijklmnop';

/** Отказ в форме, в какой его отдаёт модель среза. */
function failure(
  kind: InvitationAcceptFailure['kind'],
  code: string | null,
  text: string,
  repeatable = false,
): InvitationAcceptFailure {
  return { kind, code, repeatable, text };
}

/** Состояние среза: валидный токен в поле, запроса не было. */
function accept(
  overrides: Partial<InvitationAcceptState> = {},
): InvitationAcceptState {
  return {
    phase: 'idle',
    failure: null,
    token: TOKEN,
    tokenIssue: null,
    tokenIssueText: null,
    accepted: null,
    canSubmit: true,
    ...overrides,
  };
}

/** Состояние среза с готовым отказом сервера: токен уже стёрт (AC5). */
function failed(
  phase: InvitationAcceptPhase,
  kind: InvitationAcceptFailure['kind'],
  code: string,
): InvitationAcceptState {
  return accept({
    phase,
    token: '',
    tokenIssue: 'empty',
    failure: failure(kind, code, 'Сервер отказал.'),
    canSubmit: false,
  });
}

/** Принятая область в том виде, в каком её собирает срез (AC3). */
const ACCEPTED_VIEW: AcceptedInvitationView = {
  workspaceId: WORKSPACE_ID,
  name: 'Дача',
  role: 'MEMBER',
  roleLabel: 'Участник',
  roleSupported: true,
};

/** Состояние среза с состоявшимся приёмом. */
function accepted(
  view: AcceptedInvitationView = ACCEPTED_VIEW,
): InvitationAcceptState {
  return accept({
    phase: 'accepted',
    token: '',
    tokenIssue: 'empty',
    accepted: view,
    canSubmit: false,
  });
}

/** Вход экрана: ссылка подошла, форма заполнена. */
function input(
  overrides: Partial<InvitationAcceptScreenInput> = {},
): InvitationAcceptScreenInput {
  return { linkIssue: null, accept: accept(), online: true, ...overrides };
}

describe('словарь testID (AC8)', () => {
  it('обязательный минимум — ровно девять идентификаторов AC8', () => {
    expect([...INVITATION_ACCEPT_SCREEN_REQUIRED_TEST_IDS]).toEqual([
      'invitation-accept-screen',
      'invitation-token-input',
      'invitation-accept-submit',
      'invitation-accepted',
      'invitation-invalid-token',
      'invitation-forbidden',
      'invitation-conflict',
      'invitation-expired',
      'invitation-accept-error',
    ]);
  });

  it('словарь содержит все обязательные значения', () => {
    const values = Object.values(INVITATION_ACCEPT_SCREEN_TEST_IDS);

    for (const required of INVITATION_ACCEPT_SCREEN_REQUIRED_TEST_IDS) {
      expect(values).toContain(required);
    }
  });

  it('действие в принятом состоянии тоже имеет идентификатор (AC3)', () => {
    expect(INVITATION_ACCEPT_SCREEN_TEST_IDS.acceptedOpenWorkspaces).toBe(
      'invitation-accepted-open-workspaces',
    );
    expect([...INVITATION_ACCEPT_SCREEN_REQUIRED_TEST_IDS]).not.toContain(
      INVITATION_ACCEPT_SCREEN_TEST_IDS.acceptedOpenWorkspaces,
    );
  });

  it('префиксы не пересекаются с другими экранами сущности', () => {
    for (const value of Object.values(INVITATION_ACCEPT_SCREEN_TEST_IDS)) {
      expect(value.startsWith('invitation-')).toBe(true);
      expect(value.startsWith('workspace-')).toBe(false);
      expect(value.startsWith('workspaces-')).toBe(false);
    }
  });
});

describe('сообщения экрана (AC1, AC2, AC4)', () => {
  it('без ссылки и без отказа ни одно сообщение не показано', () => {
    const view = invitationAcceptScreenState(
      input({ accept: accept({ token: '', tokenIssue: 'empty', canSubmit: false }) }),
    );

    expect(view.invalidToken.visible).toBe(false);
    expect(view.forbidden.visible).toBe(false);
    expect(view.conflict.visible).toBe(false);
    expect(view.expired.visible).toBe(false);
    expect(view.error.visible).toBe(false);
    expect(view.accepted).toBeNull();
  });

  it('неверная ссылка показывает `invitation-invalid-token` до всякого запроса', () => {
    const view = invitationAcceptScreenState(
      input({
        linkIssue: {
          code: 'INVITATION_LINK_UNKNOWN_PATH',
          text: 'Ссылка ведёт не на приглашение.',
        },
        accept: accept({ token: '', canSubmit: false }),
      }),
    );

    expect(view.invalidToken.visible).toBe(true);
    expect(view.invalidToken.code).toBe('INVITATION_LINK_UNKNOWN_PATH');
    expect(view.invalidToken.text).not.toContain(TOKEN);
  });

  it('отказ формы токена показывается отдельным сообщением без запроса', () => {
    const view = invitationAcceptScreenState(
      input({
        accept: accept({
          phase: 'invalid-token',
          token: 'short',
          tokenIssue: 'too-short',
          tokenIssueText: 'Токен короче 32 символов — скопируйте его целиком.',
          failure: failure('invalid-token', 'INVITATION_TOKEN_TOO_SHORT', 'Токен короче.'),
        }),
      }),
    );

    expect(view.invalidToken.visible).toBe(true);
    expect(view.invalidToken.code).toBe('INVITATION_TOKEN_TOO_SHORT');
    expect(view.submit.pending).toBe(false);
  });

  it('после приёма претензия к ссылке снимается', () => {
    const view = invitationAcceptScreenState(
      input({
        linkIssue: { code: 'INVITATION_LINK_UNKNOWN_PATH', text: 'Не та ссылка.' },
        accept: accepted(),
      }),
    );

    expect(view.invalidToken.visible).toBe(false);
    expect(view.accepted?.name).toBe('Дача');
  });

  it.each([
    ['forbidden', 'forbidden', 'FORBIDDEN'],
    ['conflict', 'conflict', 'CONFLICT'],
    ['conflict', 'conflict', 'WORKSPACE_DELETION_IN_PROGRESS'],
    ['expired', 'expired', 'GONE'],
    ['error', 'problem', 'SERVICE_UNAVAILABLE'],
  ] as const)('фаза `%s` показывает только своё сообщение (%s)', (phase, kind, code) => {
    const view = invitationAcceptScreenState(
      input({ accept: failed(phase, kind, code) }),
    );

    const shown = (['forbidden', 'conflict', 'expired', 'error'] as const).filter(
      (name) => view[name].visible,
    );

    expect(shown).toEqual([phase]);
    expect(
      view[phase as 'forbidden' | 'conflict' | 'expired' | 'error'].code,
    ).toBe(code);
  });

  it('текст причины не дублирует код', () => {
    const view = invitationAcceptScreenState(
      input({ accept: failed('forbidden', 'forbidden', 'FORBIDDEN') }),
    );

    expect(view.forbidden.text).not.toContain('FORBIDDEN');
  });
});

describe('кнопка и поле (AC2, AC4, AD-48)', () => {
  it('кнопка активна при валидной форме и живой сессии', () => {
    const view = invitationAcceptScreenState(input());

    expect(view.submit.enabled).toBe(true);
    expect(view.submit.label).toBe(INVITATION_ACCEPT_SCREEN_TEXTS.submit);
  });

  it('в `DEGRADED` кнопка погашена, а подсказка объясняет причину', () => {
    const view = invitationAcceptScreenState(input({ online: false }));

    expect(view.submit.enabled).toBe(false);
    expect(view.offlineHint).toBe(INVITATION_ACCEPT_SCREEN_TEXTS.offlineHint);
  });

  it('пустое поле гасит кнопку, но не объясняет — объяснение в плейсхолдере', () => {
    const view = invitationAcceptScreenState(
      input({ accept: accept({ token: '', tokenIssue: 'empty', canSubmit: false }) }),
    );

    expect(view.submit.enabled).toBe(false);
    expect(view.tokenIssueText).toBeNull();
    expect(view.tokenPlaceholder.length).toBeGreaterThan(0);
  });

  it('во время запроса кнопка помечена и повторно не нажимается', () => {
    const view = invitationAcceptScreenState(
      input({ accept: accept({ phase: 'submitting', canSubmit: false }) }),
    );

    expect(view.submit.pending).toBe(true);
    expect(view.submit.enabled).toBe(false);
    expect(view.submit.label).toBe(INVITATION_ACCEPT_SCREEN_TEXTS.submitPending);
  });

  it('после приёма отправлять больше нечего', () => {
    const view = invitationAcceptScreenState(input({ accept: accepted() }));

    expect(view.submit.enabled).toBe(false);
    expect(view.accepted?.openWorkspacesLabel.length).toBeGreaterThan(0);
  });
});

describe('принятая область (AC3, AD-38)', () => {
  it('незнакомая роль не превращается в `MEMBER` и называется собой', () => {
    const view = invitationAcceptScreenState(
      input({
        accept: accepted({
          ...ACCEPTED_VIEW,
          role: 'GUEST',
          roleLabel: 'GUEST',
          roleSupported: false,
        }),
      }),
    );

    expect(view.accepted?.role).toBe('GUEST');
    expect(view.accepted?.roleLabel).not.toBe('Участник');
    expect(view.accepted?.roleSupported).toBe(false);
    expect(view.unsupportedRoleText).toBe(
      INVITATION_ACCEPT_SCREEN_TEXTS.unsupportedRole,
    );
  });

  it('знакомая роль подписана и не помечена как неподдерживаемая', () => {
    const view = invitationAcceptScreenState(input({ accept: accepted() }));

    expect(view.accepted?.role).toBe('MEMBER');
    expect(view.accepted?.roleLabel).toBe('Участник');
    expect(view.accepted?.roleSupported).toBe(true);
    expect(view.unsupportedRoleText).toBeNull();
  });

  it('имя области показывается как есть, без пересчёта', () => {
    const view = invitationAcceptScreenState(
      input({ accept: accepted({ ...ACCEPTED_VIEW, name: 'Дача 2' }) }),
    );

    expect(view.accepted?.name).toBe('Дача 2');
  });
});

describe('локальный запрет — не отказ сервера (AC6; AD-48)', () => {
  it('`NEEDS_NETWORK` не показывается красным отказом, а объясняется подсказкой', () => {
    const view = invitationAcceptScreenState(
      input({
        accept: accept({
          phase: 'error',
          token: TOKEN,
          failure: failure(
            'blocked',
            'NEEDS_NETWORK',
            'Нужно соединение с сервером — приглашение не отправлено.',
          ),
        }),
      }),
    );

    expect(view.error.visible).toBe(false);
    expect(view.offlineHint).toBe(INVITATION_ACCEPT_SCREEN_TEXTS.offlineHint);
    expect(view.forbidden.visible).toBe(false);
    expect(view.conflict.visible).toBe(false);
    expect(view.expired.visible).toBe(false);
  });

  it('причина формы не дублируется, когда рядом стоит отказ ссылки', () => {
    const view = invitationAcceptScreenState(
      input({
        linkIssue: { code: 'INVITATION_LINK_NO_TOKEN', text: 'В ссылке нет токена.' },
        accept: accept({
          token: 'short',
          tokenIssue: 'too-short',
          tokenIssueText: 'Токен короче 32 символов — скопируйте его целиком.',
        }),
      }),
    );

    expect(view.invalidToken.visible).toBe(true);
    expect(view.inlineTokenIssueText).toBeNull();
    // Сама причина остаётся в состоянии: она пригодится, когда сообщение ссылки
    // уйдёт с экрана.
    expect(view.tokenIssueText).not.toBeNull();
  });

  it('причина формы показывается строкой под полем, когда ссылка в порядке', () => {
    const view = invitationAcceptScreenState(
      input({
        accept: accept({
          token: 'short',
          tokenIssue: 'too-short',
          tokenIssueText: 'Токен короче 32 символов — скопируйте его целиком.',
        }),
      }),
    );

    expect(view.invalidToken.visible).toBe(false);
    expect(view.inlineTokenIssueText).toBe('Токен короче 32 символов — скопируйте его целиком.');
  });
});

/**
 * Секция приглашений на экране настроек (E8-S4, AC1–AC7; AD-10, AD-11, AD-13,
 * AD-38).
 *
 * Доказывается без рендера: входы собираются литералами, как в
 * `workspaceSettingsScreenState.test.ts`, потому что `entities/workspace` тянет
 * React Native через `usePersonalWorkspace`. Проверяется ровно то, что решают две
 * чистые функции:
 * - секция есть только у `SHARED` в `READY`: у `PERSONAL` её нет вовсе, поэтому
 *   и запроса `GET …/invitations` не бывает (AC4, AD-10);
 * - форма создания появляется только после успешного чтения, то есть после
 *   серверного подтверждения роли, а `403` показывается отдельным состоянием
 *   (AC4, AC5, AD-11);
 * - `items: []` — пустое состояние, а не ошибка (AC5);
 * - `status` показывается как есть, незнакомый — `Unsupported` (AC5, AD-38);
 * - `409` показывается своим кодом, а отказ действия не стирает список (AC4);
 * - ни в одном решении нет токена и ссылки приглашения (AC7).
 */

import { describe, expect, it } from 'vitest';

import type { Workspace } from '@/shared/api';
import type {
  WorkspaceInvitationsState,
  WorkspaceSettingsState,
} from '@/entities/workspace';

import {
  invitationsSectionState,
  WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS,
  WORKSPACE_SETTINGS_SCREEN_TEST_IDS as IDS,
  WORKSPACE_SETTINGS_SCREEN_TEXTS as TEXTS,
  workspaceSettingsScreenState,
  type WorkspaceSettingsScreenInput,
} from '../workspaceSettingsScreenState';

const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
const INVITATION_ID = '01JINVITATION00000000000001';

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

/** Строка списка в терминах модели. */
function row(
  overrides: Partial<WorkspaceInvitationsState['rows'][number]> = {},
): WorkspaceInvitationsState['rows'][number] {
  return {
    invitationId: INVITATION_ID,
    email: 'friend@example.test',
    status: 'PENDING',
    statusLabel: 'Ожидает',
    statusSupported: true,
    expiresAt: '2026-11-23T09:00:00Z',
    createdAt: '2026-11-16T09:00:00Z',
    revocable: true,
    pending: false,
    ...overrides,
  };
}

/** Состояние модели секции: прочитанный список из одной строки. */
function invitationsState(
  overrides: Partial<WorkspaceInvitationsState> = {},
): WorkspaceInvitationsState {
  return {
    phase: 'ready',
    rows: [row()],
    failure: null,
    failureScope: null,
    pendingInvitationId: null,
    creating: false,
    deletionInProgress: false,
    unsupportedStatus: false,
    listRead: true,
    email: 'friend@example.test',
    emailIssue: null,
    emailIssueText: null,
    canSubmit: true,
    ...overrides,
  };
}

describe('видимость секции (AC4, AC5; AD-10)', () => {
  it('есть у SHARED в READY', () => {
    expect(workspaceSettingsScreenState(screenInput()).invitations.visible).toBe(true);
  });

  it('нет у PERSONAL: запроса GET …/invitations не бывает (AD-10)', () => {
    const personal = workspace({ kind: 'PERSONAL' });
    const view = workspaceSettingsScreenState(
      screenInput({
        state: settingsState({
          workspace: personal,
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
        }),
      }),
    );

    expect(view.invitations.visible).toBe(false);
  });

  it('нет в DELETING и TOMBSTONED: экран уже показывает состояние саги', () => {
    expect(
      workspaceSettingsScreenState(
        screenInput({
          state: settingsState({ phase: 'deleting', lifecycle: 'DELETING' }),
        }),
      ).invitations.visible,
    ).toBe(false);

    expect(
      workspaceSettingsScreenState(
        screenInput({
          state: settingsState({ phase: 'tombstoned', lifecycle: 'TOMBSTONED' }),
        }),
      ).invitations.visible,
    ).toBe(false);
  });
});

describe('список и пустое состояние (AC5)', () => {
  it('показывает строки: email, статус, даты и подпись действия', () => {
    const view = invitationsSectionState({ invitations: invitationsState(), online: true });

    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]?.email).toBe('friend@example.test');
    expect(view.rows[0]?.statusText).toBe('Ожидает · PENDING');
    expect(view.rows[0]?.expiresAt).toBe('2026-11-23T09:00:00Z');
    expect(view.rows[0]?.createdAt).toBe('2026-11-16T09:00:00Z');
    expect(view.rows[0]?.revokeLabel).toBe(TEXTS.invitationRevoke);
  });

  it('items: [] — «ожидающих приглашений нет», а не ошибка', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({ phase: 'empty', rows: [] }),
      online: true,
    });

    expect(view.emptyText).toBe(TEXTS.invitationsEmpty);
    expect(view.errorText).toBeNull();
    expect(view.forbiddenText).toBeNull();
    // Пустой список не лишает владельца формы: чтение прошло успешно.
    expect(view.createVisible).toBe(true);
  });

  it('незнакомый статус показывается как есть, без второй формулировки (AD-38)', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({
        unsupportedStatus: true,
        rows: [
          row({
            status: 'WAITING',
            statusLabel: 'WAITING',
            statusSupported: false,
            revocable: false,
          }),
        ],
      }),
      online: true,
    });

    expect(view.rows[0]?.statusText).toBe('WAITING');
    expect(view.unsupportedStatusNote).toBe(TEXTS.invitationsUnsupportedStatus);
  });

  it('во время загрузки строк нет и пустого экрана не показываем', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({ phase: 'loading', rows: [], listRead: false }),
      online: true,
    });

    expect(view.loading).toBe(true);
    expect(view.emptyText).toBeNull();
    expect(view.createVisible).toBe(false);
  });
});

describe('403 — состояние, а не пустота (AC4, AC5; AD-11)', () => {
  it('403 на чтении показывает отдельный текст и код', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({
        phase: 'forbidden',
        rows: [],
        listRead: false,
        failure: {
          kind: 'forbidden',
          code: 'FORBIDDEN',
          repeatable: false,
          text: 'Сервер отказал в доступе к приглашениям.',
        },
        failureScope: 'read',
      }),
      online: true,
    });

    expect(view.forbiddenText).toBe('Сервер отказал в доступе к приглашениям.');
    expect(view.forbiddenCode).toBe('FORBIDDEN');
    expect(view.emptyText).toBeNull();
    // Роль не подтверждена чтением: формы нет, а состояние названо (AD-11).
    expect(view.createVisible).toBe(false);
  });

  it('403 на отзыве не стирает уже прочитанные строки', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({
        failure: {
          kind: 'forbidden',
          code: 'FORBIDDEN',
          repeatable: false,
          text: 'Сервер отказал в доступе к приглашениям.',
        },
        failureScope: 'revoke',
      }),
      online: true,
    });

    expect(view.rows).toHaveLength(1);
    expect(view.forbiddenText).toBe('Сервер отказал в доступе к приглашениям.');
    expect(view.forbiddenCode).toBe('FORBIDDEN');
  });
});

describe('409 и прочие отказы действия (AC4, AC6)', () => {
  it.each([
    ['conflict', 'CONFLICT'],
    ['deletion-in-progress', 'WORKSPACE_DELETION_IN_PROGRESS'],
    ['idempotency-reused', 'IDEMPOTENCY_KEY_REUSED'],
  ] as const)('%s показывается строкой конфликта с кодом', (kind, code) => {
    const view = invitationsSectionState({
      invitations: invitationsState({
        failure: { kind, code, repeatable: false, text: `Отказ: ${kind}.` },
        failureScope: kind === 'idempotency-reused' ? 'create' : 'revoke',
      }),
      online: true,
    });

    expect(view.conflictText).toBe(`Отказ: ${kind}.`);
    expect(view.conflictCode).toBe(code);
    // Список остаётся на экране: отказ не стирает подтверждённые данные.
    expect(view.rows).toHaveLength(1);
  });

  it('сетевой отказ предлагает ручной повтор и называет заголовок чтения', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({
        phase: 'error',
        rows: [],
        listRead: false,
        canSubmit: false,
        failure: {
          kind: 'network',
          code: null,
          repeatable: true,
          text: 'Нужно соединение с сервером — приглашения не прочитаны.',
        },
        failureScope: 'read',
      }),
      online: true,
    });

    expect(view.showRetry).toBe(true);
    expect(view.errorTitle).toBe(TEXTS.invitationsErrorTitle);
  });

  it('отказ отзыва называет свой заголовок, а не заголовок чтения', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({
        failure: {
          kind: 'problem',
          code: 'INTERNAL_ERROR',
          repeatable: false,
          text: 'Не удалось выполнить операцию с приглашениями.',
        },
        failureScope: 'revoke',
      }),
      online: true,
    });

    expect(view.errorTitle).toBe(TEXTS.invitationRevokeErrorTitle);
    expect(view.errorCode).toBe('INTERNAL_ERROR');
    expect(view.showRetry).toBe(false);
  });

  it('отказ формы не выдаётся за отказ сервера (AC1)', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({
        email: 'friend@@example.test',
        emailIssue: 'at-count',
        canSubmit: false,
        failure: {
          kind: 'blocked',
          code: 'EMAIL_AT_COUNT',
          repeatable: false,
          text: 'В email должен быть ровно один символ @.',
        },
        failureScope: 'create',
      }),
      online: true,
    });

    expect(view.emailIssueText).toBe('В email должен быть ровно один символ @.');
    expect(view.errorText).toBeNull();
    expect(view.conflictText).toBeNull();
    expect(view.canSubmit).toBe(false);
  });
});

describe('форма создания (AC1–AC3; AD-48)', () => {
  it('появляется только после успешного чтения, потому что роль подтверждает сервер', () => {
    expect(
      invitationsSectionState({ invitations: invitationsState(), online: true })
        .createVisible,
    ).toBe(true);

    expect(
      invitationsSectionState({
        invitations: invitationsState({ phase: 'loading', listRead: false, canSubmit: false }),
        online: true,
      }).createVisible,
    ).toBe(false);
  });

  it('email редактируется, пока запрос не идёт и сессия жива', () => {
    expect(
      invitationsSectionState({ invitations: invitationsState(), online: true }).emailEditable,
    ).toBe(true);
    expect(
      invitationsSectionState({
        invitations: invitationsState({ creating: true }),
        online: true,
      }).emailEditable,
    ).toBe(false);
    expect(
      invitationsSectionState({ invitations: invitationsState(), online: false })
        .emailEditable,
    ).toBe(false);
  });

  it('без живой сессии кнопка не отправляет и это сказано (AD-48)', () => {
    const view = invitationsSectionState({ invitations: invitationsState(), online: false });

    expect(view.canSubmit).toBe(false);
    expect(view.needsNetworkText).toBe(TEXTS.needsNetwork);
  });

  it('во время запроса подпись меняется на «Приглашаем…»', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({ creating: true, canSubmit: false }),
      online: true,
    });

    expect(view.submitLabel).toBe(TEXTS.invitationCreatePending);
  });

  it('email передаётся в разметку как есть, без нормализации (AC1)', () => {
    const view = invitationsSectionState({
      invitations: invitationsState({ email: 'Friend+Tag@Example.COM' }),
      online: true,
    });

    expect(view.email).toBe('Friend+Tag@Example.COM');
  });
});

describe('токена и ссылки нет (AC7)', () => {
  it('в словаре и текстах нет ни поля токена, ни ссылки-приглашения', () => {
    const dictionary = JSON.stringify(IDS).toLowerCase();
    const texts = JSON.stringify(TEXTS).toLowerCase();
    // Запрещённые строки собраны из частей: иначе сам страж положил бы их в дерево
    // исходников, и `Select-String` по срезу перестал бы быть пустым (AC7).
    const forbidden = ['tok' + 'en', 'notespaces' + '://', 'mail' + 'to:'];

    for (const needle of forbidden) {
      expect(dictionary).not.toContain(needle);
      expect(texts).not.toContain(needle);
    }
  });

  it('экран говорит, что ссылки у клиента нет, вместо ложной кнопки', () => {
    const view = invitationsSectionState({ invitations: invitationsState(), online: true });

    expect(view.noLinkNote).toBe(TEXTS.invitationNoLinkNote);
    expect(view.noLinkNote).toContain('does not return');
  });

  it('обязательный минимум словаря вырос на двенадцать идентификаторов E8-S4', () => {
    // CAP-1: 35 → 34 — имя области стало заголовком общей шапки
    // (`page-header-title`), прежний `workspace-settings-name` заменён явно.
    expect(WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS).toHaveLength(34);

    for (const testID of [
      'workspace-invitations-list',
      'workspace-invitation-row',
      'workspace-invitation-email',
      'workspace-invitation-status',
      'workspace-invitation-expires',
      'workspace-invitation-create',
      'workspace-invitation-email-input',
      'workspace-invitation-submit',
      'workspace-invitation-revoke',
      'workspace-invitations-empty',
      'workspace-invitations-forbidden',
      'workspace-invitation-conflict',
    ]) {
      expect(WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS).toContain(testID);
    }
  });
});

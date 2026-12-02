/**
 * Состояние экрана настроек (E8-S2, AC9; AD-10, AD-11, AD-46).
 *
 * Доказывается без рендера. Входы собираются литералами, а не вызовами среза:
 * рендерера в стеке нет, а `entities/workspace` тянет React Native через
 * `usePersonalWorkspace`, поэтому тест страницы не должен его исполнять (тот же
 * приём, что в `workspacesScreenState.test.ts`). Проверяется именно то, что
 * решает страница:
 * - словарь `testID` содержит обязательный минимум AC9 (13 идентификаторов);
 * - `statusTestID`/`errorTestID` выбирает модель: `deleting`, `tombstoned`,
 *   `gone`, `forbidden` и `error` — разные строки;
 * - на `gone` восстановления нет вовсе (окно закрыто), на `deleting` оно
 *   объяснено, на `tombstoned` доступно владельцу (AC4, AC5);
 * - формы переименования и удаления существуют только там, где действие
 *   разрешено моделью: у `PERSONAL` их нет (AD-10, AC8);
 * - «удаляем…» и «сохраняем…» — тексты занятости, а не второй запрос (AC3).
 */

import { describe, expect, it } from 'vitest';

import type { Workspace } from '@/shared/api';
import type { WorkspaceSettingsState } from '@/entities/workspace';

import {
  WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS,
  WORKSPACE_SETTINGS_SCREEN_TEST_IDS,
  WORKSPACE_SETTINGS_SCREEN_TEXTS,
  workspaceSettingsScreenState,
  type WorkspaceSettingsScreenInput,
} from '../workspaceSettingsScreenState';

const OWNER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

/** Тексты причин — те же строки, что отдаёт модель (вход, а не зависимость). */
const REASONS = {
  deletingActions: 'Идёт удаление рабочей области: изменения недоступны.',
  deletingRestore: 'Идёт удаление — восстановление недоступно до TOMBSTONED.',
  notTombstoned: 'Восстановление доступно только после TOMBSTONED.',
  tombstonedRename: 'Рабочая область ждёт восстановления — переименование недоступно.',
  tombstonedDelete: 'Рабочая область уже удалена — удалять нечего.',
  personal:
    'Личная рабочая область не переименовывается, не удаляется и не восстанавливается.',
  role: 'Это действие доступно владельцу рабочей области.',
  gone: 'Срок восстановления истёк — восстановление больше не предлагается.',
  forbidden: 'Сервер отказал в доступе к рабочей области.',
  unsupported: 'Эта сборка не понимает состояние рабочей области.',
} as const;

/** Собирает `Workspace` контракта. */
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
    version: 3,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
    ...overrides,
  } as unknown as Workspace;
}

/** Область прочитана и мутации доступны владельцу (`READY`). */
function readyState(overrides: Partial<WorkspaceSettingsState> = {}): WorkspaceSettingsState {
  return {
    phase: 'ready',
    lifecycle: 'READY',
    workspace: workspace(),
    version: 3,
    capabilities: {
      kind: 'shared',
      role: 'owner',
      canCreateNotes: true,
      canRename: true,
      canDelete: true,
      canRestore: false,
      canManageMembers: true,
      canInvite: true,
      unsupportedField: null,
    },
    actions: {
      canRename: true,
      canDelete: true,
      canRestore: false,
      renameBlockedReason: null,
      deleteBlockedReason: null,
      restoreBlockedReason: REASONS.notTombstoned,
    },
    pending: 'none',
    failure: null,
    conflict: false,
    expired: false,
    unsupportedField: null,
    ...overrides,
  };
}

/** Идёт сага: действий нет, причина названа (AC3, AC4). */
function deletingState(): WorkspaceSettingsState {
  return readyState({
    phase: 'deleting',
    lifecycle: 'DELETING',
    workspace: workspace({ lifecycle: 'DELETING' }),
    actions: {
      canRename: false,
      canDelete: false,
      canRestore: false,
      renameBlockedReason: REASONS.deletingActions,
      deleteBlockedReason: REASONS.deletingActions,
      restoreBlockedReason: REASONS.deletingRestore,
    },
  });
}

/** Область в окне восстановления (AC5). */
function tombstonedState(role: 'OWNER' | 'MEMBER' = 'OWNER'): WorkspaceSettingsState {
  const isOwner = role === 'OWNER';

  return readyState({
    phase: 'tombstoned',
    lifecycle: 'TOMBSTONED',
    workspace: workspace({ lifecycle: 'TOMBSTONED', role }),
    capabilities: {
      kind: 'shared',
      role: isOwner ? 'owner' : 'member',
      canCreateNotes: false,
      canRename: false,
      canDelete: false,
      canRestore: isOwner,
      canManageMembers: false,
      canInvite: false,
      unsupportedField: null,
    },
    actions: {
      canRename: false,
      canDelete: false,
      canRestore: isOwner,
      renameBlockedReason: REASONS.tombstonedRename,
      deleteBlockedReason: REASONS.tombstonedDelete,
      restoreBlockedReason: isOwner ? null : REASONS.role,
    },
  });
}

/** `TOMBSTONED` с отказом последнего действия (AC4, AC5). */
function tombstonedStateWithFailure(
  failure: NonNullable<WorkspaceSettingsState['failure']>,
): WorkspaceSettingsState {
  return { ...tombstonedState(), failure };
}

/** Окно закрыто сервером: `410` (AC5, AD-46). */
function goneState(): WorkspaceSettingsState {  return readyState({
    phase: 'gone',
    lifecycle: 'TOMBSTONED',
    expired: true,
    workspace: workspace({ lifecycle: 'TOMBSTONED' }),
    actions: {
      canRename: false,
      canDelete: false,
      canRestore: false,
      renameBlockedReason: REASONS.gone,
      deleteBlockedReason: REASONS.gone,
      restoreBlockedReason: REASONS.gone,
    },
  });
}

/** Вид экрана по умолчанию: форма закрыта, имя пустое. */
function view(overrides: Partial<WorkspaceSettingsScreenInput> = {}) {
  return workspaceSettingsScreenState({
    state: readyState(),
    online: true,
    renameOpen: false,
    deleteOpen: false,
    name: '',
    ...overrides,
  });
}

describe('словарь testID (AC9)', () => {
  it('содержит обязательный минимум из AC9', () => {
    const declared = Object.values(WORKSPACE_SETTINGS_SCREEN_TEST_IDS);

    for (const testID of WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS) {
      expect(declared).toContain(testID);
    }

    // Ожидание переписано в E8-S3: было 13, стало 23. Причина — AC8 стори
    // добавила десять идентификаторов секции участников в тот же обязательный
    // минимум (`workspace-members-*` и `workspace-member-*`). Второго словаря нет.
    // Переписано в E8-S4: 23 → 35. Причина — AC9 добавила двенадцать
    // идентификаторов секции приглашений (`workspace-invitations-*` и
    // `workspace-invitation-*`) в тот же список; словарь по-прежнему один.
    // Переписано в CAP-1 (стори «раскатка общей шапки»): 35 → 34. Причина —
    // имя области стало заголовком общей шапки, а его `testID`
    // (`page-header-title`) объявлен в `PAGE_HEADER_TEST_IDS` и проверяется
    // стражем `workspaceSettingsBoundary`; прежний `workspace-settings-name`
    // заменён явно, а не потерян.
    expect(WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS).toHaveLength(34);
  });

  it('десять идентификаторов участников объявлены и в словаре, и в разметке (E8-S3, AC8)', () => {
    const declared = Object.values(WORKSPACE_SETTINGS_SCREEN_TEST_IDS);

    for (const testID of [
      'workspace-members-list',
      'workspace-member-row',
      'workspace-member-email',
      'workspace-member-role',
      'workspace-member-joined',
      'workspace-member-remove',
      'workspace-members-empty',
      'workspace-members-forbidden',
      'workspace-members-error',
      'workspace-member-conflict',
    ]) {
      expect(declared).toContain(testID);
    }
  });

  it('идентификаторы не пересекаются с экраном списка', () => {
    for (const testID of WORKSPACE_SETTINGS_SCREEN_REQUIRED_TEST_IDS) {
      expect(testID.startsWith('workspaces-')).toBe(false);
    }
  });
});

describe('строки состояния и отказа (AC9)', () => {
  it('deleting: строка «идёт удаление», восстановления нет (AC3, AC4)', () => {
    const result = view({ state: deletingState() });

    expect(result.kind).toBe('deleting');
    expect(result.statusTestID).toBe(WORKSPACE_SETTINGS_SCREEN_TEST_IDS.deletionInProgress);
    expect(result.statusText).toBe(REASONS.deletingRestore);
    expect(result.restore.visible).toBe(false);
    expect(result.rename.available).toBe(false);
    expect(result.remove.available).toBe(false);
  });

  it('tombstoned: строка «ждёт восстановления», restore владельцу (AC5)', () => {
    const result = view({ state: tombstonedState() });

    expect(result.kind).toBe('tombstoned');
    expect(result.statusTestID).toBe(WORKSPACE_SETTINGS_SCREEN_TEST_IDS.tombstoned);
    expect(result.restore.visible).toBe(true);
    expect(result.restore.canPress).toBe(true);
    expect(result.restore.blockedText).toBeNull();
  });

  it('tombstoned у участника: кнопка есть, причина названа (AD-11)', () => {
    const result = view({ state: tombstonedState('MEMBER') });

    expect(result.restore.visible).toBe(true);
    expect(result.restore.canPress).toBe(false);
    expect(result.restore.blockedText).toBe(REASONS.role);
  });

  it('gone: восстановления нет вовсе, текст называет 410 (AC5, AD-46)', () => {
    const result = view({ state: goneState() });

    expect(result.kind).toBe('gone');
    expect(result.statusTestID).toBe(WORKSPACE_SETTINGS_SCREEN_TEST_IDS.gone);
    expect(result.restore.visible).toBe(false);
    expect(result.statusText).toContain('410');
  });

  it('forbidden: отдельная строка и ни одной формы (AC2, AD-11)', () => {
    const result = view({
      state: readyState({
        phase: 'forbidden',
        failure: {
          kind: 'forbidden',
          code: 'FORBIDDEN',
          repeatable: false,
          text: REASONS.forbidden,
        },
        actions: {
          canRename: false,
          canDelete: false,
          canRestore: false,
          renameBlockedReason: REASONS.forbidden,
          deleteBlockedReason: REASONS.forbidden,
          restoreBlockedReason: REASONS.forbidden,
        },
      }),
    });

    expect(result.kind).toBe('forbidden');
    expect(result.errorTestID).toBe(WORKSPACE_SETTINGS_SCREEN_TEST_IDS.forbidden);
    expect(result.rename.available).toBe(false);
    expect(result.remove.available).toBe(false);
    expect(result.showErrorRetry).toBe(false);
  });

  it('error: строка отказа с кодом и повтором, когда он осмыслен', () => {
    const local = view({
      state: readyState({
        failure: { kind: 'blocked', code: 'BLOCKED', repeatable: false, text: 'локальный запрет' },
      }),
    });

    expect(local.blockedText).toBe('локальный запрет');
    expect(local.errorTestID).toBeNull();

    const broken = view({
      state: readyState({
        phase: 'error',
        workspace: null,
        version: null,
        failure: { kind: 'network', code: null, repeatable: true, text: 'нужна сеть' },
      }),
    });

    expect(broken.kind).toBe('error');
    expect(broken.errorTestID).toBe(WORKSPACE_SETTINGS_SCREEN_TEST_IDS.error);
    expect(broken.showErrorRetry).toBe(true);
  });

  it('незнакомое состояние области даёт error, а не строку с угаданными правами', () => {
    const result = view({
      state: readyState({
        phase: 'error',
        unsupportedField: 'lifecycle',
        workspace: workspace({ lifecycle: 'PURGING' }),
        actions: {
          canRename: false,
          canDelete: false,
          canRestore: false,
          renameBlockedReason: REASONS.unsupported,
          deleteBlockedReason: REASONS.unsupported,
          restoreBlockedReason: REASONS.unsupported,
        },
      }),
    });

    expect(result.kind).toBe('error');
    expect(result.errorTestID).toBe(WORKSPACE_SETTINGS_SCREEN_TEST_IDS.error);
  });
});

describe('формы и занятость (AC1, AC3)', () => {
  it('READY: вход в переименование и удаление есть, восстановления нет', () => {
    const result = view();

    expect(result.rename.available).toBe(true);
    expect(result.remove.available).toBe(true);
    expect(result.rename.open).toBe(false);
    expect(result.remove.open).toBe(false);
    expect(result.restore.visible).toBe(false);
  });

  it('пустое имя не отправляется: кнопка недоступна (AC1)', () => {
    const empty = view({ renameOpen: true, name: '' });
    const filled = view({ renameOpen: true, name: 'Дача 2' });

    expect(empty.rename.open).toBe(true);
    expect(empty.rename.canSubmit).toBe(false);
    expect(filled.rename.canSubmit).toBe(true);
  });

  it('во время переименования поле закрыто, подпись — «сохраняем…» (AC1)', () => {
    const result = view({
      state: readyState({ pending: 'rename' }),
      renameOpen: true,
      name: 'Дача 2',
    });

    expect(result.rename.canSubmit).toBe(false);
    expect(result.rename.editable).toBe(false);
    expect(result.rename.submitLabel).toBe(WORKSPACE_SETTINGS_SCREEN_TEXTS.renamePending);
  });

  it('во время удаления виден «удаляем…», повторная кнопка недоступна (AC3)', () => {
    const result = view({ state: readyState({ pending: 'delete' }), deleteOpen: true });

    expect(result.remove.open).toBe(true);
    expect(result.remove.canConfirm).toBe(false);
    expect(result.remove.pendingText).toBe(WORKSPACE_SETTINGS_SCREEN_TEXTS.deletePending);
    expect(result.remove.confirmLabel).toBe(WORKSPACE_SETTINGS_SCREEN_TEXTS.deletePending);
  });

  it('отказ действия виден в прочитанном состоянии: баннер с кодом (AC4, AC5)', () => {
    // `409 IDEMPOTENCY_KEY_REUSED` на восстановлении: область прочитана
    // успешно, поэтому `errorText` пуст, но код обязан быть на экране.
    const result = view({
      state: tombstonedStateWithFailure({
        kind: 'problem',
        code: 'IDEMPOTENCY_KEY_REUSED',
        repeatable: false,
        text: 'ключ уже использован',
      }),
    });

    expect(result.errorText).toBeNull();
    expect(result.failureText).toBe('ключ уже использован');
    expect(result.failureCode).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(result.showFailureRetry).toBe(false);
  });

  it('сетевой отказ действия предлагает повтор, а не молчит (AC5)', () => {
    const result = view({
      state: readyState({
        failure: { kind: 'network', code: null, repeatable: true, text: 'нужна сеть' },
      }),
    });

    expect(result.failureText).toBe('нужна сеть');
    expect(result.showFailureRetry).toBe(true);
  });

  it('409 CONFLICT показывается отдельной строкой (AC2)', () => {
    const result = view({ state: readyState({ conflict: true }) });

    expect(result.conflictText).toBe(WORKSPACE_SETTINGS_SCREEN_TEXTS.conflictText);
  });

  it('вне AUTHENTICATED действия объяснены, а не просто выключены (AD-48)', () => {
    const result = view({ state: readyState({ pending: 'delete' }), online: false });

    expect(result.needsNetworkText).toBe(WORKSPACE_SETTINGS_SCREEN_TEXTS.needsNetwork);
    expect(result.rename.canSubmit).toBe(false);
    expect(result.remove.canConfirm).toBe(false);
  });
});

describe('PERSONAL без действий (AC8, AD-10)', () => {
  it('ни одной формы и ни одной кнопки жизненного цикла', () => {
    const result = view({
      state: readyState({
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
        actions: {
          canRename: false,
          canDelete: false,
          canRestore: false,
          renameBlockedReason: REASONS.personal,
          deleteBlockedReason: REASONS.personal,
          restoreBlockedReason: REASONS.personal,
        },
      }),
      renameOpen: true,
      deleteOpen: true,
    });

    expect(result.rename.available).toBe(false);
    expect(result.rename.open).toBe(false);
    expect(result.remove.available).toBe(false);
    expect(result.remove.open).toBe(false);
    expect(result.restore.visible).toBe(false);
    // Имя области при этом показывается: экран не «пустой», он просто без действий.
    expect(result.nameText).toBe('Дача');
  });

  it('PERSONAL в TOMBSTONED остаётся без восстановления', () => {
    const result = view({
      state: readyState({
        phase: 'tombstoned',
        lifecycle: 'TOMBSTONED',
        workspace: workspace({ kind: 'PERSONAL', lifecycle: 'TOMBSTONED' }),
        capabilities: {
          kind: 'personal',
          role: 'owner',
          canCreateNotes: false,
          canRename: false,
          canDelete: false,
          canRestore: false,
          canManageMembers: false,
          canInvite: false,
          unsupportedField: null,
        },
        actions: {
          canRename: false,
          canDelete: false,
          canRestore: false,
          renameBlockedReason: REASONS.tombstonedRename,
          deleteBlockedReason: REASONS.tombstonedDelete,
          restoreBlockedReason: REASONS.personal,
        },
      }),
    });

    expect(result.restore.visible).toBe(true);
    expect(result.restore.canPress).toBe(false);
    expect(result.restore.blockedText).toBe(REASONS.personal);
  });
});

describe('заголовок шапки: имя области, пока оно известно (CAP-1)', () => {
  it('пока область не прочитана, имени нет — подпись не выдумывается', () => {
    // С CAP-1 имя области — заголовок общей шапки. В загрузке строки `notes` нет,
    // и второй источник подписи не заводится: `nameText` пуст, `PageHeader`
    // рисует только подзаголовок «настройки области».
    const result = view({
      state: { ...readyState(), phase: 'loading', workspace: null },
    });

    expect(result.kind).toBe('loading');
    expect(result.hasWorkspace).toBe(false);
    expect(result.nameText).toBe('');
    expect(result.metaText).toBeNull();
  });

  it('имя прочитанной области приходит в `nameText` без изменений', () => {
    // Ровно это значение страница передаёт пропсом `title` шапки: обрезка и
    // многоточие — дело `PageHeader`, а не модели.
    expect(view().nameText).toBe('Дача');
  });
});

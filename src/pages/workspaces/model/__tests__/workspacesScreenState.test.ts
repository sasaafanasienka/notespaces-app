/**
 * Состояние экрана рабочих областей (E8-S1, AC7, AC8; AD-10, AD-38).
 *
 * Доказывается чистой функцией, без рендера. Входы собираются литералами, а не
 * вызовами среза: рендерера в стеке нет, а `entities/workspace` тянет React
 * Native через `useActiveWorkspace`, поэтому тест страницы не должен его
 * исполнять. Проверяется именно то, что решает страница:
 * - `testID`-словарь содержит обязательный минимум, и строки получают разные
 *   идентификаторы для личной и общей области (AC8);
 * - роль видна в строке (AD-11), а `PERSONAL` не получает ни одного действия —
 *   их просто нет в модели строки (AD-10);
 * - пустота, отказ и нераспознанное значение — три разных вида экрана (AD-38);
 * - форма создания показывает код отказа, повтор и «нужна сеть» (AC4, AC5).
 */

import { describe, expect, it } from 'vitest';

import type {
  WorkspaceCapabilities,
  WorkspaceCreateView,
  WorkspaceListFailure,
  WorkspaceListState,
  WorkspaceRow,
} from '@/entities/workspace';

import {
  WORKSPACES_SCREEN_REQUIRED_TEST_IDS,
  WORKSPACES_SCREEN_TEST_IDS,
  WORKSPACES_SCREEN_TEXTS,
  workspacesScreenState,
} from '../workspacesScreenState';

function capabilities(
  kind: 'personal' | 'shared',
  role: 'owner' | 'member',
): WorkspaceCapabilities {
  const owner = kind === 'shared' && role === 'owner';

  return {
    kind,
    role,
    canCreateNotes: true,
    canRename: owner,
    canDelete: owner,
    canRestore: owner,
    canManageMembers: owner,
    canInvite: owner,
    unsupportedField: null,
  };
}

function row(
  id: string,
  name: string,
  kind: 'personal' | 'shared',
  role: 'owner' | 'member',
): WorkspaceRow {
  return { id, name, kind, role, capabilities: capabilities(kind, role) };
}

function state(overrides: Partial<WorkspaceListState> = {}): WorkspaceListState {
  const rows = overrides.rows ?? [];

  return {
    phase: 'ready',
    rows,
    personal: rows.filter((entry) => entry.kind === 'personal'),
    shared: rows.filter((entry) => entry.kind === 'shared'),
    error: null,
    unsupportedField: null,
    count: rows.length,
    ...overrides,
  };
}

function failure(overrides: Partial<WorkspaceListFailure> = {}): WorkspaceListFailure {
  return {
    kind: 'network',
    code: null,
    repeatable: true,
    text: 'Нужно соединение с сервером — список рабочих областей не прочитан.',
    ...overrides,
  };
}

const IDLE_FORM: WorkspaceCreateView = {
  name: '',
  phase: 'idle',
  error: null,
  errorCode: null,
  repeatable: false,
  needsNetwork: false,
  canSubmit: false,
  createdRevision: 0,
};

function form(overrides: Partial<WorkspaceCreateView> = {}): WorkspaceCreateView {
  return { ...IDLE_FORM, ...overrides };
}

describe('словарь testID (AC7, AC8)', () => {
  it('содержит обязательный минимум из AC', () => {
    const values: readonly string[] = Object.values(WORKSPACES_SCREEN_TEST_IDS);

    for (const required of WORKSPACES_SCREEN_REQUIRED_TEST_IDS) {
      expect(values).toContain(required);
    }
  });

  it('не содержит ни одного действия над областью', () => {
    // S1 не рисует переименование, удаление, восстановление, участников и
    // приглашения — их не «прячут», их нет (AD-10).
    const values: readonly string[] = Object.values(WORKSPACES_SCREEN_TEST_IDS);

    for (const action of [
      'workspace-rename',
      'workspace-delete',
      'workspace-restore',
      'workspace-members',
      'workspace-invite',
      'workspace-transfer',
    ]) {
      expect(values).not.toContain(action);
    }
  });
});

describe('виды экрана (AC8, AD-38)', () => {
  it('loading', () => {
    const view = workspacesScreenState({
      list: state({ phase: 'loading', rows: [] }),
      form: form(),
      formOpen: false,
    });

    expect(view.kind).toBe('loading');
    expect(view.rows).toEqual([]);
    expect(view.emptyText).toBeNull();
  });

  it('ready: личная строка отдельно, общие своими строками', () => {
    const view = workspacesScreenState({
      list: state({
        rows: [
          row('01JPERSONAL', 'Личная', 'personal', 'owner'),
          row('01JSHARED', 'Дача', 'shared', 'member'),
        ],
      }),
      form: form(),
      formOpen: false,
    });

    expect(view.kind).toBe('ready');
    expect(view.rows.map((entry) => entry.testID)).toEqual([
      WORKSPACES_SCREEN_TEST_IDS.personalRow,
      WORKSPACES_SCREEN_TEST_IDS.sharedRow,
    ]);
    expect(view.rows[0]?.kindLabel).toBe(WORKSPACES_SCREEN_TEXTS.personalLabel);
    expect(view.rows[1]?.kindLabel).toBe(WORKSPACES_SCREEN_TEXTS.sharedLabel);
    expect(view.rows[1]?.roleLabel).toBe(WORKSPACES_SCREEN_TEXTS.memberLabel);
    expect(view.personalCount).toBe(1);
    expect(view.sharedCount).toBe(1);
  });

  it('empty — объяснение, а не ошибка', () => {
    const view = workspacesScreenState({
      list: state({ phase: 'empty', rows: [] }),
      form: form(),
      formOpen: false,
    });

    expect(view.kind).toBe('empty');
    expect(view.emptyText).toBe(WORKSPACES_SCREEN_TEXTS.emptyText);
    expect(view.errorText).toBeNull();
  });

  it('error: текст, код и осмысленность повтора', () => {
    const view = workspacesScreenState({
      list: state({ phase: 'error', rows: [], error: failure() }),
      form: form(),
      formOpen: false,
    });

    expect(view.kind).toBe('error');
    expect(view.errorText).toBe(failure().text);
    expect(view.errorCode).toBeNull();
    expect(view.showErrorRetry).toBe(true);
  });

  it('page-limit: повтор не предлагается', () => {
    const view = workspacesScreenState({
      list: state({
        phase: 'error',
        rows: [],
        error: failure({
          kind: 'page-limit',
          code: 'WORKSPACE_LIST_PAGE_LIMIT',
          repeatable: false,
          text: 'Проход по списку остановлен на 1000 страницах',
        }),
      }),
      form: form(),
      formOpen: false,
    });

    expect(view.kind).toBe('error');
    expect(view.errorCode).toBe('WORKSPACE_LIST_PAGE_LIMIT');
    expect(view.showErrorRetry).toBe(false);
  });

  it('unsupported: объяснение по нераспознанному полю', () => {
    const kinds = [
      { field: 'role', expected: WORKSPACES_SCREEN_TEXTS.unsupportedRole },
      { field: 'kind', expected: WORKSPACES_SCREEN_TEXTS.unsupportedKind },
      { field: 'lifecycle', expected: WORKSPACES_SCREEN_TEXTS.unsupportedLifecycle },
    ] as const;

    for (const entry of kinds) {
      const view = workspacesScreenState({
        list: state({
          phase: 'unsupported',
          rows: [],
          unsupportedField: entry.field,
        }),
        form: form(),
        formOpen: false,
      });

      expect(view.kind).toBe('unsupported');
      expect(view.unsupportedText).toBe(entry.expected);
      expect(view.rows).toEqual([]);
    }
  });
});

describe('форма создания (AC3, AC4, AC5)', () => {
  it('закрыта, пока не нажали «Новая область»', () => {
    const view = workspacesScreenState({
      list: state({ phase: 'empty', rows: [] }),
      form: form({ name: 'Дача' }),
      formOpen: false,
    });

    expect(view.create.open).toBe(false);
    expect(view.create.submitLabel).toBe(WORKSPACES_SCREEN_TEXTS.createSubmit);
  });

  it('показывает код отказа и повтор для сетевого отказа', () => {
    const view = workspacesScreenState({
      list: state({ phase: 'empty', rows: [] }),
      form: form({
        name: 'Дача',
        phase: 'failed',
        error: 'Нужно соединение с сервером',
        errorCode: 'NETWORK',
        repeatable: true,
      }),
      formOpen: true,
    });

    expect(view.create.open).toBe(true);
    expect(view.create.errorCode).toBe('NETWORK');
    expect(view.create.errorText).toBe('Нужно соединение с сервером');
    expect(view.create.showRetry).toBe(true);
  });

  it('IDEMPOTENCY_KEY_REUSED показывается без повтора', () => {
    const view = workspacesScreenState({
      list: state({ phase: 'empty', rows: [] }),
      form: form({
        name: 'Дача',
        phase: 'failed',
        error: 'Сервер уже видел этот ключ',
        errorCode: 'IDEMPOTENCY_KEY_REUSED',
        repeatable: false,
      }),
      formOpen: true,
    });

    expect(view.create.errorCode).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(view.create.showRetry).toBe(false);
  });

  it('в DEGRADED объясняет «нужна сеть» и не даёт отправить', () => {
    const view = workspacesScreenState({
      list: state({ phase: 'empty', rows: [] }),
      form: form({ name: 'Дача', needsNetwork: true, canSubmit: false }),
      formOpen: true,
    });

    expect(view.create.needsNetworkText).toBe(WORKSPACES_SCREEN_TEXTS.needsNetwork);
    expect(view.create.canSubmit).toBe(false);
  });

  it('во время запроса подпись другая, кнопка не нажимается', () => {
    const view = workspacesScreenState({
      list: state({ phase: 'empty', rows: [] }),
      form: form({ name: 'Дача', phase: 'pending', canSubmit: false }),
      formOpen: true,
    });

    expect(view.create.submitLabel).toBe(WORKSPACES_SCREEN_TEXTS.createPending);
    expect(view.create.canSubmit).toBe(false);
  });
});

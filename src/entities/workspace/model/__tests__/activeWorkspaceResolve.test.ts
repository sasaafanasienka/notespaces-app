/**
 * Резолв активного workspace (E8-S6, AC1, AC3, AC6; AD-10, AD-24, AD-38).
 *
 * Главное, что доказывается без рендера и без сети:
 * - выбор главнее личной области, но только если он есть в списке и `READY`;
 * - исчезнувший или не-`READY` выбор не «залипает», а сбрасывается на PERSONAL;
 * - «взять первый `SHARED`» не выбирается никогда: `null` — валидный ответ;
 * - `PERSONAL` нельзя потерять сменой выбора: он остаётся кандидатом;
 * - снятие мёртвого выбора (`reconcileWorkspaceSelection`) применяет то же
 *   правило к хранилищу процесса.
 */

import { afterEach, describe, expect, it } from 'vitest';

import {
  getWorkspaceSelection,
  resetWorkspaceSelection,
  selectWorkspace,
} from '../activeWorkspaceSelection';
import {
  knownWorkspaceCandidates,
  personalWorkspaceCandidateId,
  reconcileWorkspaceSelection,
  resolveActiveWorkspace,
  workspaceCandidates,
  type ActiveWorkspaceCandidate,
} from '../activeWorkspaceResolve';

function candidate(
  id: string,
  kind: 'PERSONAL' | 'SHARED',
  lifecycle: ActiveWorkspaceCandidate['lifecycle'] = 'READY',
  name: string | null = id,
): ActiveWorkspaceCandidate {
  return { id, name, kind, lifecycle };
}

const PERSONAL = '01JPERSONAL000000000000001';
const SHARED_A = '01JSHAREDA0000000000000001';
const SHARED_B = '01JSHAREDB0000000000000001';

const ALL: readonly ActiveWorkspaceCandidate[] = [
  candidate(PERSONAL, 'PERSONAL'),
  candidate(SHARED_A, 'SHARED'),
  candidate(SHARED_B, 'SHARED'),
];

afterEach(() => {
  // Хранилище живёт на процесс: без сброса следующий тест увидел бы чужой выбор.
  resetWorkspaceSelection();
});

describe('resolveActiveWorkspace (AC1, AC3)', () => {
  it('выбор есть в списке и READY — активен он', () => {
    const active = resolveActiveWorkspace({
      selection: SHARED_A,
      personalWorkspaceId: PERSONAL,
      workspaces: ALL,
    });

    expect(active).toEqual({
      id: SHARED_A,
      name: SHARED_A,
      kind: 'SHARED',
      source: 'selection',
    });
  });

  it('выбор на PERSONAL возвращается как выбор: у него есть имя (AC1)', () => {
    const active = resolveActiveWorkspace({
      selection: PERSONAL,
      personalWorkspaceId: PERSONAL,
      workspaces: ALL,
    });

    expect(active?.source).toBe('selection');
    expect(active?.kind).toBe('PERSONAL');
  });

  it('без выбора активна PERSONAL', () => {
    const active = resolveActiveWorkspace({
      selection: null,
      personalWorkspaceId: PERSONAL,
      workspaces: ALL,
    });

    expect(active).toEqual({
      id: PERSONAL,
      name: PERSONAL,
      kind: 'PERSONAL',
      source: 'personal',
    });
  });

  it('исчезнувший выбор сбрасывается на PERSONAL, а не остаётся мёртвым', () => {
    const active = resolveActiveWorkspace({
      selection: '01JGONE0000000000000000001',
      personalWorkspaceId: PERSONAL,
      workspaces: ALL,
    });

    expect(active?.id).toBe(PERSONAL);
    expect(active?.source).toBe('personal');
  });

  it('DELETING и TOMBSTONED не выбираются (AC3, AC6)', () => {
    for (const lifecycle of ['DELETING', 'TOMBSTONED'] as const) {
      const active = resolveActiveWorkspace({
        selection: SHARED_A,
        personalWorkspaceId: PERSONAL,
        workspaces: [candidate(PERSONAL, 'PERSONAL'), candidate(SHARED_A, 'SHARED', lifecycle)],
      });

      expect(active?.id).toBe(PERSONAL);
      expect(active?.source).toBe('personal');
    }
  });

  it('никогда не «первый SHARED»: без PERSONAL ответ null (AC3)', () => {
    const active = resolveActiveWorkspace({
      selection: null,
      personalWorkspaceId: null,
      workspaces: ALL,
    });

    expect(active).toBeNull();
  });

  it('PERSONAL, которого нет в списке, не подменяется первой областью', () => {
    const active = resolveActiveWorkspace({
      selection: null,
      personalWorkspaceId: '01JABSENT00000000000000001',
      workspaces: [candidate(SHARED_A, 'SHARED')],
    });

    expect(active).toBeNull();
  });

  it('пустой список — null, а не исключение', () => {
    expect(
      resolveActiveWorkspace({ selection: SHARED_A, personalWorkspaceId: PERSONAL, workspaces: [] }),
    ).toBeNull();
  });

  it('PERSONAL не теряется сменой выбора: он остаётся кандидатом (AC3)', () => {
    const selectedA = resolveActiveWorkspace({
      selection: SHARED_A,
      personalWorkspaceId: PERSONAL,
      workspaces: ALL,
    });
    const backToPersonal = resolveActiveWorkspace({
      selection: null,
      personalWorkspaceId: PERSONAL,
      workspaces: ALL,
    });

    expect(selectedA?.id).toBe(SHARED_A);
    expect(backToPersonal?.id).toBe(PERSONAL);
  });
});

describe('кандидаты резолвера (AC3, AC5)', () => {
  it('строки списка областей превращаются в кандидатов с lifecycle', () => {
    const rows = [
      {
        id: SHARED_A,
        name: 'Дача',
        kind: 'shared' as const,
        role: 'member' as const,
        lifecycle: 'DELETING' as const,
        capabilities: {
          kind: 'shared' as const,
          role: 'member' as const,
          canCreateNotes: false,
          canRename: false,
          canDelete: false,
          canRestore: false,
          canManageMembers: false,
          canInvite: false,
          unsupportedField: null,
        },
      },
    ];

    expect(workspaceCandidates(rows)).toEqual([
      { id: SHARED_A, name: 'Дача', kind: 'SHARED', lifecycle: 'DELETING' },
    ]);
  });

  it('личная область — ровно одна READY-область вида PERSONAL, иначе null', () => {
    expect(personalWorkspaceCandidateId(ALL)).toBe(PERSONAL);
    expect(
      personalWorkspaceCandidateId([candidate(PERSONAL, 'PERSONAL', 'TOMBSTONED')]),
    ).toBeNull();
    expect(
      personalWorkspaceCandidateId([
        candidate(PERSONAL, 'PERSONAL'),
        candidate('01JPERSONAL2000000000000002', 'PERSONAL'),
      ]),
    ).toBeNull();
    expect(personalWorkspaceCandidateId([])).toBeNull();
  });

  it('экран заметок знает личную область и выбор, без дублей (AC5)', () => {
    const known = knownWorkspaceCandidates({
      personalWorkspaceId: PERSONAL,
      selection: { workspaceId: SHARED_A, name: 'Дача', kind: 'SHARED' },
    });

    expect(known).toEqual([
      { id: SHARED_A, name: 'Дача', kind: 'SHARED', lifecycle: 'READY' },
      { id: PERSONAL, name: null, kind: 'PERSONAL', lifecycle: 'READY' },
    ]);

    // Выбор на саму личную область не создаёт второй кандидат с тем же id.
    expect(
      knownWorkspaceCandidates({
        personalWorkspaceId: PERSONAL,
        selection: { workspaceId: PERSONAL, name: 'Личная', kind: 'PERSONAL' },
      }),
    ).toEqual([{ id: PERSONAL, name: 'Личная', kind: 'PERSONAL', lifecycle: 'READY' }]);
  });

  it('без выбора и без личной области список кандидатов пуст — не «все области»', () => {
    expect(knownWorkspaceCandidates({ personalWorkspaceId: null, selection: null })).toEqual([]);
  });

  it('DEGRADED: выбор, сделанный раньше, остаётся активным на локальных данных (AC5)', () => {
    // Экран заметок не читает список областей: он передаёт то, что знает.
    const known = knownWorkspaceCandidates({
      personalWorkspaceId: PERSONAL,
      selection: { workspaceId: SHARED_A, name: 'Дача', kind: 'SHARED' },
    });

    const active = resolveActiveWorkspace({
      selection: SHARED_A,
      personalWorkspaceId: PERSONAL,
      workspaces: known,
    });

    expect(active?.id).toBe(SHARED_A);
  });
});

describe('снятие мёртвого выбора (AC3)', () => {
  it('живой выбор не снимается', () => {
    selectWorkspace({ workspaceId: SHARED_A, name: 'A', kind: 'SHARED' });

    const removed = reconcileWorkspaceSelection({
      selection: SHARED_A,
      personalWorkspaceId: PERSONAL,
      workspaces: ALL,
    });

    expect(removed).toBe(false);
    expect(getWorkspaceSelection()?.workspaceId).toBe(SHARED_A);
  });

  it('переименованная область обновляет подпись, а не остаётся старой (AC1)', () => {
    selectWorkspace({ workspaceId: SHARED_A, name: 'Дача', kind: 'SHARED' });

    const removed = reconcileWorkspaceSelection({
      selection: SHARED_A,
      personalWorkspaceId: PERSONAL,
      workspaces: [candidate(PERSONAL, 'PERSONAL'), candidate(SHARED_A, 'SHARED', 'READY', 'Дача у озера')],
    });

    expect(removed).toBe(false);
    expect(getWorkspaceSelection()).toEqual({
      workspaceId: SHARED_A,
      name: 'Дача у озера',
      kind: 'SHARED',
    });
  });

  it('исчезнувший выбор снимается: активной становится PERSONAL', () => {
    selectWorkspace({ workspaceId: SHARED_A, name: 'A', kind: 'SHARED' });

    const removed = reconcileWorkspaceSelection({
      selection: SHARED_A,
      personalWorkspaceId: PERSONAL,
      workspaces: [candidate(PERSONAL, 'PERSONAL')],
    });

    expect(removed).toBe(true);
    expect(getWorkspaceSelection()).toBeNull();
  });

  it('выбор на TOMBSTONED снимается (AC6)', () => {
    selectWorkspace({ workspaceId: SHARED_A, name: 'A', kind: 'SHARED' });

    reconcileWorkspaceSelection({
      selection: SHARED_A,
      personalWorkspaceId: PERSONAL,
      workspaces: [candidate(PERSONAL, 'PERSONAL'), candidate(SHARED_A, 'SHARED', 'TOMBSTONED')],
    });

    expect(getWorkspaceSelection()).toBeNull();
  });

  it('без выбора снимать нечего', () => {
    expect(
      reconcileWorkspaceSelection({ selection: null, personalWorkspaceId: PERSONAL, workspaces: ALL }),
    ).toBe(false);
  });

  it('устаревший вход не воскрешает прежний выбор поверх нового', () => {
    // Пользователь уже выбрал B, а экран ещё держит вход со старым A.
    selectWorkspace({ workspaceId: SHARED_B, name: 'B', kind: 'SHARED' });

    const removed = reconcileWorkspaceSelection({
      selection: SHARED_A,
      personalWorkspaceId: PERSONAL,
      workspaces: [candidate(PERSONAL, 'PERSONAL'), candidate(SHARED_A, 'SHARED', 'READY', 'A')],
    });

    expect(removed).toBe(false);
    expect(getWorkspaceSelection()?.workspaceId).toBe(SHARED_B);
  });
});

import { describe, expect, it } from 'vitest';

import type { WorkspaceCapabilities, WorkspaceRow } from '@/entities/workspace';

import { workspaceDirectoryRows } from '../directoryRows';

/**
 * Что попадает в справочник имён после чтения списка областей (миграция v8).
 *
 * Правило проверяется без рендера: писать имена можно только по полному ответу
 * сервера (`ready`), а после `loading`/`error`/`unsupported`/`empty` писать
 * нечего.
 */

function capabilities(): WorkspaceCapabilities {
  return {
    kind: 'shared',
    role: 'owner',
    canCreateNotes: true,
    canRename: true,
    canDelete: true,
    canRestore: false,
    canManageMembers: true,
    canInvite: true,
    unsupportedField: null,
  };
}

function row(id: string, name: string): WorkspaceRow {
  return { id, name, kind: 'shared', role: 'owner', lifecycle: 'READY', capabilities: capabilities() };
}

describe('workspaceDirectoryRows: фаза списка → что писать в справочник', () => {
  it('ready → строки списка', () => {
    const rows = [row('ws-a', 'Работа'), row('ws-b', 'Дом')];

    expect(workspaceDirectoryRows('ready', rows)).toEqual(rows);
  });

  it('loading/error/unsupported → ничего: строки не подтверждены сервером', () => {
    const rows = [row('ws-a', 'Работа')];

    for (const phase of ['loading', 'error', 'unsupported'] as const) {
      expect(workspaceDirectoryRows(phase, rows), phase).toEqual([]);
    }
  });

  it('empty → ничего: полный ответ без строк не чистит справочник', () => {
    expect(workspaceDirectoryRows('empty', [])).toEqual([]);
  });
});

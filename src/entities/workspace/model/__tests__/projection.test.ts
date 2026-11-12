import { describe, expect, it } from 'vitest';

import type { ProjectionClient } from '@/shared/lib/sync';
import type { Db } from '@/shared/lib/storage';

import { getProjectionRefresher, resetProjectionRefresher } from '../projection';

/**
 * Синглтон движка проекции (AC6, AD-41).
 *
 * Проверяется именно идентичность: два «экрана» обязаны получить один движок,
 * иначе у каждого будет свой single-flight и своя версия проекции — и список
 * одного экрана не увидит строк, записанных другим (дефект, наблюдавшийся на
 * устройстве при входе).
 */

const client: ProjectionClient = {
  listWorkspaces: async () => ({ items: [], nextCursor: null }),
  listNotes: async () => ({ items: [], nextCursor: null }),
};

const options = {
  client,
  openDatabase: async () => ({}) as Db,
};

describe('projection singleton', () => {
  it('returns the same refresher for every caller (AC6)', () => {
    const first = getProjectionRefresher(options);
    const second = getProjectionRefresher(options);

    expect(second).toBe(first);
  });

  it('keeps the single-flight and the version across mounts', () => {
    const refresher = getProjectionRefresher(options);

    // Версия проекции — свойство приложения, а не экрана: сброс не обнуляет её,
    // иначе список, прочитавший версию N, не заметил бы смену пользователя.
    const before = refresher.getSnapshot().revision;
    resetProjectionRefresher();

    expect(refresher.getSnapshot().revision).toBe(before);
    expect(refresher.getSnapshot().workspaceId).toBeNull();
    expect(refresher.getSnapshot().phase).toBe('idle');
  });
});

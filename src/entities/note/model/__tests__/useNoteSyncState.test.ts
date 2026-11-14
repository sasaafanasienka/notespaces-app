/**
 * Снимок синхронизации в срезе `entities/note` (E6-S6, AC5–AC7).
 *
 * Проверяется то, что можно проверить без рендерера: контроллер перечитывает
 * снимок, не путает «конфликт разрешён» с «конфликта нет», не разрешает
 * недоступную резолюцию и не подменяет код отказа, которого не знает. Рендерера и
 * сети в стеке нет, поэтому ядро проверяется напрямую, а хук остаётся тонкой
 * привязкой `useSyncExternalStore`.
 */

import { describe, expect, it } from 'vitest';

import {
  createNoteSyncController,
  EMPTY_NOTE_SYNC_SNAPSHOT,
  type NoteSyncController,
  type NoteSyncState,
} from '../useNoteSyncState';

const conflictState: NoteSyncState = {
  kind: 'conflict',
  entityId: 'note-1',
  commandId: 'cmd-1',
  type: 'DELETE_NOTE',
  conflict: {
    entityId: 'note-1',
    currentVersion: 4,
    fields: [{ path: 'title', base: 'a', local: 'b', remote: 'c' }],
  },
  resolution: { resolvable: true },
};

function makeController(
  overrides: {
    readonly states?: () => Promise<ReadonlyMap<string, NoteSyncState>>;
    readonly resolve?: (state: NoteSyncState) => Promise<void>;
  } = {},
): NoteSyncController {
  return createNoteSyncController({
    readStates: overrides.states ?? (async () => new Map([['note-1', conflictState]])),
    resolve: overrides.resolve ?? (async () => undefined),
  });
}

describe('createNoteSyncController', () => {
  it('starts from an empty snapshot: no states, no error', () => {
    const controller = makeController();

    expect(controller.getSnapshot()).toBe(EMPTY_NOTE_SYNC_SNAPSHOT);
    expect(controller.getSnapshot().states.size).toBe(0);
    expect(controller.getSnapshot().error).toBeNull();
  });

  it('replaces the snapshot on refresh and notifies subscribers', async () => {
    const controller = makeController();
    let notifications = 0;

    const unsubscribe = controller.subscribe(() => {
      notifications += 1;
    });

    await controller.refresh();

    expect(controller.getSnapshot().states.get('note-1')).toEqual(conflictState);
    expect(notifications).toBe(1);
    unsubscribe();
  });

  it('keeps the last snapshot and reports an error when the read fails', async () => {
    let fail = false;
    const controller = makeController({
      states: async () => {
        if (fail) throw new Error('база не прочитана');

        return new Map([['note-1', conflictState]]);
      },
    });

    await controller.refresh();
    fail = true;
    await controller.refresh();

    expect(controller.getSnapshot().states.get('note-1')).toEqual(conflictState);
    expect(controller.getSnapshot().error).toBe('база не прочитана');
  });

  it('resolves a resolvable conflict through the port and refreshes afterwards', async () => {
    const resolved: string[] = [];
    let reads = 0;
    const controller = makeController({
      states: async () => {
        reads += 1;

        return new Map([['note-1', conflictState]]);
      },
      resolve: async (state) => {
        resolved.push(state.commandId);
      },
    });

    await controller.refresh();
    const result = await controller.resolve('note-1');

    expect(result).toBe(true);
    expect(resolved).toEqual(['cmd-1']);
    expect(reads).toBe(2);
  });

  it('does not resolve what is not a conflict or not resolvable', async () => {
    const resolved: string[] = [];
    const blocked: NoteSyncState = {
      ...conflictState,
      resolution: { resolvable: false, reason: 'CREATE_NOTE' },
    };
    const controller = makeController({
      states: async () => new Map([['note-1', blocked]]),
      resolve: async (state) => {
        resolved.push(state.commandId);
      },
    });

    await controller.refresh();

    expect(await controller.resolve('note-1')).toBe(false);
    expect(await controller.resolve('note-absent')).toBe(false);
    expect(resolved).toEqual([]);
  });

  it('surfaces a resolution failure as an error and keeps the snapshot', async () => {
    const controller = makeController({
      resolve: async () => {
        throw new Error('конфликт испорчен');
      },
    });

    await controller.refresh();
    const result = await controller.resolve('note-1');

    expect(result).toBe(false);
    expect(controller.getSnapshot().error).toBe('конфликт испорчен');
    expect(controller.getSnapshot().states.get('note-1')).toEqual(conflictState);
  });

  it('stops notifying and reading after dispose', async () => {
    const controller = makeController();
    let notifications = 0;

    controller.subscribe(() => {
      notifications += 1;
    });
    await controller.refresh();
    controller.dispose();
    await controller.refresh();

    expect(notifications).toBe(1);
    expect(await controller.resolve('note-1')).toBe(false);
  });
});

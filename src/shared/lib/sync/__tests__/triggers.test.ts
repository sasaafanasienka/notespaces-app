/**
 * Тесты триггеров сессии (E6-S7; AC3).
 *
 * Проверяется ровно то, чего нельзя увидеть в сети: какие события просят прогон,
 * сколько их на самом деле, и что в модулях триггеров нет ни сети, ни собственных
 * таймеров. Статический страж — часть AC3: «NetInfo и таймеры» — это то, что
 * легко вернуть незаметно.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { AppStateLike } from '@/shared/lib/realtime';

import { subscribeLocalCommit } from '../localCommits';
import {
  createSyncTriggers,
  notifyLocalCommit,
  resetLocalCommitListeners,
} from '../triggers';
import type { SyncRunResult } from '../session';
import { completePull, openScriptedSession } from './sessionSupport';

/** `AppState`, который тест двигает руками: ни одного реального события. */
function createAppState(): { readonly port: AppStateLike; emit(state: string): void } {
  const listeners = new Set<(state: string) => void>();

  return {
    port: {
      currentState: 'active',
      addEventListener: (_type, listener) => {
        listeners.add(listener);

        return {
          remove: () => {
            listeners.delete(listener);
          },
        };
      },
    },
    emit(state: string): void {
      for (const listener of Array.from(listeners)) listener(state);
    },
  };
}

/** Прогон, который завершается «пропущено»: триггеру этого достаточно. */
export function skippedRun(): SyncRunResult {
  return {
    outcome: 'skipped',
    skipped: 'not-authenticated',
    reason: 'gesture',
    runs: 1,
    restarts: 0,
    phases: [],
    snapshotPages: 0,
    pushBatches: 0,
    pushedCommands: 0,
    pullCalls: 0,
    pullPages: 0,
    duplicateResults: 0,
    conflictResults: 0,
    rejectedResults: 0,
    tickets: 0,
    ticketFailures: 0,
    exchangeNotes: 0,
    compactions: 0,
    compactionFailures: 0,
    changedNoteIds: [],
    prefetchNoteIds: [],
    rejectedCodes: new Map(),
    startedAt: 0,
    durationMs: 0,
  };
}

describe('триггеры сессии (AC3)', () => {
  it('AppState active и локальный коммит просят прогон, background — нет', async () => {
    resetLocalCommitListeners();

    const appState = createAppState();
    const reasons: string[] = [];
    const triggers = createSyncTriggers({
      runSync: async (reason) => {
        reasons.push(reason);

        return skippedRun();
      },
      appState: appState.port,
      now: () => 1000,
    });

    triggers.start();

    appState.emit('active');
    await Promise.resolve();
    appState.emit('background');
    notifyLocalCommit('content');
    notifyLocalCommit('outbox');
    await Promise.resolve();

    expect(reasons).toEqual(['foreground', 'local-commit', 'local-commit']);

    triggers.stop();
    appState.emit('active');
    notifyLocalCommit('content');
    await Promise.resolve();

    expect(reasons).toHaveLength(3);
  });

  it('жест syncNow просит прогон и обновляет снимок', async () => {
    const triggers = createSyncTriggers({
      runSync: async () => skippedRun(),
      now: () => 2000,
    });

    const snapshot = await triggers.syncNow();

    expect(snapshot.runs).toBe(1);
    expect(snapshot.running).toBe(false);
    expect(snapshot.lastOutcome).toBe('skipped');
    expect(snapshot.lastSkip).toBe('not-authenticated');
    expect(snapshot.lastFinishedAt).toBe(2000);
    expect(triggers.getSnapshot()).toBe(snapshot);
  });

  it('отказ прогона не выбрасывается наружу: наружу уходит только код', async () => {
    const triggers = createSyncTriggers({
      runSync: async () => {
        throw new Error('NETWORK_IS_DOWN: secret detail with payload');
      },
      now: () => 3000,
    });

    const snapshot = await triggers.syncNow();

    expect(snapshot.lastOutcome).toBe('failed');
    expect(snapshot.lastFailureCode).toBe('Error');
    // Сообщение не сохранено: в нём мог быть `detail` ответа (AD-39).
    expect(JSON.stringify(snapshot)).not.toContain('secret detail');
  });

  it('пять триггеров дают один дополнительный прогон — на уровне сессии (AC3)', async () => {
    const scripted = await openScriptedSession({ hold: 'push', firstPull: completePull() });
    const triggers = createSyncTriggers({
      runSync: (reason) => scripted.session.runSync(reason),
      now: () => 4000,
    });

    const first = triggers.requestSync('foreground');
    const others = [
      triggers.requestSync('local-commit'),
      triggers.requestSync('local-commit'),
      triggers.requestSync('foreground'),
      triggers.requestSync('gesture'),
    ];

    expect(triggers.getSnapshot().running).toBe(true);

    scripted.pushGate.resolve({ outcome: 'empty' });

    const [snapshot] = await Promise.all([first, ...others]);

    expect(scripted.calls.push).toBe(2);
    expect(snapshot.lastOutcome).toBe('completed');
    expect(triggers.getSnapshot().running).toBe(false);
  });

  it('событие локального коммита переживает бросающего слушателя', () => {
    resetLocalCommitListeners();
    const seen: string[] = [];

    subscribeLocalCommit(() => {
      throw new Error('listener failed');
    });
    subscribeLocalCommit((kind) => seen.push(kind));

    expect(() => notifyLocalCommit('outbox')).not.toThrow();
    expect(seen).toEqual(['outbox']);
    resetLocalCommitListeners();
  });

  it('в triggers.ts и session.ts нет NetInfo, setInterval и setTimeout (AC3)', () => {
    const directory = fileURLToPath(new URL('..', import.meta.url));
    const sources = ['triggers.ts', 'localCommits.ts', 'session.ts'].map((name) => ({
      name,
      text: readFileSync(`${directory}/${name}`, 'utf8'),
    }));

    for (const source of sources) {
      expect(source.text, source.name).not.toContain('NetInfo');
      expect(source.text, source.name).not.toContain('setInterval');
      expect(source.text, source.name).not.toContain('setTimeout');
    }
  });
});

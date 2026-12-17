import { describe, expect, it } from 'vitest';

import {
  EDIT_LEASE_HEARTBEAT_INTERVAL_MS,
  HTTP_BASE_DELAY_MS,
  HTTP_MAX_ATTEMPTS,
} from '@/shared/config';

import {
  createEditLeaseController,
  type EditLeaseGrantOutcome,
  type EditLeaseObserveOutcome,
  type EditLeaseTimers,
} from '../editLeaseController';
import {
  describeEditSessionPresentation,
  type EditSessionState,
  type LeaseGrantInput,
  type LeaseObservationInput,
} from '../editSessionState';

/**
 * Жизненный цикл права записи (E11-S3; AD-56, AD-57): наблюдение, acquire,
 * heartbeat по контрактному интервалу, повторы только retryable с той же
 * идентичностью, типизированная потеря и освобождение без outbox/awareness.
 */

const LEASE: LeaseGrantInput = {
  editSessionId: 'session-1',
  fence: 1,
  expiresAt: '2026-12-16T00:00:30.000Z',
  holderUserId: 'u1',
  noteGeneration: 1,
  workspaceAuthorizationEpoch: 1,
  acquiredAt: '2026-12-16T00:00:00.000Z',
};

const FREE: LeaseObservationInput = {
  state: 'FREE',
  lease: null,
  savedRevision: 1,
  noteGeneration: 1,
};

const BUSY_OTHER: LeaseObservationInput = {
  state: 'BUSY',
  lease: {
    holderUserId: 'u2',
    editSessionId: 'session-other',
    expiresAt: '2026-12-16T00:00:30.000Z',
    fence: 7,
    noteGeneration: 1,
    workspaceAuthorizationEpoch: 1,
  },
  savedRevision: 1,
  noteGeneration: 1,
};

function createManualTimers() {
  let nextId = 1;
  let scheduled: Array<{ readonly id: number; readonly handler: () => void; readonly ms: number }> =
    [];

  const timers: EditLeaseTimers = {
    setTimeout(handler, ms) {
      const id = nextId;
      nextId += 1;
      scheduled.push({ id, handler, ms });
      return id;
    },
    clearTimeout(handle) {
      scheduled = scheduled.filter((entry) => entry.id !== handle);
    },
  };

  return {
    timers,
    get pending() {
      return scheduled;
    },
    runNext(): number {
      const entry = scheduled.shift();
      if (entry === undefined) throw new Error('expected a scheduled timer');
      entry.handler();
      return entry.ms;
    },
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

interface HarnessOptions {
  readonly acquire?: (input: {
    readonly editSessionId: string;
    readonly requestId: string;
  }) => Promise<EditLeaseGrantOutcome>;
  readonly renew?: (input: {
    readonly editSessionId: string;
    readonly fence: number;
    readonly requestId: string;
  }) => Promise<EditLeaseGrantOutcome>;
  readonly observe?: () => Promise<EditLeaseObserveOutcome>;
}

async function createHarness(options: HarnessOptions = {}) {
  const manual = createManualTimers();
  const calls = {
    acquire: [] as Array<{ editSessionId: string; requestId: string }>,
    renew: [] as Array<{ editSessionId: string; fence: number; requestId: string }>,
    release: [] as Array<{ editSessionId: string; fence: number }>,
    observe: 0,
  };
  let acquireOutcome: EditLeaseGrantOutcome = { ok: false, code: 'UNSUPPORTED' };
  const renewOutcomes: EditLeaseGrantOutcome[] = [];
  const observeOutcomes: EditLeaseObserveOutcome[] = [];
  let counter = 0;
  const states: EditSessionState[] = [];

  const controller = createEditLeaseController({
    acquire: async (input) => {
      calls.acquire.push(input);
      return options.acquire ? options.acquire(input) : acquireOutcome;
    },
    renew: async (input) => {
      calls.renew.push(input);
      if (options.renew) return options.renew(input);
      return renewOutcomes.shift() ?? { ok: false, code: 'UNSUPPORTED' };
    },
    release: async (input) => {
      calls.release.push(input);
    },
    observe: async () => {
      calls.observe += 1;
      if (options.observe) return options.observe();
      return observeOutcomes.shift() ?? { ok: true, observation: FREE };
    },
    timers: manual.timers,
    random: () => 0.5,
    createUlid: () => {
      counter += 1;
      return `01K8E9J6DGNQ4X2ZH4T7W3C5${String(counter).padStart(2, '0')}`;
    },
    ownUserId: 'u1',
    onState: (next) => {
      states.push(next);
    },
  });

  return {
    controller,
    manual,
    calls,
    states,
    setAcquire(outcome: EditLeaseGrantOutcome) {
      acquireOutcome = outcome;
    },
    pushRenew(outcome: EditLeaseGrantOutcome) {
      renewOutcomes.push(outcome);
    },
    pushObserve(outcome: EditLeaseObserveOutcome) {
      observeOutcomes.push(outcome);
    },
  };
}

async function startEditing(harness: Awaited<ReturnType<typeof createHarness>>): Promise<void> {
  harness.setAcquire({ ok: true, lease: LEASE });
  await harness.controller.requestEdit();
  expect(harness.controller.getState().mode).toBe('editing');
}

describe('editLeaseController: observation (S3 AC1)', () => {
  it('applies FREE/BUSY observations without granting input', async () => {
    const harness = await createHarness();
    harness.pushObserve({ ok: true, observation: BUSY_OTHER });

    await harness.controller.observe();

    expect(harness.calls.observe).toBe(1);
    let state = harness.controller.getState();
    expect(state.observation.state).toBe('busy');
    expect(state.mode).toBe('view');
    expect(describeEditSessionPresentation(state).action?.enabled).toBe(false);
    expect(describeEditSessionPresentation(state).busyText).toContain('u2');

    harness.pushObserve({ ok: true, observation: FREE });
    await harness.controller.observe();

    state = harness.controller.getState();
    expect(state.observation).toEqual({ state: 'free' });
    expect(describeEditSessionPresentation(state).action?.enabled).toBe(true);
    expect(describeEditSessionPresentation(state).busyText).toBeNull();
    expect(state.grant).toBeNull();
  });

  it('updates savedRevision from observation without changing the document model', async () => {
    const harness = await createHarness();
    harness.pushObserve({
      ok: true,
      observation: { ...FREE, savedRevision: 5 },
    });

    await harness.controller.observe();

    expect(harness.controller.getState().savedRevision).toBe(5);
  });

  it('ends editing when LEASE_STATE has no own grant or a foreign fence', async () => {
    const harness = await createHarness();
    await startEditing(harness);

    // Наш grant, но другой fence — stale fence.
    harness.controller.applyObservation({
      state: 'BUSY',
      lease: { ...LEASE, fence: LEASE.fence + 1 },
      savedRevision: 2,
      noteGeneration: 1,
    });

    let state = harness.controller.getState();
    expect(state.mode).toBe('view');
    expect(state.reason).toBe('LEASE_STALE_FENCE');
    expect(state.grant).toBeNull();
    expect(harness.manual.pending).toEqual([]);

    // Чужой держатель — busy; новый явный Edit снова возможен.
    const second = await createHarness();
    await startEditing(second);
    second.controller.applyObservation(BUSY_OTHER);

    state = second.controller.getState();
    expect(state.mode).toBe('view');
    expect(state.reason).toBe('LEASE_BUSY');
    expect(state.observation.state).toBe('busy');
  });

  it('keeps the edit when observation matches own grant and updates its expiry', async () => {
    const harness = await createHarness();
    await startEditing(harness);

    harness.controller.applyObservation({
      state: 'BUSY',
      lease: {
        ...LEASE,
        expiresAt: '2026-12-16T00:00:45.000Z',
      },
      savedRevision: 3,
      noteGeneration: 1,
    });

    const state = harness.controller.getState();
    expect(state.mode).toBe('editing');
    expect(state.grant?.expiresAt).toBe('2026-12-16T00:00:45.000Z');
    expect(state.savedRevision).toBe(3);
  });
});

describe('editLeaseController: acquire/race (S3 AC2)', () => {
  it('acquires once per explicit action and generates distinct editSessionId/requestId', async () => {
    const harness = await createHarness();
    harness.setAcquire({ ok: true, lease: LEASE });

    const pending = harness.controller.requestEdit();
    expect(harness.controller.getState().mode).toBe('requesting');
    await pending;

    expect(harness.calls.acquire).toHaveLength(1);
    expect(harness.calls.acquire[0]?.editSessionId).not.toBe(
      harness.calls.acquire[0]?.requestId,
    );
    expect(harness.controller.getState().mode).toBe('editing');
    expect(harness.manual.pending.map((timer) => timer.ms)).toEqual([
      EDIT_LEASE_HEARTBEAT_INTERVAL_MS,
    ]);
  });

  it('LEASE_BUSY is a race-lost view with the server holder and no retry', async () => {
    const harness = await createHarness();
    harness.setAcquire({
      ok: false,
      code: 'LEASE_BUSY',
      holder: {
        holderUserId: 'u2',
        editSessionId: 'session-other',
        expiresAt: '2026-12-16T00:00:30.000Z',
      },
    });

    await harness.controller.requestEdit();
    await flush();

    const state = harness.controller.getState();
    expect(state.mode).toBe('view');
    expect(state.reason).toBe('LEASE_BUSY');
    expect(state.raceLost).toBe(true);
    expect(state.observation.state).toBe('busy');
    expect(harness.calls.acquire).toHaveLength(1);
    expect(harness.manual.pending).toEqual([]);
  });
});

describe('editLeaseController: heartbeat (S3 AC3)', () => {
  it('renews at the contract interval with the same session/fence and a new requestId', async () => {
    const harness = await createHarness();
    await startEditing(harness);

    const acquireRequestId = harness.calls.acquire[0]?.requestId;
    harness.pushRenew({
      ok: true,
      lease: { ...LEASE, expiresAt: '2026-12-16T00:00:40.000Z' },
    });

    const delay = harness.manual.runNext();
    await flush();

    expect(delay).toBe(EDIT_LEASE_HEARTBEAT_INTERVAL_MS);
    expect(harness.calls.renew).toHaveLength(1);
    expect(harness.calls.renew[0]).toMatchObject({
      editSessionId: LEASE.editSessionId,
      fence: LEASE.fence,
    });
    expect(harness.calls.renew[0]?.requestId).not.toBe(acquireRequestId);
    expect(harness.controller.getState().grant?.expiresAt).toBe('2026-12-16T00:00:40.000Z');
    // Следующий heartbeat запланирован.
    expect(harness.manual.pending).toHaveLength(1);
  });

  it('retries a retryable renew failure with the same requestId and bounded backoff', async () => {
    const harness = await createHarness();
    await startEditing(harness);

    for (let index = 0; index < HTTP_MAX_ATTEMPTS; index += 1) {
      harness.pushRenew({ ok: false, code: 'SERVICE_UNAVAILABLE', retryable: true });
    }

    harness.manual.runNext();
    await flush();

    const firstRequestId = harness.calls.renew[0]?.requestId;
    expect(harness.manual.pending[0]?.ms).toBe(HTTP_BASE_DELAY_MS * 0.5);

    harness.manual.runNext();
    await flush();
    expect(harness.calls.renew[1]?.requestId).toBe(firstRequestId);
    expect(harness.manual.pending[0]?.ms).toBe(HTTP_BASE_DELAY_MS * 2 * 0.5);

    harness.manual.runNext();
    await flush();
    expect(harness.calls.renew[2]?.requestId).toBe(firstRequestId);

    // Исчерпали лимит: ввод прекращён, повторов и таймеров больше нет.
    const state = harness.controller.getState();
    expect(state.mode).toBe('view');
    expect(state.reason).toBe('SERVICE_UNAVAILABLE');
    expect(harness.calls.renew).toHaveLength(HTTP_MAX_ATTEMPTS);
    expect(harness.manual.pending).toEqual([]);
  });

  it('a typed LEASE_EXPIRED on renew stops immediately without retry', async () => {
    const harness = await createHarness();
    await startEditing(harness);
    harness.pushRenew({ ok: false, code: 'LEASE_EXPIRED', retryable: false });

    harness.manual.runNext();
    await flush();

    const state = harness.controller.getState();
    expect(state.mode).toBe('view');
    expect(state.reason).toBe('LEASE_EXPIRED');
    expect(state.grant).toBeNull();
    expect(harness.calls.renew).toHaveLength(1);
    expect(harness.manual.pending).toEqual([]);
  });
});

describe('editLeaseController: release and loss (S3 AC4–AC5)', () => {
  it('Finish releases the current session/fence, stops heartbeat and is idempotent', async () => {
    const harness = await createHarness();
    await startEditing(harness);

    await harness.controller.finishEdit();
    await harness.controller.finishEdit();

    expect(harness.calls.release).toEqual([
      { editSessionId: LEASE.editSessionId, fence: LEASE.fence },
    ]);
    expect(harness.controller.getState().mode).toBe('view');
    expect(harness.manual.pending).toEqual([]);
  });

  it('dispose releases when allowed and never renews afterwards', async () => {
    const harness = await createHarness();
    await startEditing(harness);

    harness.controller.dispose(true);
    await flush();

    expect(harness.calls.release).toEqual([
      { editSessionId: LEASE.editSessionId, fence: LEASE.fence },
    ]);
    expect(harness.manual.pending).toEqual([]);
    expect(harness.calls.renew).toEqual([]);
  });

  it('network loss during editing ends the session and cancels heartbeat', async () => {
    const harness = await createHarness();
    await startEditing(harness);

    harness.controller.handleNetworkLoss();

    const state = harness.controller.getState();
    expect(state.mode).toBe('view');
    expect(state.reason).toBe('SERVICE_UNAVAILABLE');
    expect(state.grant).toBeNull();
    expect(harness.manual.pending).toEqual([]);
  });

  it('late acquire after network loss does not enter editing and releases the grant', async () => {
    let resolveAcquire: ((outcome: EditLeaseGrantOutcome) => void) | undefined;
    const harness = await createHarness({
      acquire: () =>
        new Promise<EditLeaseGrantOutcome>((resolve) => {
          resolveAcquire = resolve;
        }),
    });

    const pending = harness.controller.requestEdit();
    harness.controller.handleNetworkLoss();
    resolveAcquire?.({ ok: true, lease: LEASE });
    await pending;
    await flush();

    expect(harness.controller.getState().mode).toBe('view');
    expect(harness.calls.release).toEqual([
      { editSessionId: LEASE.editSessionId, fence: LEASE.fence },
    ]);
    expect(harness.manual.pending).toEqual([]);
  });

  it('authorization revoke and technical read-only stop input and heartbeat', async () => {
    const revoked = await createHarness();
    await startEditing(revoked);
    revoked.controller.markAuthorizationRevoked();

    const revokedState = revoked.controller.getState();
    expect(revokedState.technicalReadOnly).toBe(true);
    expect(revokedState.mode).toBe('view');
    expect(describeEditSessionPresentation(revokedState).action).toBeNull();
    expect(revoked.manual.pending).toEqual([]);

    const schema = await createHarness();
    await startEditing(schema);
    schema.controller.setTechnicalReadOnly(true);

    expect(schema.controller.getState().mode).toBe('view');
    expect(schema.controller.getState().technicalReadOnly).toBe(true);
    expect(schema.manual.pending).toEqual([]);
    await flush();
    expect(schema.calls.release).toHaveLength(1);
  });

  it('does not renew after finish and leaves no scheduled heartbeat', async () => {
    const harness = await createHarness();
    await startEditing(harness);

    await harness.controller.finishEdit();

    expect(harness.manual.pending).toEqual([]);
    expect(harness.calls.renew).toEqual([]);
    expect(harness.calls.acquire).toHaveLength(1);
  });
});

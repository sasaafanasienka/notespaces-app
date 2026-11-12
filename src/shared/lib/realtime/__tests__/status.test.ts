import { describe, expect, it } from 'vitest';

import {
  INITIAL_REALTIME_STATUS,
  createStatusStore,
  sameLastError,
  sameStatus,
  toDiagnosticCode,
  type RealtimeLastError,
  type RealtimeStatus,
} from '../status';

/**
 * Модель статуса AC10 и подписка AC9.
 *
 * Проверяются три вещи: снимок по умолчанию (`offline`), уведомления только при
 * реальном изменении (иначе индикатор перерисовывался бы на каждый `PONG`) и
 * идемпотентная отписка без утечки слушателей.
 */

function lastError(overrides: Partial<RealtimeLastError> = {}): RealtimeLastError {
  return {
    code: 'BAD_FRAME',
    message: 'malformed frame',
    fatal: false,
    defect: null,
    atMs: 1,
    ...overrides,
  };
}

describe('realtime status store (AC10)', () => {
  it('starts offline with no error and no attempt', () => {
    expect(INITIAL_REALTIME_STATUS).toEqual({
      status: 'offline',
      lastError: null,
      attempt: 0,
      nextDelayMs: null,
    });

    const store = createStatusStore();
    expect(store.get()).toEqual(INITIAL_REALTIME_STATUS);
    expect(store.listenerCount).toBe(0);
  });

  it('notifies subscribers about a real change', () => {
    const store = createStatusStore();
    const seen: RealtimeStatus[] = [];
    store.subscribe((status) => seen.push(status));

    store.update({ status: 'connected' });
    store.update({ attempt: 1, nextDelayMs: 250 });
    store.update({ status: 'reconnecting', attempt: 1, nextDelayMs: 250 });

    expect(seen.map((status) => `${status.status}:${status.attempt}`)).toEqual([
      'connected:0',
      'connected:1',
      'reconnecting:1',
    ]);
  });

  it('does not notify when nothing actually changed', () => {
    const store = createStatusStore();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });

    store.update({ status: 'connected' });
    store.update({ status: 'connected' });
    store.update({});
    expect(calls).toBe(1);
  });

  it('compares lastError including its timestamp', () => {
    const store = createStatusStore();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });

    store.update({ lastError: lastError() });
    store.update({ lastError: lastError() });
    expect(calls).toBe(1);

    // Тот же код, но другое время — это новое событие (диагностика «когда»).
    store.update({ lastError: lastError({ atMs: 2 }) });
    expect(calls).toBe(2);

    expect(sameLastError(null, null)).toBe(true);
    expect(sameLastError(lastError(), null)).toBe(false);
  });

  it('unsubscribes idempotently and never removes a foreign listener', () => {
    const store = createStatusStore();
    let first = 0;
    let second = 0;

    const unsubscribeFirst = store.subscribe(() => {
      first += 1;
    });
    store.subscribe(() => {
      second += 1;
    });
    expect(store.listenerCount).toBe(2);

    unsubscribeFirst();
    unsubscribeFirst();
    expect(store.listenerCount).toBe(1);

    store.update({ status: 'connected' });
    expect(first).toBe(0);
    expect(second).toBe(1);
  });

  it('clears every listener without breaking the store', () => {
    const store = createStatusStore();
    store.subscribe(() => undefined);
    store.subscribe(() => undefined);

    store.clear();
    expect(store.listenerCount).toBe(0);

    store.update({ status: 'read-only' });
    expect(store.get().status).toBe('read-only');
  });

  it('keeps an unknown protocol error unprefixed as UNSUPPORTED', () => {
    expect(toDiagnosticCode('ACCESS_REVOKED')).toBe('ACCESS_REVOKED');
    expect(toDiagnosticCode('UNSUPPORTED')).toBe('UNSUPPORTED');
    expect(toDiagnosticCode('SOMETHING_FROM_2031')).toBe('UNSUPPORTED');
  });

  it('detects status equality field by field', () => {
    const base: RealtimeStatus = {
      status: 'reconnecting',
      lastError: null,
      attempt: 2,
      nextDelayMs: 500,
    };

    expect(sameStatus(base, { ...base })).toBe(true);
    expect(sameStatus(base, { ...base, attempt: 3 })).toBe(false);
    expect(sameStatus(base, { ...base, nextDelayMs: 250 })).toBe(false);
    expect(sameStatus(base, { ...base, status: 'offline' })).toBe(false);
    expect(sameStatus(base, { ...base, lastError: lastError() })).toBe(false);
  });
});

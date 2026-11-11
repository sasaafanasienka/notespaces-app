import { describe, expect, it } from 'vitest';

import {
  INITIAL_SESSION_SNAPSHOT,
  SESSION_STATES,
  isSessionLocked,
  isSessionUsable,
  reduceSession,
  transition,
  type SessionEvent,
  type SessionState,
} from '../machine';

/**
 * Таблица переходов сессии (AC1).
 *
 * Тест перебирает все пары «состояние × событие», а не только счастливый путь:
 * именно комбинации определяют, что приложение не выйдет из `DEGRADED` в
 * `LOGGED_OUT` само и не «оживёт» из `REJECTED` по сетевой ошибке.
 */

const EVENTS: readonly SessionEvent[] = [
  { type: 'signed-in', userId: 'user-1', email: 'user@example.com' },
  { type: 'refreshed', userId: 'user-1', email: 'user@example.com' },
  { type: 'refresh-network-failed' },
  { type: 'refresh-rejected' },
  { type: 'signed-out' },
  { type: 'no-session' },
];

describe('session machine: transitions', () => {
  it('declares exactly four states', () => {
    expect([...SESSION_STATES].sort()).toEqual([
      'AUTHENTICATED',
      'DEGRADED',
      'LOGGED_OUT',
      'REJECTED',
    ]);
  });

  it.each([
    ['AUTHENTICATED', 'refresh-network-failed', 'DEGRADED'],
    ['DEGRADED', 'refresh-network-failed', 'DEGRADED'],
    ['REJECTED', 'refresh-network-failed', 'REJECTED'],
    ['LOGGED_OUT', 'refresh-network-failed', 'DEGRADED'],
    ['AUTHENTICATED', 'refresh-rejected', 'REJECTED'],
    ['DEGRADED', 'refresh-rejected', 'REJECTED'],
    ['REJECTED', 'refresh-rejected', 'REJECTED'],
    ['LOGGED_OUT', 'refresh-rejected', 'REJECTED'],
    ['AUTHENTICATED', 'signed-out', 'LOGGED_OUT'],
    ['DEGRADED', 'signed-out', 'LOGGED_OUT'],
    ['REJECTED', 'signed-out', 'LOGGED_OUT'],
    ['LOGGED_OUT', 'signed-out', 'LOGGED_OUT'],
    ['DEGRADED', 'refreshed', 'AUTHENTICATED'],
    ['LOGGED_OUT', 'signed-in', 'AUTHENTICATED'],
    ['REJECTED', 'signed-in', 'AUTHENTICATED'],
    ['LOGGED_OUT', 'no-session', 'LOGGED_OUT'],
  ] as const)('%s + %s -> %s', (current, eventType, expected) => {
    const event = EVENTS.find((candidate) => candidate.type === eventType);
    expect(event).toBeDefined();
    expect(transition(current, event as SessionEvent)).toBe(expected);
  });

  it('covers every state and event pair without throwing', () => {
    for (const state of SESSION_STATES) {
      for (const event of EVENTS) {
        expect(SESSION_STATES).toContain(transition(state, event));
      }
    }
  });

  it('never treats a network failure or rejection as logout (AD-37)', () => {
    for (const state of SESSION_STATES) {
      expect(transition(state, { type: 'refresh-network-failed' })).not.toBe('LOGGED_OUT');
      expect(transition(state, { type: 'refresh-rejected' })).not.toBe('LOGGED_OUT');
    }
  });
});

describe('session machine: snapshot', () => {
  it('starts in the restoring phase before any decision', () => {
    expect(INITIAL_SESSION_SNAPSHOT.restoring).toBe(true);
    expect(INITIAL_SESSION_SNAPSHOT.state).toBe('LOGGED_OUT');
    expect(INITIAL_SESSION_SNAPSHOT.epoch).toBe(0);
  });

  it('ends the restoring phase on every event', () => {
    for (const event of EVENTS) {
      expect(reduceSession({ ...INITIAL_SESSION_SNAPSHOT, restoring: true }, event).restoring).toBe(
        false,
      );
    }
  });

  it('keeps epoch untouched: only the controller increments it once (AC5)', () => {
    let snapshot = { ...INITIAL_SESSION_SNAPSHOT, epoch: 7, restoring: false };

    for (const event of EVENTS) {
      snapshot = reduceSession(snapshot, event);
      expect(snapshot.epoch).toBe(7);
    }
  });

  it('fills the principal on sign-in and clears it on logout', () => {
    const signedIn = reduceSession(INITIAL_SESSION_SNAPSHOT, {
      type: 'signed-in',
      userId: 'user-1',
      email: 'user@example.com',
    });

    expect(signedIn.state).toBe('AUTHENTICATED');
    expect(signedIn.userId).toBe('user-1');
    expect(signedIn.email).toBe('user@example.com');

    const signedOut = reduceSession(signedIn, { type: 'signed-out' });
    expect(signedOut.state).toBe('LOGGED_OUT');
    expect(signedOut.userId).toBeNull();
    expect(signedOut.email).toBeNull();
  });

  it('confirms the session on refresh even before the principal is known', () => {
    const degraded = reduceSession(INITIAL_SESSION_SNAPSHOT, {
      type: 'refresh-network-failed',
    });
    expect(degraded.state).toBe('DEGRADED');

    const refreshed = reduceSession(degraded, {
      type: 'refreshed',
      userId: null,
      email: null,
    });

    expect(refreshed.state).toBe('AUTHENTICATED');
    expect(refreshed.userId).toBeNull();
  });

  it('keeps the known principal on a rejected session (data stays, AD-37)', () => {
    const signedIn = reduceSession(INITIAL_SESSION_SNAPSHOT, {
      type: 'signed-in',
      userId: 'user-1',
      email: 'user@example.com',
    });
    const rejected = reduceSession(signedIn, { type: 'refresh-rejected' });

    expect(rejected.state).toBe('REJECTED');
    expect(rejected.userId).toBe('user-1');
  });
});

describe('session machine: gates', () => {
  it('lets the app render for AUTHENTICATED and DEGRADED only', () => {
    const usable = SESSION_STATES.filter((state: SessionState) => isSessionUsable(state));
    expect(usable).toEqual(['AUTHENTICATED', 'DEGRADED']);
  });

  it('sends LOGGED_OUT and REJECTED to sign-in only', () => {
    const locked = SESSION_STATES.filter((state: SessionState) => isSessionLocked(state));
    expect(locked).toEqual(['REJECTED', 'LOGGED_OUT']);
  });
});

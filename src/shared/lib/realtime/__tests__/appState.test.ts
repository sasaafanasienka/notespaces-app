import { describe, expect, it } from 'vitest';

import { isAppStateActive, isAppStateSuspended } from '../appState';
import { FakeAppState } from './harness';

/**
 * AppState-адаптер AC8.
 *
 * Правило ровно одно и проверяется таблично: `background`/`inactive` — пауза,
 * `active` — единственный сигнал «можно снова», неизвестное/`null` — не пауза
 * (иначе сокет не открылся бы на старте, пока платформа не прислала состояние).
 */

describe('realtime app state adapter (AC8)', () => {
  it('suspends on background and inactive only', () => {
    expect(isAppStateSuspended('background')).toBe(true);
    expect(isAppStateSuspended('inactive')).toBe(true);
    expect(isAppStateSuspended('active')).toBe(false);
    expect(isAppStateSuspended(null)).toBe(false);
    expect(isAppStateSuspended('unknown')).toBe(false);
    expect(isAppStateSuspended('')).toBe(false);
  });

  it('resumes on active only', () => {
    expect(isAppStateActive('active')).toBe(true);
    expect(isAppStateActive('background')).toBe(false);
    expect(isAppStateActive('inactive')).toBe(false);
    expect(isAppStateActive(null)).toBe(false);
    expect(isAppStateActive('extension')).toBe(false);
  });

  it('delivers change events to subscribers and supports removal', () => {
    const appState = new FakeAppState();
    const seen: string[] = [];

    const subscription = appState.addEventListener('change', (state) => seen.push(state));
    appState.emit('background');
    appState.emit('active');
    expect(seen).toEqual(['background', 'active']);
    expect(appState.currentState).toBe('active');

    subscription?.remove?.();
    appState.emit('inactive');
    expect(seen).toEqual(['background', 'active']);
    expect(appState.listenerCount).toBe(0);
  });
});

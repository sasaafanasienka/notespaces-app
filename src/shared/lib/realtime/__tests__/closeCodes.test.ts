import { describe, expect, it } from 'vitest';

import { parseCloseReason, routeClose, type RealtimeCloseContext } from '../closeCodes';

/**
 * Таблица кодов закрытия AC6, строка за строкой.
 *
 * Каждый случай проверяет четыре вещи: действие (`reconnect-*`/`stop`), статус,
 * типизированный код и — там, где он есть, — дефект или уведомление порта.
 * Именно таблица (а не отдельные ветки) не даёт «на всякий случай
 * переподключиться» на `1002` и «не переподключиться» на `1011`.
 */

function context(overrides: Partial<RealtimeCloseContext> = {}): RealtimeCloseContext {
  return {
    code: 1000,
    reason: '',
    lastErrorCode: null,
    ticketRetryUsed: false,
    ...overrides,
  };
}

describe('close code routing (AC6)', () => {
  it('reconnects with backoff on 1000', () => {
    const routing = routeClose(context({ code: 1000 }));
    expect(routing.action).toBe('reconnect-backoff');
    expect(routing.status).toBe('reconnecting');
  });

  it('stops on 1002 and reports the malformed-frame defect', () => {
    const routing = routeClose(context({ code: 1002 }));
    expect(routing.action).toBe('stop');
    expect(routing.status).toBe('offline');
    expect(routing.code).toBe('BAD_FRAME');
    expect(routing.defect).toBe('malformed-frame');
    expect(routing.recordError).toBe(true);
    expect(routing.fatal).toBe(true);
  });

  it('stops on 1009 and reports the frame-too-large defect', () => {
    const routing = routeClose(context({ code: 1009 }));
    expect(routing.action).toBe('stop');
    expect(routing.status).toBe('offline');
    expect(routing.code).toBe('MESSAGE_TOO_LARGE');
    expect(routing.defect).toBe('frame-too-large');
    expect(routing.fatal).toBe(true);
  });

  it('reconnects with backoff on 1011 and 1013', () => {
    for (const code of [1011, 1013]) {
      const routing = routeClose(context({ code }));
      expect(routing.action).toBe('reconnect-backoff');
      expect(routing.status).toBe('reconnecting');
      expect(routing.defect).toBeNull();
    }
  });

  it('routes 1008 + ACCESS_REVOKED to the AD-32 barrier', () => {
    for (const lastErrorCode of ['ACCESS_REVOKED', null] as const) {
      const routing = routeClose(
        context({
          code: 1008,
          reason: lastErrorCode === null ? 'ACCESS_REVOKED' : '',
          lastErrorCode,
        }),
      );
      expect(routing.action).toBe('stop');
      expect(routing.status).toBe('read-only');
      expect(routing.code).toBe('ACCESS_REVOKED');
      expect(routing.notify).toBe('access-revoked');
    }
  });

  it('routes 1008 + NOTE_DELETED to a stop with the deletion notice', () => {
    const routing = routeClose(
      context({ code: 1008, lastErrorCode: 'NOTE_DELETED', reason: '' }),
    );
    expect(routing.action).toBe('stop');
    expect(routing.status).toBe('offline');
    expect(routing.code).toBe('NOTE_DELETED');
    expect(routing.notify).toBe('note-deleted');
  });

  it('routes 1008 + NOTE_GENERATION_STALE to read-only', () => {
    const routing = routeClose(context({ code: 1008, reason: 'NOTE_GENERATION_STALE' }));
    expect(routing.action).toBe('stop');
    expect(routing.status).toBe('read-only');
    expect(routing.code).toBe('NOTE_GENERATION_STALE');
  });

  it('retries exactly once for an expired/invalid ticket behind 1008', () => {
    for (const reason of ['UNAUTHORIZED', 'ticket-expired']) {
      const first = routeClose(context({ code: 1008, reason }));
      expect(first.action).toBe('reconnect-once');
      expect(first.status).toBe('reconnecting');
      expect(first.code).toBe('UNAUTHORIZED');

      const second = routeClose(context({ code: 1008, reason, ticketRetryUsed: true }));
      expect(second.action).toBe('stop');
      expect(second.status).toBe('offline');
      expect(second.code).toBe('UNAUTHORIZED');
    }
  });

  it('treats UNAUTHORIZED from the last ERROR frame as an expired ticket', () => {
    const routing = routeClose(
      context({ code: 1008, reason: '', lastErrorCode: 'UNAUTHORIZED' }),
    );
    expect(routing.action).toBe('reconnect-once');
  });

  it('prefers the typed ERROR code over a contradicting close reason', () => {
    const routing = routeClose(
      context({ code: 1008, reason: 'UNAUTHORIZED', lastErrorCode: 'ACCESS_REVOKED' }),
    );
    expect(routing.action).toBe('stop');
    expect(routing.code).toBe('ACCESS_REVOKED');
  });

  it('stops with UNKNOWN_CLOSE_CODE for 1008 without a confirming reason', () => {
    for (const reason of ['', '   ', 'server said no', 'mystery']) {
      const routing = routeClose(context({ code: 1008, reason }));
      expect(routing.action).toBe('stop');
      expect(routing.status).toBe('offline');
      expect(routing.code).toBe('UNKNOWN_CLOSE_CODE');
      expect(routing.recordError).toBe(true);
    }
  });

  it('retries a consumed ticket exactly once on 4001', () => {
    const first = routeClose(context({ code: 4001 }));
    expect(first.action).toBe('reconnect-once');
    expect(first.status).toBe('reconnecting');
    expect(first.code).toBe('TICKET_ALREADY_CONSUMED');

    const second = routeClose(context({ code: 4001, ticketRetryUsed: true }));
    expect(second.action).toBe('stop');
    expect(second.status).toBe('offline');
    expect(second.code).toBe('TICKET_ALREADY_CONSUMED');
  });

  it('stops terminally on 4003 (retired/unsupported protocol)', () => {
    const routing = routeClose(context({ code: 4003 }));

    expect(routing.action).toBe('stop');
    expect(routing.status).toBe('offline');
    expect(routing.code).toBe('UPGRADE_REQUIRED');
    expect(routing.fatal).toBe(true);
    expect(routing.notify).toBeNull();
  });

  it('goes read-only on 4002 without reconnecting', () => {
    const routing = routeClose(context({ code: 4002 }));
    expect(routing.action).toBe('stop');
    expect(routing.status).toBe('read-only');
    expect(routing.code).toBe('SCHEMA_VERSION_UNSUPPORTED');
  });

  it('reconnects with backoff on local transport closures 1001/1005/1006/1015', () => {
    for (const code of [1001, 1005, 1006, 1015]) {
      const routing = routeClose(context({ code }));
      expect(routing.action).toBe('reconnect-backoff');
      expect(routing.status).toBe('reconnecting');
      expect(routing.code).toBe('NETWORK_CLOSED');
      expect(routing.defect).toBeNull();
      expect(routing.recordError).toBe(false);
    }
  });

  it('stops with UNKNOWN_CLOSE_CODE for an unknown code instead of reconnecting', () => {
    for (const code of [4000, 4999, 1003]) {
      const routing = routeClose(context({ code }));
      expect(routing.action).toBe('stop');
      expect(routing.status).toBe('offline');
      expect(routing.code).toBe('UNKNOWN_CLOSE_CODE');
    }
  });

  it('parses close reasons tolerantly but never guesses', () => {
    expect(parseCloseReason('ACCESS_REVOKED')).toBe('ACCESS_REVOKED');
    expect(parseCloseReason('access_revoked: by admin')).toBe('ACCESS_REVOKED');
    expect(parseCloseReason('NOTE_DELETED')).toBe('NOTE_DELETED');
    expect(parseCloseReason('NOTE_GENERATION_STALE')).toBe('NOTE_GENERATION_STALE');
    expect(parseCloseReason('UNAUTHORIZED')).toBe('UNAUTHORIZED');
    expect(parseCloseReason('ticket-expired')).toBe('ticket-expired');
    expect(parseCloseReason('')).toBeNull();
    expect(parseCloseReason('normal closure')).toBeNull();
  });
});

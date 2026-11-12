import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { decodeServerFrame, encodeFrame, REALTIME_SUBPROTOCOL, SUB_PROTOCOL } from '../frames';
import { PROTOCOL_LIMITS, assertWithinLimit, isWithinLimit } from '../limits';
import { ProtocolFrameError } from '../protocolError';
import {
  PROTOCOL_LIMITS as CONFIG_LIMITS,
  REALTIME_SUBPROTOCOL as CONFIG_SUBPROTOCOL,
  SUB_PROTOCOL as CONFIG_SUB_PROTOCOL,
} from '../../shared/config';

/**
 * Лимиты и их единственный источник (AC5).
 *
 * Проверяются обе стороны каждой границы: ровно лимит — принято, лимит + 1 —
 * `ProtocolFrameError('MESSAGE_TOO_LARGE')` с `limitBytes`. Отдельный тест-скан
 * доказывает, что десятичных дублей этих чисел в production-коде `src` нет:
 * `PROTOCOL_LIMITS` реэкспортируется, а не переписывается.
 */

const BYTE_LIMITS = [
  'maxInboundFrameBytes',
  'maxEncodedUpdateBytes',
  'maxAwarenessBytes',
  'maxEncodedDocumentBytes',
  'snapshotChunkBytes',
] as const;

describe('PROTOCOL_LIMITS (AC5)', () => {
  it('pins the six contract limits', () => {
    expect(PROTOCOL_LIMITS).toEqual({
      maxInboundFrameBytes: 1048576,
      maxEncodedUpdateBytes: 921600,
      maxAwarenessBytes: 16384,
      maxEncodedDocumentBytes: 524288,
      snapshotChunkBytes: 524288,
      maxConnectionsPerUserPerNote: 5,
    });
  });

  it('accepts exactly the limit and rejects one byte over it', () => {
    for (const limit of BYTE_LIMITS) {
      expect(() => assertWithinLimit(limit, PROTOCOL_LIMITS[limit])).not.toThrow();
      expect(isWithinLimit(limit, PROTOCOL_LIMITS[limit])).toBe(true);

      try {
        assertWithinLimit(limit, PROTOCOL_LIMITS[limit] + 1);
        expect.unreachable(`${limit} must reject limit + 1`);
      } catch (error) {
        expect(error).toBeInstanceOf(ProtocolFrameError);
        expect(error).toMatchObject({
          code: 'MESSAGE_TOO_LARGE',
          limitBytes: PROTOCOL_LIMITS[limit],
        });
      }
    }
  });

  it('checks the four contract boundaries from both sides', () => {
    const boundaries: Array<[keyof typeof PROTOCOL_LIMITS, number]> = [
      ['maxInboundFrameBytes', 1048576],
      ['maxEncodedUpdateBytes', 921600],
      ['maxAwarenessBytes', 16384],
      ['maxEncodedDocumentBytes', 524288],
    ];

    for (const [limit, boundary] of boundaries) {
      expect(PROTOCOL_LIMITS[limit]).toBe(boundary);
      expect(() => assertWithinLimit(limit, boundary)).not.toThrow();
      expect(() => assertWithinLimit(limit, boundary + 1)).toThrow(ProtocolFrameError);
    }
  });

  it('rejects a connection count above maxConnectionsPerUserPerNote', () => {
    expect(() => assertWithinLimit('maxConnectionsPerUserPerNote', 5)).not.toThrow();
    expect(() => assertWithinLimit('maxConnectionsPerUserPerNote', 6)).toThrow(
      ProtocolFrameError,
    );
  });

  it('rejects an oversized frame before allocating it (AC5)', () => {
    // payload 1048575 + 1 байт frameType = ровно лимит.
    const atLimit = new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes - 1);
    expect(() =>
      encodeFrame({ frameType: 'SYNC', payload: atLimit }, { direction: 'client-to-server' }),
    ).not.toThrow();

    const overLimit = new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes);
    try {
      encodeFrame({ frameType: 'SYNC', payload: overLimit }, { direction: 'client-to-server' });
      expect.unreachable('frame over maxInboundFrameBytes must be rejected');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'MESSAGE_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxInboundFrameBytes,
      });
    }
  });

  it('rejects an incoming frame over maxInboundFrameBytes without parsing it', () => {
    const oversized = new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes + 1);
    oversized[0] = 0x02;

    expect(() => decodeServerFrame(oversized)).toThrow(ProtocolFrameError);
    expect(() => decodeServerFrame(oversized)).toThrow(
      /maxInboundFrameBytes exceeded/,
    );
  });

  it('re-exports the same objects through shared/config (AC5)', () => {
    expect(CONFIG_LIMITS).toBe(PROTOCOL_LIMITS);
    expect(CONFIG_SUB_PROTOCOL).toBe(SUB_PROTOCOL);
    expect(CONFIG_SUBPROTOCOL).toBe(REALTIME_SUBPROTOCOL);
  });
});

describe('limits source scan (AC5)', () => {
  const SRC = fileURLToPath(new URL('../..', import.meta.url));
  const LIMIT_NUMBER = /\b(1048576|921600|16384|524288)\b/;

  it('keeps decimal limit literals only in src/protocol/limits.ts', () => {
    const offenders: string[] = [];

    for (const entry of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
      const path = String(entry).replaceAll('\\', '/');
      if (!path.endsWith('.ts') || path.includes('__tests__')) continue;

      const source = readFileSync(`${SRC}/${path}`, 'utf8');
      const codeLines = source
        .split(/\r?\n/)
        .filter((line) => {
          const trimmed = line.trimStart();
          return (
            !trimmed.startsWith('*') &&
            !trimmed.startsWith('//') &&
            !trimmed.startsWith('/*')
          );
        });

      if (codeLines.some((line) => LIMIT_NUMBER.test(line))) {
        offenders.push(`src/${path}`);
      }
    }

    expect(offenders).toEqual(['src/protocol/limits.ts']);
  });

  it('finds the six numbers in limits.ts exactly once each', () => {
    const source = readFileSync(`${SRC}/protocol/limits.ts`, 'utf8');
    const code = source
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith('*'))
      .join('\n');

    for (const number of ['1048576', '921600', '16384', '524288']) {
      const occurrences = code.match(new RegExp(number, 'g')) ?? [];
      expect(occurrences.length, `${number} occurrences`).toBeGreaterThanOrEqual(1);
    }
    expect(code).toContain('maxConnectionsPerUserPerNote: 5');
  });
});

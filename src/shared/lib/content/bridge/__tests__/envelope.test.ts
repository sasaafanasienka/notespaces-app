/**
 * Конверт моста (E4-S2, AC1, AC2; AD-27, AD-38, AD-39).
 *
 * Что доказывается: конверт ровно из трёх полей, base64 канонический, отказы
 * типизированы (чужой `v` и неизвестный `type` — `Unsupported`, битый base64 —
 * отдельный код), а разбор ничего не логирует и ничего не меняет — он не знает
 * ни `Y.Doc`, ни базы.
 */

import { describe, expect, it, vi } from 'vitest';

import { EDITOR_BRIDGE_CHUNK_BYTES, EDITOR_BRIDGE_VERSION } from '../../../../config/editor';
import {
  encodeBridgeEnvelope,
  parseBridgeMessage,
  type EditorBridgeParseResult,
} from '../envelope';

function bytes(length: number): Uint8Array {
  const result = new Uint8Array(length);

  for (let index = 0; index < length; index += 1) result[index] = (index * 31 + 7) % 256;

  return result;
}

function refusalOf(result: EditorBridgeParseResult): string {
  return result.ok ? 'ok' : result.code;
}

describe('конверт моста', () => {
  it('собирает ровно {v, type, b64} и разбирает обратно', () => {
    const payload = bytes(32);
    const raw = encodeBridgeEnvelope('document', payload);
    const decoded = JSON.parse(raw) as Record<string, unknown>;

    expect(Object.keys(decoded).sort()).toEqual(['b64', 'type', 'v']);
    expect(decoded.v).toBe(EDITOR_BRIDGE_VERSION);
    expect(decoded.type).toBe('document');

    const parsed = parseBridgeMessage(raw);

    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.envelope).toEqual({ v: 1, type: 'document', b64: decoded.b64 });
    expect(Array.from(parsed.bytes)).toEqual(Array.from(payload));
  });

  it('кодирует base64 канонически (RFC 4648 §4, с паддингом)', () => {
    for (const length of [0, 1, 2, 3, 4, 5]) {
      const raw = encodeBridgeEnvelope('update', bytes(length));
      const { b64 } = JSON.parse(raw) as { b64: string };

      expect(b64).toMatch(/^[A-Za-z0-9+/]*={0,2}$/);
      expect(b64.length % 4).toBe(0);
      expect(parseBridgeMessage(raw).ok).toBe(true);
    }
  });

  it('отвергает чужую версию конверта как Unsupported', () => {
    const raw = JSON.stringify({ v: 2, type: 'document', b64: '' });

    expect(refusalOf(parseBridgeMessage(raw))).toBe('UNSUPPORTED');
  });

  it('отвергает неизвестный type как Unsupported, а не маппит его', () => {
    const unknownType = JSON.stringify({ v: 1, type: 'checkpoint', b64: '' });
    const notString = JSON.stringify({ v: 1, type: 7, b64: '' });

    expect(refusalOf(parseBridgeMessage(unknownType))).toBe('UNSUPPORTED');
    expect(refusalOf(parseBridgeMessage(notString))).toBe('UNSUPPORTED');
  });

  it('отвергает форму вне трёх полей как Malformed', () => {
    const cases = [
      JSON.stringify({ v: 1, type: 'update', b64: '', seq: 1 }),
      JSON.stringify({ v: 1, type: 'update' }),
      JSON.stringify({ v: 1, type: 'update', b64: 42 }),
      JSON.stringify(['v', 1]),
      'not json at all',
      '',
    ];

    for (const raw of cases) expect(refusalOf(parseBridgeMessage(raw))).toBe('MALFORMED');

    expect(refusalOf(parseBridgeMessage(undefined))).toBe('MALFORMED');
    expect(refusalOf(parseBridgeMessage({ v: 1 }))).toBe('MALFORMED');
  });

  it('отвергает неканонический base64 отдельным кодом', () => {
    const nonCanonical = [
      'AB', // длина 4n+2 без паддинга
      'AB=', // неверное количество паддинга
      'AB==', // ненулевые хвостовые биты
      'A===', // паддинг сверх кванты
      '-_==', // base64url вместо RFC 4648 §4
      'AA=A', // паддинг в середине
    ];

    for (const b64 of nonCanonical) {
      const raw = JSON.stringify({ v: 1, type: 'update', b64 });

      expect(refusalOf(parseBridgeMessage(raw))).toBe('MALFORMED_BASE64');
    }
  });

  it('отвергает чанк больше 262 144 Б исходных байт', () => {
    const tooLarge = encodeBridgeEnvelope(
      'update',
      bytes(EDITOR_BRIDGE_CHUNK_BYTES + 1),
    );

    expect(refusalOf(parseBridgeMessage(tooLarge))).toBe('CHUNK_TOO_LARGE');

    const atLimit = encodeBridgeEnvelope('update', bytes(EDITOR_BRIDGE_CHUNK_BYTES));

    expect(parseBridgeMessage(atLimit).ok).toBe(true);
  });

  it('ничего не логирует: ни байтов, ни base64, ни текста ошибки', () => {
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'debug'),
    ];

    for (const raw of [
      JSON.stringify({ v: 9, type: 'document', b64: 'QUJD' }),
      JSON.stringify({ v: 1, type: 'nope', b64: 'QUJD' }),
      JSON.stringify({ v: 1, type: 'update', b64: 'AB' }),
      'x',
    ]) {
      parseBridgeMessage(raw);
    }

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});

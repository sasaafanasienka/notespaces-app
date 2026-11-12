import { describe, expect, it } from 'vitest';

import { decodeFrame } from '../frames';
import { ProtocolFrameError } from '../protocolError';

/**
 * Повреждённые байты (AC7).
 *
 * Каждый случай — фиксированные байты и одно утверждение: наружу выходит
 * `ProtocolFrameError` с кодом `BAD_FRAME`, а не `RangeError`/`TypeError` из
 * `lib0` или из типизированных массивов. Отдельные тесты проверяют, что разбор
 * не читает за границей представления: `Uint8Array` с `byteOffset > 0` и срез
 * без копии должны декодироваться так же, как самостоятельный буфер.
 */

function expectBadFrame(bytes: Uint8Array, direction: 'client-to-server' | 'server-to-client' = 'server-to-client'): void {
  let caught: unknown;

  try {
    decodeFrame(bytes, { direction });
  } catch (error) {
    caught = error;
  }

  expect(caught, 'decodeFrame must throw').toBeInstanceOf(ProtocolFrameError);
  expect((caught as ProtocolFrameError).code).toBe('BAD_FRAME');
  expect(caught).not.toBeInstanceOf(RangeError);
  expect(caught).not.toBeInstanceOf(TypeError);
}

describe('malformed frames (AC7)', () => {
  it('rejects an empty frame', () => {
    expectBadFrame(new Uint8Array());
  });

  it('rejects a truncated varUint', () => {
    expectBadFrame(new Uint8Array([0x80]));
    expectBadFrame(new Uint8Array([0xff, 0xff]));
  });

  it('rejects a varUint overflow above 2^32', () => {
    // Пятый байт 0x7f выводит значение за 2^32 − 1.
    expectBadFrame(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x7f]));
    // 0x80 в пятом байте — продолжение, которого не может быть.
    expectBadFrame(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x80, 0x00]));
  });

  it('rejects a declared length larger than the remaining bytes', () => {
    expectBadFrame(new Uint8Array([0x02, 0x05, 0x00]));
    expectBadFrame(new Uint8Array([0x03, 0x02, 0x61]));
  });

  it('rejects trailing bytes after the payload', () => {
    expectBadFrame(new Uint8Array([0x02, 0x01, 0x00, 0x00]));
    expectBadFrame(new Uint8Array([0x03, 0x01, 0x61, 0x62]));
  });

  it('rejects an unknown frameType', () => {
    expectBadFrame(new Uint8Array([0x05]));
    expectBadFrame(new Uint8Array([0x05, 0x01, 0x00]));
    expectBadFrame(new Uint8Array([0x80, 0x01]));
  });

  it('rejects a SYNC frame without a sync message', () => {
    expectBadFrame(new Uint8Array([0x00]), 'client-to-server');
  });

  it('rejects an AWARENESS frame without an update', () => {
    expectBadFrame(new Uint8Array([0x01]), 'client-to-server');
  });

  it('rejects an ERROR frame whose payload is not valid UTF-8 or JSON', () => {
    expectBadFrame(new Uint8Array([0x7f, 0x01, 0xff]));
    expectBadFrame(new Uint8Array([0x7f, 0x02, 0x7b, 0x7d]));
  });

  it('rejects a server-only frame decoded as a client frame', () => {
    let caught: unknown;
    try {
      decodeFrame(new Uint8Array([0x02, 0x01, 0x00]), { direction: 'client-to-server' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProtocolFrameError);
    expect((caught as ProtocolFrameError).code).toBe('UNSUPPORTED_PROTOCOL');
  });

  it('decodes a view whose byteOffset is greater than zero', () => {
    const backing = new Uint8Array(32);
    backing.set([0x03, 0x03, 0x61, 0x62, 0x63], 10);

    const view = backing.subarray(10, 15);
    expect(view.byteOffset).toBe(10);

    const frame = decodeFrame(view, { direction: 'client-to-server' });
    expect(frame.frameType).toBe('PING');
    expect(frame.frameType === 'PING' ? [...frame.payload] : []).toEqual([0x61, 0x62, 0x63]);

    const serverFrame = decodeFrame(view, { direction: 'server-to-client' });
    expect(serverFrame.frameType).toBe('PONG');
  });

  it('does not read past the end of a subarray that ends before its buffer', () => {
    // Валидный PING-кадр, за которым в backing-буфере лежит «мусор»: он не
    // является частью представления и не должен влиять на разбор.
    const backing = new Uint8Array([0x03, 0x03, 0x61, 0x62, 0x63, 0xff, 0xff, 0xff]);
    const view = backing.subarray(0, 5);

    const frame = decodeFrame(view, { direction: 'client-to-server' });
    expect(frame.frameType).toBe('PING');
    expect(frame.frameType === 'PING' ? [...frame.payload] : []).toEqual([0x61, 0x62, 0x63]);

    // А тот же буфер целиком — уже «лишние байты после payload».
    expectBadFrame(backing, 'client-to-server');
  });
});

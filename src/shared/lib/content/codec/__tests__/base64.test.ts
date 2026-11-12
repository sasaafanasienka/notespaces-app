/**
 * Каноничность кодека (AC1).
 *
 * Что доказывается:
 * - реализация — строгий RFC 4648 §4 (padded): на каждое правило отказа есть
 *   отдельный тест с ожидаемым кодом ошибки, а не «что-то упало»;
 * - `encode(decode(x)) === x` для всех фикстурных значений;
 * - на случайных байтах энкодер совпадает с `lib0/buffer.toBase64`. `lib0`
 *   0.2.120 здесь **оракул каноничности**, а не источник истины: контракт
 *   задаёт RFC 4648 §4, а `lib0` подтверждает, что наша каноническая форма —
 *   именно та, которую видят остальные участники обмена.
 *
 * Сеть в тесте не нужна и запрещена (`src/test/setup.ts`).
 */

import { fromBase64, toBase64 } from 'lib0/buffer';
import { describe, expect, it } from 'vitest';

import {
  Base64Error,
  decodeBase64,
  encodeBase64,
  type Base64ErrorCode,
} from '../base64';
import { EMPTY_DOCUMENTS, ETAG_VECTORS } from '../../../../api/__tests__/contractFixtures';

/** Детерминированный генератор: «случайные» байты воспроизводимы. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);

    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function randomBytes(length: number, random: () => number): Uint8Array {
  const bytes = new Uint8Array(length);

  for (let index = 0; index < length; index += 1) {
    bytes[index] = Math.floor(random() * 256);
  }

  return bytes;
}

/** hex-вектор фикстуры (`01 01 02`) в байты. */
function hexBytes(hex: string): Uint8Array {
  const digits = hex.replace(/\s+/g, '');
  const bytes = new Uint8Array(digits.length / 2);

  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(digits.slice(index * 2, index * 2 + 2), 16);
  }

  return bytes;
}

function expectBase64Error(action: () => unknown, code: Base64ErrorCode): void {
  let thrown: unknown;

  try {
    action();
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(Base64Error);
  expect((thrown as Base64Error).code).toBe(code);
}

describe('base64 codec: canonical round-trip (AC1)', () => {
  const fixtureValues = [
    ...EMPTY_DOCUMENTS.map((document) => document.updateBase64),
    ...EMPTY_DOCUMENTS.map((document) => document.stateVectorBase64),
    ...ETAG_VECTORS.map((vector) => encodeBase64(hexBytes(vector.stateVector))),
    'AAECAwQ=',
    'AQEC',
    '',
  ];

  it('re-encodes every fixture value to the very same string', () => {
    for (const value of fixtureValues) {
      expect(encodeBase64(decodeBase64(value))).toBe(value);
    }
  });

  it('decodes the documented vectors to the documented bytes', () => {
    expect(Array.from(decodeBase64('AQEC'))).toEqual([1, 1, 2]);
    expect(Array.from(decodeBase64('AAECAwQ='))).toEqual([0, 1, 2, 3, 4]);
  });

  it('round-trips the empty fixtures through the empty document state vector', () => {
    for (const document of EMPTY_DOCUMENTS) {
      const update = decodeBase64(document.updateBase64);
      const stateVector = decodeBase64(document.stateVectorBase64);

      expect(Array.from(stateVector)).toEqual([1, 1, 2]);
      expect(encodeBase64(fromBase64(document.updateBase64))).toBe(document.updateBase64);
      expect(update.length).toBeGreaterThan(0);
    }
  });

  it('encodes the empty input as the empty string and decodes it back', () => {
    expect(encodeBase64(new Uint8Array(0))).toBe('');
    expect(decodeBase64('').length).toBe(0);
  });
});

describe('base64 codec: lib0 is the canonicality oracle (AC1)', () => {
  it('matches lib0/buffer byte-for-byte on random data of every remainder', () => {
    const random = mulberry32(20_261_112);

    for (let length = 0; length <= 96; length += 1) {
      const bytes = randomBytes(length, random);
      const encoded = encodeBase64(bytes);

      expect(encoded).toBe(toBase64(bytes));
      expect(Array.from(decodeBase64(encoded))).toEqual(Array.from(bytes));
    }
  });

  it('rejects what lib0 would silently reshape (base64url alphabet)', () => {
    // lib0 принимает url-safe форму; канонический кодек — нет.
    expect(() => fromBase64('-_AA')).not.toThrow();
    expectBase64Error(() => decodeBase64('-_AA'), 'INVALID_ALPHABET');
  });
});

describe('base64 codec: one test per rejected rule (AC1)', () => {
  it('rejects a missing padding character', () => {
    expectBase64Error(() => decodeBase64('AQE'), 'MISSING_PADDING');
    expectBase64Error(() => decodeBase64('AQ'), 'MISSING_PADDING');
  });

  it('rejects spaces and line breaks inside the value', () => {
    expectBase64Error(() => decodeBase64('AQ EC'), 'INVALID_ALPHABET');
    expectBase64Error(() => decodeBase64('AQE\nC'), 'INVALID_ALPHABET');
    expectBase64Error(() => decodeBase64('AQEC\t'), 'INVALID_ALPHABET');
  });

  it('rejects base64url characters', () => {
    expectBase64Error(() => decodeBase64('AQ-C'), 'INVALID_ALPHABET');
    expectBase64Error(() => decodeBase64('AQ_C'), 'INVALID_ALPHABET');
  });

  it('rejects a 4n+1 body length', () => {
    expectBase64Error(() => decodeBase64('AQECA'), 'INVALID_LENGTH');
  });

  it('rejects non-zero trailing bits', () => {
    // `AB==` декодирует один байт 0x00, но второй секстет несёт биты 000001.
    expectBase64Error(() => decodeBase64('AB=='), 'TRAILING_BITS');
  });

  it('rejects padding in the middle of the value', () => {
    expectBase64Error(() => decodeBase64('AQ=C'), 'INVALID_PADDING');
  });

  it('rejects an impossible amount of padding', () => {
    expectBase64Error(() => decodeBase64('A==='), 'INVALID_PADDING');
    expectBase64Error(() => decodeBase64('===='), 'INVALID_PADDING');
    expectBase64Error(() => decodeBase64('AQE=='), 'INVALID_PADDING');
  });

  it('carries the failing position and never the bytes themselves', () => {
    try {
      decodeBase64('AQ EC');
      expect.unreachable('decodeBase64 must throw');
    } catch (error) {
      expect(error).toBeInstanceOf(Base64Error);
      expect((error as Base64Error).position).toBe(2);
      expect((error as Base64Error).message).not.toContain('AQ');
    }
  });
});


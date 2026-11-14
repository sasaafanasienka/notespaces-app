/**
 * Канонический JSON для `payload_json` (E6-S2, AC2; AD-29).
 *
 * Проверяется то, на чём держится идемпотентность: два объекта с одинаковым
 * содержимым и разным порядком вставки ключей дают **побайтово** ту же строку, а
 * значения, которых в схеме 1.1.0 нет (`undefined`, `NaN`, `Infinity`, `-0`,
 * дробные, байты, даты), отвергаются типизированно, а не превращаются в
 * `null`/`{}` молча.
 *
 * Тесты без сети: только чистая функция (NFR2).
 */

import { describe, expect, it } from 'vitest';

import { canonicalJson } from '../canonicalJson';
import { OUTBOX_ERROR_CODES, OutboxError } from '../types';

/** Удобный перехват типизированного отказа. */
function rejectionOf(run: () => unknown): OutboxError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(OutboxError);

    return error as OutboxError;
  }

  throw new Error('Expected canonicalJson to reject the value');
}

describe('канонический JSON: порядок ключей (AC2, RFC 8785 §3.2.3)', () => {
  it('sorts keys by UTF-16 code units regardless of insertion order', () => {
    const first = { workspaceId: '01JW', type: 'CREATE_NOTE', commandId: '01JC' };
    const second = { commandId: '01JC', workspaceId: '01JW', type: 'CREATE_NOTE' };

    expect(canonicalJson(first)).toBe('{"commandId":"01JC","type":"CREATE_NOTE","workspaceId":"01JW"}');
    expect(canonicalJson(second)).toBe(canonicalJson(first));
  });

  it('is byte-identical for nested objects and arrays built in another order', () => {
    const nested = {
      type: 'CREATE_NOTE',
      note: { contentSchemaVersion: 1, type: 'TEXT', id: '01JNOTE' },
      commandId: '01JC',
      workspaceId: '01JW',
    };
    const reordered = {
      workspaceId: '01JW',
      commandId: '01JC',
      note: { id: '01JNOTE', type: 'TEXT', contentSchemaVersion: 1 },
      type: 'CREATE_NOTE',
    };

    expect(canonicalJson(reordered)).toBe(canonicalJson(nested));
  });

  it('keeps array order — it is data, not a key set', () => {
    expect(canonicalJson({ list: ['b', 'a', 'c'] })).toBe('{"list":["b","a","c"]}');
  });

  it('orders non-ASCII keys by code units, not by locale', () => {
    // 'z' = 0x7A, 'ä' = 0xE4: локаль поставила бы 'ä' рядом с 'a'.
    expect(canonicalJson({ ä: 1, z: 2 })).toBe('{"z":2,"ä":1}');
  });

  it('escapes control characters and quotes like JSON', () => {
    expect(canonicalJson({ s: 'a"b\nc\\d' })).toBe('{"s":"a\\"b\\nc\\\\d"}');
  });

  it('serializes an empty object and an empty array', () => {
    expect(canonicalJson({})).toBe('{}');
    expect(canonicalJson({ list: [] })).toBe('{"list":[]}');
  });

  it('serializes null, booleans, strings and negative integers', () => {
    expect(canonicalJson({ a: null, b: true, c: false, d: 'x', e: -3 })).toBe(
      '{"a":null,"b":true,"c":false,"d":"x","e":-3}',
    );
  });

  it('serializes an object with a null prototype', () => {
    const bare = Object.create(null) as Record<string, unknown>;
    bare['b'] = 1;
    bare['a'] = 2;

    expect(canonicalJson(bare)).toBe('{"a":2,"b":1}');
  });
});

describe('канонический JSON: отказ на значениях вне схемы (AC2)', () => {
  it('rejects an undefined property instead of dropping it', () => {
    const failure = rejectionOf(() => canonicalJson({ a: 1, b: undefined }));

    expect(failure.code).toBe(OUTBOX_ERROR_CODES.invalidCommand);
  });

  it('rejects NaN and Infinity instead of writing null', () => {
    expect(rejectionOf(() => canonicalJson({ n: Number.NaN })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
    expect(rejectionOf(() => canonicalJson({ n: Number.POSITIVE_INFINITY })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
    expect(rejectionOf(() => canonicalJson({ n: Number.NEGATIVE_INFINITY })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
  });

  it('rejects negative zero instead of collapsing it into 0', () => {
    expect(rejectionOf(() => canonicalJson({ n: -0 })).code).toBe(OUTBOX_ERROR_CODES.invalidCommand);
  });

  it('rejects fractional numbers', () => {
    expect(rejectionOf(() => canonicalJson({ n: 1.5 })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
  });

  it('rejects bytes, dates, maps and functions instead of guessing their shape', () => {
    expect(rejectionOf(() => canonicalJson({ b: new Uint8Array([1, 2]) })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
    expect(rejectionOf(() => canonicalJson({ d: new Date(0) })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
    expect(rejectionOf(() => canonicalJson({ m: new Map() })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
    expect(rejectionOf(() => canonicalJson({ f: () => undefined })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
    expect(rejectionOf(() => canonicalJson({ big: 1n })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
  });

  it('rejects a sparse array element', () => {
    // Индекс 0 — дырка: при обходе она читается как undefined, и это тот же отказ.
    const holey: number[] = [];
    holey[1] = 2;

    expect(rejectionOf(() => canonicalJson({ list: holey })).code).toBe(
      OUTBOX_ERROR_CODES.invalidCommand,
    );
  });

  it('does not leak values or key names into the failure message (AD-39)', () => {
    const secret = 'секретный текст заметки';
    const failure = rejectionOf(() => canonicalJson({ title: secret, n: Number.NaN }));

    expect(failure.message).not.toContain(secret);
    expect(failure.message).not.toContain('title');
    expect(failure.message).toContain('depth');
  });
});

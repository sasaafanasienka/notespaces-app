import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CLOSE_CODES, isCloseCode } from '../closeCodes';
import {
  PROTOCOL_ERROR_CODES,
  PROTOCOL_ERROR_MESSAGE_MAX_LENGTH,
  ProtocolFrameError,
  UNSUPPORTED_PROTOCOL_ERROR_CODE,
  decodeProtocolError,
  encodeProtocolError,
} from '../protocolError';

/**
 * `ProtocolError` и коды закрытия (AC6).
 *
 * Перечисление кодов и таблица close-кодов сверяются построчно с пиновым
 * `asyncapi.yaml`: YAML-парсера нет, файл читается как текст. Поведение
 * разбора проверяется отдельно — неизвестный код не подменяется известным,
 * битые байты дают `ProtocolFrameError('BAD_FRAME')`, а не исключение парсера.
 */

const ASYNCAPI = readFileSync(
  fileURLToPath(new URL('../../../contracts/releases/2.0.0/asyncapi.yaml', import.meta.url)),
  'utf8',
);

const LINES = ASYNCAPI.split(/\r?\n/);

/** Строки между `components.schemas.ProtocolError` и следующим schema того же уровня. */
function protocolErrorBlock(): string[] {
  const start = LINES.findIndex((line) => line === '    ProtocolError:');
  expect(start, 'ProtocolError schema must exist').toBeGreaterThanOrEqual(0);

  const rest = LINES.slice(start + 1);
  const end = rest.findIndex((line) => /^    [A-Za-z][A-Za-z0-9_]*:$/u.test(line));
  expect(end, 'next schema must follow ProtocolError').toBeGreaterThanOrEqual(0);

  return rest.slice(0, end);
}

function closeCodesBlock(): string[] {
  const start = LINES.findIndex((line) => line === '  closeCodes:');
  expect(start, 'closeCodes must exist in x-notespaces-protocol').toBeGreaterThanOrEqual(0);

  const rest = LINES.slice(start + 1);
  const end = rest.findIndex((line) => line.trim() !== '' && !line.startsWith('    '));
  return end === -1 ? rest : rest.slice(0, end);
}

describe('ProtocolError schema transcription (AC6)', () => {
  it('transcribes exactly the twenty contract 2.0.0 codes in order', () => {
    const block = protocolErrorBlock();
    const contractCodes = block
      .map((line) => /^\s+- ([A-Z_]+)$/.exec(line)?.[1])
      .filter((code): code is string => code !== undefined);

    expect(contractCodes).toEqual([
      'BAD_FRAME',
      'UNSUPPORTED_PROTOCOL',
      'UPGRADE_REQUIRED',
      'SCHEMA_VERSION_UNSUPPORTED',
      'DOCUMENT_SCHEMA_INVALID',
      'UNAUTHORIZED',
      'ACCESS_REVOKED',
      'NOTE_DELETED',
      'NOTE_GENERATION_STALE',
      'NOTE_NOT_READY',
      'LEASE_BUSY',
      'LEASE_NOT_HELD',
      'LEASE_EXPIRED',
      'LEASE_RELEASED',
      'LEASE_STALE_FENCE',
      'SAVED_REVISION_CONFLICT',
      'IDEMPOTENCY_KEY_REUSED',
      'WRITE_REQUIRES_SAVE',
      'MESSAGE_TOO_LARGE',
      'INTERNAL_ERROR',
    ]);
    expect([...PROTOCOL_ERROR_CODES]).toEqual(contractCodes);
  });

  it('transcribes the message length limit and required fields', () => {
    const block = protocolErrorBlock();

    expect(block).toContain('      additionalProperties: false');
    expect(block).toContain('      required:');
    expect(block).toContain('        - code');
    expect(block).toContain('        - message');
    expect(block).toContain('        - fatal');
    expect(block).toContain(`          maxLength: ${String(PROTOCOL_ERROR_MESSAGE_MAX_LENGTH)}`);
  });

  it('decodes a valid body unchanged', () => {
    const body = { code: 'ACCESS_REVOKED', message: 'access revoked', fatal: true } as const;
    const payload = encodeProtocolError(body);

    expect(decodeProtocolError(payload)).toEqual(body);
  });

  it('keeps an unknown code as UNSUPPORTED instead of substituting a known one (AD-38)', () => {
    const payload = new TextEncoder().encode(
      JSON.stringify({ code: 'FUTURE_ERROR', message: 'from the future', fatal: false }),
    );

    expect(decodeProtocolError(payload)).toEqual({
      code: UNSUPPORTED_PROTOCOL_ERROR_CODE,
      message: 'from the future',
      fatal: false,
    });
    expect(UNSUPPORTED_PROTOCOL_ERROR_CODE).toBe('UNSUPPORTED');
  });

  it('truncates a message longer than 512 characters on decode', () => {
    const longMessage = 'x'.repeat(PROTOCOL_ERROR_MESSAGE_MAX_LENGTH + 10);
    const payload = new TextEncoder().encode(
      JSON.stringify({ code: 'BAD_FRAME', message: longMessage, fatal: true }),
    );

    const body = decodeProtocolError(payload);
    expect(body.message).toHaveLength(PROTOCOL_ERROR_MESSAGE_MAX_LENGTH);
  });

  it('counts the 512-character limit in code points, not UTF-16 units', () => {
    const emoji = '🙂';
    const atLimit = emoji.repeat(PROTOCOL_ERROR_MESSAGE_MAX_LENGTH);

    expect(atLimit.length).toBe(PROTOCOL_ERROR_MESSAGE_MAX_LENGTH * 2);
    expect(() =>
      encodeProtocolError({ code: 'BAD_FRAME', message: atLimit, fatal: true }),
    ).not.toThrow();

    expect(() =>
      encodeProtocolError({
        code: 'BAD_FRAME',
        message: atLimit + emoji,
        fatal: true,
      }),
    ).toThrow(ProtocolFrameError);
  });

  it('refuses to encode a message longer than 512 characters', () => {
    expect(() =>
      encodeProtocolError({
        code: 'BAD_FRAME',
        message: 'x'.repeat(PROTOCOL_ERROR_MESSAGE_MAX_LENGTH + 1),
        fatal: true,
      }),
    ).toThrow(ProtocolFrameError);
  });

  it('rejects broken JSON as ProtocolFrameError BAD_FRAME', () => {
    let caught: unknown;
    try {
      decodeProtocolError(new TextEncoder().encode('{"code":'));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProtocolFrameError);
    expect((caught as ProtocolFrameError).code).toBe('BAD_FRAME');
    expect(caught).not.toBeInstanceOf(SyntaxError);
  });

  it('rejects invalid UTF-8 as ProtocolFrameError BAD_FRAME', () => {
    let caught: unknown;
    try {
      decodeProtocolError(new Uint8Array([0xff, 0xfe, 0x00]));
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProtocolFrameError);
    expect((caught as ProtocolFrameError).code).toBe('BAD_FRAME');
    expect((caught as Error).message).toMatch(/UTF-8/);
    // lib0 выбирает нативный декодер или полифилл; наружу не должен протечь
    // ни `URIError` (полифилл), ни `TypeError` (нативный `fatal`).
    expect(caught).not.toBeInstanceOf(URIError);
    expect(caught).not.toBeInstanceOf(TypeError);
  });

  it('rejects an overlong UTF-8 sequence in an ERROR frame', () => {
    // 0xC0 0xAF — переполненная кодировка '/', невалидный UTF-8.
    expect(() => decodeProtocolError(new Uint8Array([0xc0, 0xaf]))).toThrow(
      ProtocolFrameError,
    );
  });

  it('rejects a payload that is not an object with required fields', () => {
    const payloads = [
      '[]',
      'null',
      '42',
      '{"message":"m","fatal":true}',
      '{"code":42,"message":"m","fatal":true}',
      '{"code":"BAD_FRAME","fatal":true}',
      '{"code":"BAD_FRAME","message":"m","fatal":"yes"}',
    ];

    for (const json of payloads) {
      expect(() => decodeProtocolError(new TextEncoder().encode(json))).toThrow(
        ProtocolFrameError,
      );
    }
  });

  it('describes codec errors with a typed code and optional limit', () => {
    const plain = new ProtocolFrameError('BAD_FRAME', 'broken');
    const limited = new ProtocolFrameError('MESSAGE_TOO_LARGE', 'too big', { limitBytes: 42 });

    expect(plain).toBeInstanceOf(Error);
    expect(plain.name).toBe('ProtocolFrameError');
    expect(plain.code).toBe('BAD_FRAME');
    expect(plain.limitBytes).toBeUndefined();
    expect(limited.code).toBe('MESSAGE_TOO_LARGE');
    expect(limited.limitBytes).toBe(42);
  });
});

describe('close codes transcription (AC6)', () => {
  it('transcribes all nine contract close codes', () => {
    const block = closeCodesBlock();
    const contractCodes = block
      .map((line) => /^\s+"(\d{4})": (.+)$/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => Number(match[1]));

    expect(contractCodes).toEqual([1000, 1002, 1008, 1009, 1011, 1013, 4001, 4002, 4003]);
    expect(Object.values(CLOSE_CODES)).toEqual(contractCodes);
    expect(block).toContain('    "1002": Malformed frame or unsupported subprotocol');
    expect(block).toContain('    "4002": Content schema version unsupported');
    expect(block.join('\n')).toContain('"4003"');
  });

  it('recognises only the contract codes', () => {
    for (const code of Object.values(CLOSE_CODES)) {
      expect(isCloseCode(code)).toBe(true);
    }

    expect(isCloseCode(1002)).toBe(true);
    expect(isCloseCode(1001)).toBe(false);
    expect(isCloseCode(4000)).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  ProtocolFrameError,
  PROTOCOL_LIMITS,
} from '../index';
import {
  SYNC_MESSAGE_TYPE,
  decodeSyncMessage,
  encodeSyncStep1,
  encodeSyncStep1FromStateVector,
  encodeSyncStep2,
  encodeSyncUpdate,
  readSyncMessageType,
} from '../sync';

/**
 * `SYNC`-сообщения через `y-protocols/sync` (AC4, AC5, AC7).
 *
 * Проверяется не только форма байтов, но и поведение: step-1 даёт step-2,
 * ответ досылает недостающие апдейты, битое сообщение не меняет `Y.Doc`, а
 * превышение `maxEncodedUpdateBytes` отвергается до кодирования сообщения.
 */

function createDocument(clientID: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientID;
  return doc;
}

function withTitle(clientID: number, text: string): Y.Doc {
  const doc = createDocument(clientID);
  doc.transact(() => {
    doc.getText('title').insert(0, text);
  });
  return doc;
}

describe('sync-v1 messages', () => {
  it('pins the y-protocols sync subtypes (0/1/2)', () => {
    expect(SYNC_MESSAGE_TYPE).toEqual({
      SYNC_STEP_1: 0,
      SYNC_STEP_2: 1,
      UPDATE: 2,
    });
  });

  it('encodes sync-step-1 as subtype 0 plus a varUint-prefixed state vector', () => {
    const empty = encodeSyncStep1(createDocument(1));
    expect([...empty]).toEqual([0x00, 0x01, 0x00]);

    const filled = encodeSyncStep1(withTitle(42, 'Hello'));
    expect(filled[0]).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_1);
    // state vector клиента 42 с пятью изменениями ('Hello'): 01 2a 05
    expect([...filled.subarray(1)]).toEqual([0x03, 0x01, 0x2a, 0x05]);
  });

  it('builds sync-step-1 from a state vector without a Y.Doc (engine port)', () => {
    const empty = new Y.Doc();
    expect([...encodeSyncStep1FromStateVector(Y.encodeStateVector(empty))]).toEqual([
      ...encodeSyncStep1(empty),
    ]);

    const filled = withTitle(42, 'Hello');
    expect([...encodeSyncStep1FromStateVector(Y.encodeStateVector(filled))]).toEqual([
      ...encodeSyncStep1(filled),
    ]);
  });

  it('reads the sync subtype without touching a document (engine port)', () => {
    const doc = withTitle(42, 'Hello');

    expect(readSyncMessageType(encodeSyncStep1(doc))).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_1);
    expect(readSyncMessageType(encodeSyncStep2(doc))).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_2);
    expect(
      readSyncMessageType(encodeSyncUpdate(Y.encodeStateAsUpdate(doc))),
    ).toBe(SYNC_MESSAGE_TYPE.UPDATE);

    expect(() => readSyncMessageType(new Uint8Array([0x05]))).toThrow(ProtocolFrameError);
  });

  it('answers sync-step-1 with sync-step-2 that delivers missing updates', () => {
    const local = withTitle(1, 'A');
    const remote = withTitle(2, 'B');

    const step1 = encodeSyncStep1(local);
    const received = decodeSyncMessage(step1, remote, { origin: 'test' });

    expect(received.messageType).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_1);
    expect(received.reply).not.toBeNull();
    expect((received.reply as Uint8Array)[0]).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_2);

    const applied = decodeSyncMessage(received.reply as Uint8Array, local, { origin: 'test' });
    expect(applied.messageType).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_2);
    expect(applied.reply).toBeNull();

    // Локальный документ получил структуру удалённого клиента.
    expect(local.getText('title').toString()).toContain('B');
    expect(local.getText('title').toString()).toContain('A');
  });

  it('converges two documents after exchanging step-1 both ways', () => {
    const left = withTitle(1, 'left');
    const right = withTitle(2, 'right');

    const replyForRight = decodeSyncMessage(encodeSyncStep1(right), left, { origin: 'right' });
    decodeSyncMessage(replyForRight.reply as Uint8Array, right, { origin: 'left' });

    const replyForLeft = decodeSyncMessage(encodeSyncStep1(left), right, { origin: 'left' });
    decodeSyncMessage(replyForLeft.reply as Uint8Array, left, { origin: 'right' });

    expect(left.getText('title').toString()).toBe(right.getText('title').toString());
  });

  it('encodes sync-step-2 for the whole document when no state vector is given', () => {
    const doc = withTitle(42, 'Hello, notespaces');
    const full = encodeSyncStep2(doc);
    const reply = decodeSyncMessage(full, createDocument(1), { origin: 'test' });

    expect(reply.messageType).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_2);
  });

  it('encodes an update message that applies to a fresh document', () => {
    const source = withTitle(42, 'Hello');
    const update = Y.encodeStateAsUpdate(source);
    const message = encodeSyncUpdate(update);

    expect(message[0]).toBe(SYNC_MESSAGE_TYPE.UPDATE);

    const target = createDocument(7);
    const result = decodeSyncMessage(message, target, { origin: 'test' });

    expect(result.messageType).toBe(SYNC_MESSAGE_TYPE.UPDATE);
    expect(result.reply).toBeNull();
    expect(target.getText('title').toString()).toBe('Hello');
  });

  it('rejects an update exactly one byte over maxEncodedUpdateBytes (AC5)', () => {
    const accepted = new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes);
    expect(() => encodeSyncUpdate(accepted)).not.toThrow();

    const rejected = new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes + 1);
    try {
      encodeSyncUpdate(rejected);
      expect.unreachable('oversized update must be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(ProtocolFrameError);
      expect(error).toMatchObject({
        code: 'MESSAGE_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxEncodedUpdateBytes,
      });
    }
  });

  it('rejects an empty sync message as BAD_FRAME', () => {
    expect(() => decodeSyncMessage(new Uint8Array(), createDocument(1))).toThrow(
      /empty sync message/,
    );
  });

  it('rejects trailing bytes after a sync message', () => {
    const message = encodeSyncStep1(createDocument(1));
    const withTrailing = new Uint8Array([...message, 0x00]);

    expect(() => decodeSyncMessage(withTrailing, createDocument(1))).toThrow(
      /trailing bytes after sync message/,
    );
  });

  it('rejects an unknown sync subtype before touching the document', () => {
    const doc = withTitle(42, 'unchanged');

    expect(() => decodeSyncMessage(new Uint8Array([0x05]), doc)).toThrow(
      /unknown sync message type 5/,
    );
    expect(doc.getText('title').toString()).toBe('unchanged');
  });

  it('rejects a truncated payload as ProtocolFrameError, not RangeError', () => {
    const doc = createDocument(1);
    const truncated = new Uint8Array([0x00, 0x05, 0x00]);

    let caught: unknown;
    try {
      decodeSyncMessage(truncated, doc);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ProtocolFrameError);
    expect((caught as ProtocolFrameError).code).toBe('BAD_FRAME');
    expect(caught).not.toBeInstanceOf(RangeError);
    expect(caught).not.toBeInstanceOf(TypeError);
  });

  it('forwards the y-protocols error handler instead of throwing from the update', () => {
    const doc = withTitle(42, 'unchanged');
    const errors: Error[] = [];
    const malformed = new Uint8Array([0x02, 0x03, 0xde, 0xad, 0xbe]);

    const result = decodeSyncMessage(malformed, doc, {
      errorHandler: (error) => {
        errors.push(error);
      },
    });

    // y-protocols с обработчиком не бросает: ошибку видит вызывающий, а
    // документ остаётся прежним.
    expect(result.messageType).toBe(SYNC_MESSAGE_TYPE.UPDATE);
    expect(result.reply).toBeNull();
    expect(errors).toHaveLength(1);
    expect(doc.getText('title').toString()).toBe('unchanged');
  });
});

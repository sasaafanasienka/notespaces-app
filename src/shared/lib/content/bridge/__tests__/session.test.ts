/**
 * Сторона моста: последовательности и типизированные отказы (E4-S2, AC2, AC6;
 * AD-27, AD-38).
 *
 * Что доказывается: нативная сторона отдаёт полное состояние только по просьбе
 * `ready`, применяет апдейт зеркала ровно один раз на закрытую `end`
 * последовательность, не принимает `document` от зеркала и не меняет документ
 * при любом отказе. Счётчики отказов — только коды, без содержимого (AD-39).
 */

import * as Y from 'yjs';
import { describe, expect, it, vi } from 'vitest';

import { EDITOR_BRIDGE_CHUNK_BYTES } from '../../../../config/editor';
import { encodeBridgeEnvelope } from '../envelope';
import { encodeBridgeSequence, splitIntoChunks } from '../chunking';
import { createEditorBridgeSession, type EditorBridgeSession } from '../session';
import { allocateMirrorClientId } from '../clientId';
import { EDITOR_MIRROR_ORIGIN } from '../../../../config/editor';

function bytes(length: number): Uint8Array {
  const result = new Uint8Array(length);

  for (let index = 0; index < length; index += 1) result[index] = (index * 13 + 5) % 256;

  return result;
}

function createNativeSession(
  overrides: {
    readonly applyState?: (bytes: Uint8Array) => void;
    readonly readState?: () => Uint8Array;
  } = {},
): EditorBridgeSession {
  return createEditorBridgeSession({
    direction: 'native',
    clientId: 4242,
    readState: overrides.readState ?? (() => bytes(16)),
    applyState: overrides.applyState ?? (() => undefined),
  });
}

describe('нативная сторона моста', () => {
  it('отдаёт документ только после ready и отдельным end', () => {
    const session = createNativeSession({ readState: () => bytes(300_000) });
    const messages = session.encodeDocument();
    const chunks = splitIntoChunks(bytes(300_000));

    expect(chunks).toHaveLength(2);
    expect(messages).toHaveLength(chunks.length + 1);
    expect(JSON.parse(messages[messages.length - 1] ?? '{}')).toMatchObject({
      v: 1,
      type: 'end',
      b64: '',
    });
  });

  it('применяет апдейт зеркала ровно один раз на последовательность', () => {
    const applied: Uint8Array[] = [];
    const session = createNativeSession({
      applyState: (update) => {
        applied.push(update);
      },
    });
    const payload = bytes(EDITOR_BRIDGE_CHUNK_BYTES + 9);

    expect(session.receive(encodeBridgeEnvelope('ready', new Uint8Array()))).toEqual({
      kind: 'ready',
    });

    for (const message of encodeBridgeSequence('update', payload).slice(0, -1)) {
      expect(session.receive(message)).toEqual({ kind: 'accepted' });
    }

    expect(applied).toHaveLength(0);
    expect(session.receive(encodeBridgeEnvelope('end', new Uint8Array()))).toEqual({
      kind: 'applied',
    });
    expect(applied).toHaveLength(1);
    expect(Array.from(applied[0] ?? new Uint8Array())).toEqual(Array.from(payload));
  });

  it('не принимает document от зеркала: документом владеет нативная сторона', () => {
    const applied = vi.fn();
    const session = createNativeSession({ applyState: applied });
    const messages = encodeBridgeSequence('document', bytes(10));

    expect(session.receive(messages[0] ?? '')).toEqual({
      kind: 'refused',
      code: 'UNEXPECTED_SEQUENCE',
    });
    expect(applied).not.toHaveBeenCalled();
  });

  it('отвергает end без начала и смешение типов в одной последовательности', () => {
    const applied = vi.fn();
    const session = createNativeSession({ applyState: applied });

    expect(session.receive(encodeBridgeEnvelope('end', new Uint8Array()))).toEqual({
      kind: 'refused',
      code: 'UNEXPECTED_SEQUENCE',
    });

    session.receive(encodeBridgeEnvelope('update', bytes(4)));

    expect(session.receive(encodeBridgeEnvelope('document', bytes(4)))).toEqual({
      kind: 'refused',
      code: 'UNEXPECTED_SEQUENCE',
    });
    expect(applied).not.toHaveBeenCalled();
  });

  it('не меняет документ при отказе разбора и на исключении порта', () => {
    const applied = vi.fn();
    const session = createNativeSession({ applyState: applied });

    for (const raw of [
      JSON.stringify({ v: 2, type: 'update', b64: 'QUJD' }),
      JSON.stringify({ v: 1, type: 'unknown', b64: 'QUJD' }),
      JSON.stringify({ v: 1, type: 'update', b64: 'AB', extra: true }),
      JSON.stringify({ v: 1, type: 'update', b64: 'AB' }),
      'not json',
    ]) {
      const result = session.receive(raw);

      expect(result.kind).toBe('refused');
    }

    expect(applied).not.toHaveBeenCalled();

    const throwing = createNativeSession({
      applyState: () => {
        throw new Error('broken document');
      },
    });

    throwing.receive(encodeBridgeEnvelope('update', bytes(4)));

    expect(throwing.receive(encodeBridgeEnvelope('end', new Uint8Array()))).toEqual({
      kind: 'refused',
      code: 'MALFORMED',
    });
  });

  it('не собирает последовательность сверх лимита апдейта', () => {
    const applied = vi.fn();
    const session = createNativeSession({ applyState: applied });
    const chunk = encodeBridgeEnvelope('update', bytes(EDITOR_BRIDGE_CHUNK_BYTES));
    let result = session.receive(encodeBridgeEnvelope('ready', new Uint8Array()));

    // 4 × 262 144 = 1 048 576 Б > `maxEncodedUpdateBytes` (921 600).
    for (let index = 0; index < 4; index += 1) result = session.receive(chunk);

    expect(result).toEqual({ kind: 'refused', code: 'SEQUENCE_TOO_LARGE' });
    expect(applied).not.toHaveBeenCalled();
  });

  it('не логирует ни текста, ни байтов, ни base64', () => {
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'debug'),
    ];
    const session = createNativeSession();
    const doc = new Y.Doc();
    const body = doc.getXmlFragment('body');
    const element = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    text.insert(0, 'секретный текст заметки');
    element.insert(0, [text]);
    body.insert(0, [element]);

    session.receive(encodeBridgeEnvelope('ready', new Uint8Array()));

    const update = Y.encodeStateAsUpdate(doc);
    for (const message of encodeBridgeSequence('update', update)) session.receive(message);

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }

    doc.destroy();
  });

  it('держит свой clientID и не равен ни 1, ни нативному', () => {
    const native = 777;
    const seen = new Set<number>();

    for (let index = 0; index < 200; index += 1) {
      const clientId = allocateMirrorClientId(native);
      const session = createNativeSession();

      expect(clientId).not.toBe(1);
      expect(clientId).not.toBe(native);
      expect(Number.isInteger(clientId)).toBe(true);
      seen.add(clientId);
      expect(session.clientId).toBe(4242);
    }

    // «Случаен» — это не одно и то же значение каждый раз.
    expect(seen.size).toBeGreaterThan(1);
  });

  it('применяет апдейт зеркала с меткой, чтобы не вернуть его обратно', () => {
    const nativeDoc = new Y.Doc();
    const origins: unknown[] = [];

    nativeDoc.on('update', (_update: Uint8Array, origin: unknown) => {
      origins.push(origin);
    });

    const session = createNativeSession({
      applyState: (update) => {
        Y.applyUpdate(nativeDoc, update, EDITOR_MIRROR_ORIGIN);
      },
    });

    // Независимое «зеркало»: один блок, как после правки в WebView.
    const mirrorDoc = new Y.Doc();
    const mirrorBody = mirrorDoc.getXmlFragment('body');
    const element = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    text.insert(0, 'из зеркала');
    element.insert(0, [text]);
    mirrorBody.insert(0, [element]);

    session.receive(encodeBridgeEnvelope('update', Y.encodeStateAsUpdate(mirrorDoc)));
    session.receive(encodeBridgeEnvelope('end', new Uint8Array()));

    expect(origins).toEqual([EDITOR_MIRROR_ORIGIN]);
    expect(nativeDoc.getXmlFragment('body').length).toBe(1);

    nativeDoc.destroy();
    mirrorDoc.destroy();
  });
});

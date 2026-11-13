/**
 * Зеркальный клиент бандла редактора (E4-S2, AC1, AC2, AC3; AD-27, AD-43).
 *
 * Канал фейковый: `post` — обычная функция, входящие — строки конверта. WebView в
 * тестах не поднимается (NFR2), таймеров нет. Проверяется то, что видно на
 * границе: `ready` до документа, байт-в-байт применённый документ, отдельная
 * последовательность на каждую транзакцию, типизированные отказы без изменения
 * документа и `clientID` из инъекции.
 */

import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { EDITOR_MIRROR_CLIENT_ID_GLOBAL } from '../../shared/config/editor';
import {
  createEditorBridgeSession,
  encodeBridgeEnvelope,
  encodeBridgeSequence,
  type EditorBridgeSession,
} from '../../shared/lib/content/bridge';
import { createMirrorBridge, readInjectedMirrorClientId } from '../../../editor-web/src/bridge';

function createNativeDocument(): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', 1);
  meta.set('noteType', 'TEXT');
  doc.getText('title').insert(0, 'Заголовок');

  const body = doc.getXmlFragment('body');

  doc.transact(() => {
    const paragraph = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    text.insert(0, 'абзац');
    text.format(0, 5, { bold: true });
    paragraph.insert(0, [text]);
    body.insert(0, [paragraph]);
  });

  return doc;
}

interface Harness {
  readonly mirror: Y.Doc;
  readonly outbox: string[];
  readonly bridge: ReturnType<typeof createMirrorBridge>;
  readonly documentApplied: () => number;
}

function createHarness(injectedClientId: unknown = 1234): Harness {
  const mirror = new Y.Doc();
  const outbox: string[] = [];
  let applied = 0;

  const bridge = createMirrorBridge({
    doc: mirror,
    post: (message) => outbox.push(message),
    injectedClientId,
    onDocumentApplied: () => {
      applied += 1;
    },
  });

  return { mirror, outbox, bridge, documentApplied: () => applied };
}

function deliver(bridge: ReturnType<typeof createMirrorBridge>, messages: readonly string[]): void {
  for (const message of messages) bridge.handle(message);
}

describe('зеркало редактора', () => {
  it('сначала просит состояние и берёт clientID из инъекции', () => {
    const harness = createHarness(1234);
    const first = JSON.parse(harness.outbox[0] ?? '{}') as Record<string, unknown>;

    expect(first).toEqual({ v: 1, type: 'ready', b64: '' });
    expect(harness.bridge.clientId).toBe(1234);
    expect(harness.mirror.clientID).toBe(1234);
    expect(EDITOR_MIRROR_CLIENT_ID_GLOBAL).toContain('CLIENT_ID');
  });

  it('применяет документ зеркала байт-в-байт', () => {
    const native = createNativeDocument();
    const harness = createHarness();
    const state = Y.encodeStateAsUpdate(native);

    deliver(harness.bridge, encodeBridgeSequence('document', state));

    expect(harness.documentApplied()).toBe(1);
    expect(harness.mirror.getXmlFragment('body').toString()).toBe(
      native.getXmlFragment('body').toString(),
    );
    expect(harness.mirror.getText('title').toString()).toBe('Заголовок');
    expect(Y.encodeStateAsUpdate(harness.mirror)).toEqual(state);

    native.destroy();
    harness.mirror.destroy();
  });

  it('отправляет отдельную последовательность на каждую транзакцию', () => {
    const native = createNativeDocument();
    const harness = createHarness();

    deliver(harness.bridge, encodeBridgeSequence('document', Y.encodeStateAsUpdate(native)));

    expect(harness.outbox).toHaveLength(1);

    const body = harness.mirror.getXmlFragment('body');
    const text = (body.get(0) as Y.XmlElement).get(0) as Y.XmlText;

    text.insert(text.length, '!');
    text.insert(text.length, '?');

    // Две транзакции — две последовательности, у каждой свой `end`: батчинга нет.
    const messages = harness.outbox.slice(1);

    expect(messages).toHaveLength(4);
    expect(messages.map((message) => JSON.parse(message).type)).toEqual([
      'update',
      'end',
      'update',
      'end',
    ]);

    native.destroy();
    harness.mirror.destroy();
  });

  it('не шлёт ничего в ответ на применённый документ', () => {
    const native = createNativeDocument();
    const harness = createHarness();

    deliver(harness.bridge, encodeBridgeSequence('document', Y.encodeStateAsUpdate(native)));

    expect(harness.outbox).toHaveLength(1);

    native.destroy();
    harness.mirror.destroy();
  });

  it('не меняет документ при чужом конверте и не логирует', () => {
    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'debug'),
    ];
    const harness = createHarness();
    const native = createNativeDocument();

    deliver(harness.bridge, encodeBridgeSequence('document', Y.encodeStateAsUpdate(native)));

    const before = Array.from(Y.encodeStateAsUpdate(harness.mirror));

    for (const raw of [
      JSON.stringify({ v: 2, type: 'document', b64: 'QUJD' }),
      JSON.stringify({ v: 1, type: 'checkpoint', b64: 'QUJD' }),
      JSON.stringify({ v: 1, type: 'update', b64: 'AB' }),
      JSON.stringify({ v: 1, type: 'end', b64: '' }),
      'not json',
    ]) {
      harness.bridge.handle(raw);
    }

    expect(Array.from(Y.encodeStateAsUpdate(harness.mirror))).toEqual(before);

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }

    native.destroy();
    harness.mirror.destroy();
  });

  it('принимает апдейты нативного документа после первого документа', () => {
    const native = createNativeDocument();
    const harness = createHarness();

    deliver(harness.bridge, encodeBridgeSequence('document', Y.encodeStateAsUpdate(native)));

    const body = native.getXmlFragment('body');
    const paragraph = new Y.XmlElement('paragraph');
    const text = new Y.XmlText();
    text.insert(0, 'из сети');
    paragraph.insert(0, [text]);
    body.insert(body.length, [paragraph]);

    // Отправитель — отдельная «нативная» сторона протокола.
    const nativeSession: EditorBridgeSession = createEditorBridgeSession({
      direction: 'native',
      clientId: 99,
      readState: () => Y.encodeStateAsUpdate(native),
      applyState: () => undefined,
    });

    deliver(harness.bridge, nativeSession.encodeUpdate(Y.encodeStateAsUpdate(native)));

    expect(harness.mirror.getXmlFragment('body').toString()).toContain('из сети');

    native.destroy();
    harness.mirror.destroy();
  });

  it('после dispose не отправляет сообщений', () => {
    const harness = createHarness();

    harness.bridge.dispose();

    const text = harness.mirror.getXmlFragment('body');
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText()]);
    text.insert(0, [paragraph]);

    expect(harness.outbox).toHaveLength(1);
    harness.mirror.destroy();
  });

  it('без инъекции берёт случайный clientID, но не 1', () => {
    for (const injected of [undefined, null, '1234', -1, 1, 1.5, Number.NaN]) {
      const clientId = readInjectedMirrorClientId(injected);

      expect(clientId).not.toBe(1);
      expect(Number.isInteger(clientId)).toBe(true);
      expect(clientId).toBeGreaterThanOrEqual(0);
    }

    expect(readInjectedMirrorClientId(4321)).toBe(4321);
    expect(readInjectedMirrorClientId(0)).toBe(0);
  });

  it('готовое сообщение конверта — те же три поля, что ждёт нативная сторона', () => {
    const harness = createHarness();
    const parsed = JSON.parse(harness.outbox[0] ?? '{}') as Record<string, unknown>;

    expect(Object.keys(parsed).sort()).toEqual(['b64', 'type', 'v']);
    expect(parsed).toEqual({ v: 1, type: 'ready', b64: '' });
    expect(JSON.parse(encodeBridgeEnvelope('end', new Uint8Array()))).toEqual({
      v: 1,
      type: 'end',
      b64: '',
    });

    harness.mirror.destroy();
  });
});

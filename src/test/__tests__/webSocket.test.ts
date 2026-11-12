import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { createAwareness, destroyAwareness, encodeAwareness } from '../../protocol/awareness';
import { CLOSE_CODES } from '../../protocol/closeCodes';
import { decodeServerFrame, encodeFrame, SUB_PROTOCOL } from '../../protocol/frames';
import { PROTOCOL_LIMITS } from '../../protocol/limits';
import { encodePing } from '../../protocol/ping';
import { decodeSyncMessage, encodeSyncStep1 } from '../../protocol/sync';
import { FakeSyncServer } from '../fakeServer';
import { FakeWebSocket, type FakeFrame } from '../webSocket';

/**
 * Тестовая инфраструктура WebSocket (AC9).
 *
 * Проверяется именно то, чем будут пользоваться S3 и S7: глобальный `WebSocket`
 * запрещён, `FakeWebSocket` записывает отправленные кадры и умеет подавать
 * входящие с очередью, задержкой, дублем и перестановкой, а `FakeSyncServer`
 * отвечает на sync-step-1, присылает DV, PONG, ERROR и закрывает сокет заданным
 * кодом. Ни один тест не открывает настоящего соединения.
 */

const createdAwarenesses: Array<ReturnType<typeof createAwareness>> = [];
const createdServers: FakeSyncServer[] = [];

afterEach(() => {
  for (const awareness of createdAwarenesses.splice(0)) {
    destroyAwareness(awareness);
  }
  for (const server of createdServers.splice(0)) {
    server.destroy();
  }
  vi.restoreAllMocks();
});

function createServer(): FakeSyncServer {
  const server = new FakeSyncServer();
  createdServers.push(server);
  return server;
}

function collectIncoming(socket: FakeWebSocket): Uint8Array[] {
  const received: Uint8Array[] = [];
  socket.binaryType = 'arraybuffer';
  socket.onmessage = (event: MessageEvent<ArrayBuffer>) => {
    received.push(new Uint8Array(event.data));
  };
  return received;
}

describe('WebSocket test infrastructure (AC9)', () => {
  it('forbids the global WebSocket in every test', () => {
    expect(() => new WebSocket('wss://example.invalid')).toThrow(/disabled in tests/);
  });

  it('implements the WebSocket surface the engine needs', () => {
    const socket = new FakeWebSocket('wss://realtime.test/notes/01JN', [SUB_PROTOCOL]);
    const asWebSocket: WebSocket = socket;

    expect(asWebSocket.url).toBe('wss://realtime.test/notes/01JN');
    expect(asWebSocket.protocol).toBe(SUB_PROTOCOL);
    expect(asWebSocket.binaryType).toBe('blob');
    expect(asWebSocket.readyState).toBe(FakeWebSocket.CONNECTING);
    expect(() => new FakeWebSocket('wss://x', 'bad token')).toThrow(SyntaxError);

    // Keepalive-пинг браузерного API: фейк считает вызовы, сеть не нужна.
    socket.ping();
    expect(socket.pingCalls).toBe(1);
  });

  it('opens, records sent frames and copies their bytes', () => {
    const socket = new FakeWebSocket('wss://realtime.test/notes/01JN', [SUB_PROTOCOL]);
    const onOpen = vi.fn();
    socket.addEventListener('open', onOpen);

    expect(() => socket.send(new Uint8Array([0x03]))).toThrow(/before open/);

    socket.open();
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);
    expect(onOpen).toHaveBeenCalledTimes(1);

    const frame = new Uint8Array([0x03, 0x03, 0x61, 0x62, 0x63]);
    socket.send(frame);
    frame[0] = 0xff;

    expect(socket.sentFrames).toHaveLength(1);
    expect(socket.sentFrames[0]).toEqual(new Uint8Array([0x03, 0x03, 0x61, 0x62, 0x63]));
  });

  it('delivers incoming binary frames as ArrayBuffer when binaryType is arraybuffer', () => {
    const socket = new FakeWebSocket();
    socket.open();
    const received = collectIncoming(socket);

    socket.receive(new Uint8Array([0x03, 0x03, 0x61, 0x62, 0x63]));

    expect(received).toHaveLength(1);
    expect([...(received[0] as Uint8Array)]).toEqual([0x03, 0x03, 0x61, 0x62, 0x63]);
  });

  it('delivers incoming binary frames as Blob by default', () => {
    const socket = new FakeWebSocket();
    socket.open();
    const onMessage = vi.fn();
    socket.onmessage = onMessage;

    socket.receive(new Uint8Array([0x01, 0x02]));

    const event = onMessage.mock.calls[0]?.[0] as MessageEvent<Blob>;
    expect(event.data).toBeInstanceOf(Blob);
  });

  it('supports queue, defer, duplicate and reorder', () => {
    const socket = new FakeWebSocket();
    socket.open();

    socket.enqueue('first');
    socket.enqueue('second');
    expect(socket.pending).toBe(2);
    socket.flush();
    expect(socket.receivedFrames).toEqual(['first', 'second']);

    socket.enqueue('deferred', { defer: true });
    socket.enqueue('now');
    socket.flush();
    expect(socket.receivedFrames).toEqual(['first', 'second', 'now']);
    expect(socket.pending).toBe(1);

    socket.release();
    expect(socket.receivedFrames).toEqual(['first', 'second', 'now', 'deferred']);
    expect(socket.pending).toBe(0);

    socket.enqueue('twice', { duplicate: true });
    socket.flush();
    expect(socket.receivedFrames.slice(-2)).toEqual(['twice', 'twice']);

    socket.enqueueReversed(['a', 'b']);
    socket.flush();
    expect(socket.receivedFrames.slice(-2)).toEqual(['b', 'a']);
  });

  it('removes listeners and fires close/error events', () => {
    const socket = new FakeWebSocket();
    socket.open();

    const onMessage = vi.fn();
    const listener = vi.fn();
    socket.addEventListener('message', listener);
    socket.removeEventListener('message', listener);
    socket.onmessage = onMessage;

    socket.receive('ignored-by-listener');
    expect(onMessage).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();

    const onError = vi.fn();
    socket.onerror = onError;
    socket.emitError('scripted');
    expect(onError).toHaveBeenCalledTimes(1);

    const onClose = vi.fn();
    socket.onclose = onClose;
    socket.close(CLOSE_CODES.TICKET_ALREADY_CONSUMED, 'consumed');

    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(socket.closeCalls).toEqual([
      { code: CLOSE_CODES.TICKET_ALREADY_CONSUMED, reason: 'consumed' },
    ]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('answers sync-step-1 with step-2 and its own step-1', () => {
    const server = createServer();
    const clientDoc = new Y.Doc();
    const socket = server.connect();
    const received = collectIncoming(socket);

    server.doc.transact(() => {
      server.doc.getText('title').insert(0, 'Hi');
    });

    socket.send(
      encodeFrame(
        { frameType: 'SYNC', payload: encodeSyncStep1(clientDoc) },
        { direction: 'client-to-server' },
      ),
    );

    expect(received).toHaveLength(2);

    const step2 = decodeServerFrame(received[0] as Uint8Array);
    const step1 = decodeServerFrame(received[1] as Uint8Array);
    expect(step2.frameType).toBe('SYNC');
    expect(step1.frameType).toBe('SYNC');

    for (const bytes of received) {
      const frame = decodeServerFrame(bytes);
      if (frame.frameType === 'SYNC') {
        decodeSyncMessage(frame.payload, clientDoc, { origin: 'fake-server' });
      }
    }

    expect(clientDoc.getText('title').toString()).toBe('Hi');
  });

  it('sends DURABLE_STATE_VECTOR with the server state vector', () => {
    const server = createServer();
    const socket = server.connect();
    const received = collectIncoming(socket);

    server.doc.transact(() => {
      server.doc.getText('title').insert(0, 'Hi');
    });
    server.sendDurableStateVector(socket);

    expect(received).toHaveLength(1);
    const frame = decodeServerFrame(received[0] as Uint8Array);
    expect(frame.frameType).toBe('DURABLE_STATE_VECTOR');
    if (frame.frameType === 'DURABLE_STATE_VECTOR') {
      expect([...frame.payload]).toEqual([...Y.encodeStateVector(server.doc)]);
    }
  });

  it('echoes PING as PONG with the same bytes', () => {
    const server = createServer();
    const socket = server.connect();
    const received = collectIncoming(socket);

    socket.send(encodePing('abc'));

    expect(received).toHaveLength(1);
    const frame = decodeServerFrame(received[0] as Uint8Array);
    expect(frame.frameType).toBe('PONG');
    if (frame.frameType === 'PONG') {
      expect(new TextDecoder().decode(frame.payload)).toBe('abc');
    }
  });

  it('records awareness updates without creating an Awareness timer', () => {
    const server = createServer();
    const socket = server.connect();

    const clientDoc = new Y.Doc();
    clientDoc.clientID = 42;
    const awareness = createAwareness(clientDoc);
    createdAwarenesses.push(awareness);
    awareness.setLocalStateField('user', { name: 'notespaces' });

    socket.send(
      encodeFrame(
        { frameType: 'AWARENESS', payload: encodeAwareness(awareness) },
        { direction: 'client-to-server' },
      ),
    );

    expect(server.receivedAwareness).toHaveLength(1);
  });

  it('sends ERROR and closes with the given code', () => {
    const server = createServer();
    const socket = server.connect();
    const received = collectIncoming(socket);

    server.sendError(socket, {
      code: 'UNAUTHORIZED',
      message: 'ticket expired',
      fatal: true,
    });

    expect(received).toHaveLength(1);
    const frame = decodeServerFrame(received[0] as Uint8Array);
    expect(frame.frameType).toBe('ERROR');
    if (frame.frameType === 'ERROR') {
      expect(frame.error.code).toBe('UNAUTHORIZED');
      expect(frame.error.fatal).toBe(true);
    }

    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(socket.closeCalls.at(-1)?.code).toBe(CLOSE_CODES.POLICY_VIOLATION);
  });

  it('rejects a malformed client frame with ERROR BAD_FRAME and 1002', () => {
    const server = createServer();
    const socket = server.connect();
    const received = collectIncoming(socket);

    socket.send(new Uint8Array([0x02, 0x05, 0x00]));

    expect(received).toHaveLength(1);
    const frame = decodeServerFrame(received[0] as Uint8Array);
    expect(frame.frameType).toBe('ERROR');
    if (frame.frameType === 'ERROR') {
      expect(frame.error.code).toBe('BAD_FRAME');
    }
    expect(socket.closeCalls.at(-1)?.code).toBe(CLOSE_CODES.PROTOCOL_ERROR);
  });

  it('rejects an oversized client frame with ERROR MESSAGE_TOO_LARGE and 1009', () => {
    const server = createServer();
    const socket = server.connect();
    const received = collectIncoming(socket);

    socket.send(new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes + 1));

    expect(received).toHaveLength(1);
    const frame = decodeServerFrame(received[0] as Uint8Array);
    expect(frame.frameType).toBe('ERROR');
    if (frame.frameType === 'ERROR') {
      expect(frame.error.code).toBe('MESSAGE_TOO_LARGE');
    }
    expect(socket.closeCalls.at(-1)?.code).toBe(CLOSE_CODES.MESSAGE_TOO_BIG);
  });

  it('records client frames in the order the server saw them', () => {
    const server = createServer();
    const socket = server.connect();
    const seen: FakeFrame[] = [];
    const original = socket.onSend;

    socket.onSend = (frame) => {
      seen.push(frame);
      original?.(frame);
    };

    socket.send(encodePing('one'));
    socket.send(encodePing('two'));

    expect(seen).toHaveLength(2);
    expect(seen.every((frame) => frame instanceof Uint8Array)).toBe(true);
  });
});

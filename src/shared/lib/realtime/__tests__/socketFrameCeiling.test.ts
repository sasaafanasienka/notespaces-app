/**
 * Потолок кадра в `RealtimeSocket.send` (E3H-S3, AC3; AD-5, AD-33, AD-39).
 *
 * Проверяется именно **сырой** `send` обёртки, а не кодек: `encodeFrame` границы
 * уже держит (это S1 и `limits.test.ts`), а дыра была в том, что любой
 * `Uint8Array` длиннее лимита доходил до `socket.send`. Сервер закрыл бы
 * соединение кодом `1009`, а клиент на `1009` не переподключается (AD-33),
 * поэтому отказ обязан случиться до провода.
 *
 * Тест без сети: сокет — `FakeWebSocket` из `src/test`, конструктор инъектируется.
 * Второй тест-скан доказывает, что второго литерала лимита кадра и документа нет
 * ни в `pages`, ни в `entities`, ни в `shared/lib/realtime`.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { FakeWebSocket } from '../../../../test/webSocket';
import { PROTOCOL_LIMITS } from '../../../../protocol/limits';
import { openRealtimeSocket, type RealtimeSocket } from '..';

const SOCKET_URL = 'wss://realtime.test/v1/realtime?ticket=test';

interface Opened {
  readonly socket: RealtimeSocket;
  readonly fake: FakeWebSocket;
}

/** Открывает обёртку поверх открытого фейкового сокета: сети нет. */
function openSocket(): Opened {
  const fake = new FakeWebSocket(SOCKET_URL, ['notespaces-yjs-v1']);

  const socket = openRealtimeSocket({
    url: SOCKET_URL,
    handlers: {
      onOpen: () => undefined,
      onFrame: () => undefined,
      onClose: () => undefined,
    },
    createSocket: () => fake,
  });

  fake.open();

  return { socket, fake };
}

describe('RealtimeSocket.send: потолок кадра (E3H-S3, AC3)', () => {
  const opened: Opened[] = [];

  afterEach(() => {
    for (const entry of opened.splice(0)) entry.socket.dispose();
  });

  it('отвергает кадр длиннее лимита до socket.send и молчит в консоли', () => {
    const { socket, fake } = openSocket();
    opened.push({ socket, fake });

    const spies = [
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'debug'),
    ];

    try {
      // Ровно на один байт больше лимита: 1048577.
      const oversized = new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes + 1);

      expect(socket.send(oversized)).toBe(false);
      // Ноль кадров в сокете: отказ случился до провода, а не «сервер не принял».
      expect(fake.sentFrames).toHaveLength(0);

      // AD-39: ни байтов кадра, ни их base64 в лог не попадает. Допустимы длина
      // и код отказа, но и их здесь нет — молчание тоже допустимо.
      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('пропускает кадр ровно на лимит в открытый сокет', () => {
    const { socket, fake } = openSocket();
    opened.push({ socket, fake });

    const atLimit = new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes);

    expect(socket.send(atLimit)).toBe(true);
    expect(fake.sentFrames).toHaveLength(1);
    expect((fake.sentFrames[0] as Uint8Array).length).toBe(
      PROTOCOL_LIMITS.maxInboundFrameBytes,
    );
  });

  it('не открытый сокет кадр не получает — даже в лимите', () => {
    const fake = new FakeWebSocket(SOCKET_URL, ['notespaces-yjs-v1']);
    const socket = openRealtimeSocket({
      url: SOCKET_URL,
      handlers: {
        onOpen: () => undefined,
        onFrame: () => undefined,
        onClose: () => undefined,
      },
      createSocket: () => fake,
    });
    opened.push({ socket, fake });

    // Сокет остался в CONNECTING: `send` обязан отказать, как и до правки.
    expect(socket.readyState).toBe(FakeWebSocket.CONNECTING);
    expect(socket.send(new Uint8Array(8))).toBe(false);
    expect(fake.sentFrames).toHaveLength(0);
  });

  it('после dispose кадр не уходит даже в лимите', () => {
    const { socket, fake } = openSocket();

    socket.dispose();

    expect(socket.send(new Uint8Array(8))).toBe(false);
    expect(fake.sentFrames).toHaveLength(0);
  });
});

describe('единственный источник лимитов (E3H-S3, AC1, AC3)', () => {
  const SRC = fileURLToPath(new URL('../../../..', import.meta.url));
  const LIMIT_LITERAL = /\b(1048576|524288)\b/;
  const GUARDED = ['pages', 'entities', 'shared/lib/realtime'] as const;

  it('не держит второго литерала кадра и документа в pages, entities и realtime', () => {
    const offenders: string[] = [];

    for (const entry of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
      const path = String(entry).replaceAll('\\', '/');
      if (!path.endsWith('.ts') && !path.endsWith('.tsx')) continue;
      if (path.includes('__tests__')) continue;
      if (!GUARDED.some((prefix) => path.startsWith(prefix))) continue;

      const source = readFileSync(`${SRC}/${path}`, 'utf8');
      const codeLines = source.split(/\r?\n/).filter((line) => {
        const trimmed = line.trimStart();

        return (
          !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*')
        );
      });

      if (codeLines.some((line) => LIMIT_LITERAL.test(line))) offenders.push(`src/${path}`);
    }

    expect(offenders).toEqual([]);
  });
});

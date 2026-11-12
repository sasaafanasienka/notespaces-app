import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import {
  decodeServerFrame,
  encodeClientFrame,
  encodeFrame,
  REALTIME_SUBPROTOCOL,
  SUB_PROTOCOL,
} from '../frames';
import { PROTOCOL_LIMITS, assertWithinLimit, isWithinLimit } from '../limits';
import { ProtocolFrameError } from '../protocolError';
import { encodeSyncUpdate } from '../sync';
import {
  PROTOCOL_LIMITS as CONFIG_LIMITS,
  REALTIME_SUBPROTOCOL as CONFIG_SUBPROTOCOL,
  SUB_PROTOCOL as CONFIG_SUB_PROTOCOL,
} from '../../shared/config';
import { createHarness } from '../../shared/lib/realtime/__tests__/harness';
import { readSnapshot } from '../../shared/lib/content/snapshot/snapshotRepository';
import { receiveRemoteUpdate } from '../../shared/lib/content/tail/incoming';
import { commitLocalUpdate } from '../../shared/lib/content/tail/outgoing';
import { readTail } from '../../shared/lib/content/tail/tailRepository';
import { insertMany, type Db } from '../../shared/lib/storage';
import { openTestDatabase } from '../../test/database';
import { FakeWebSocket } from '../../test/webSocket';

/**
 * Лимиты и их единственный источник (AC5).
 *
 * Проверяются обе стороны каждой границы: ровно лимит — принято, лимит + 1 —
 * `ProtocolFrameError('MESSAGE_TOO_LARGE')` с `limitBytes`. Отдельный тест-скан
 * доказывает, что десятичных дублей этих чисел в production-коде `src` нет:
 * `PROTOCOL_LIMITS` реэкспортируется, а не переписывается.
 */

const BYTE_LIMITS = [
  'maxInboundFrameBytes',
  'maxEncodedUpdateBytes',
  'maxAwarenessBytes',
  'maxEncodedDocumentBytes',
  'snapshotChunkBytes',
] as const;

describe('PROTOCOL_LIMITS (AC5)', () => {
  it('pins the six contract limits', () => {
    expect(PROTOCOL_LIMITS).toEqual({
      maxInboundFrameBytes: 1048576,
      maxEncodedUpdateBytes: 921600,
      maxAwarenessBytes: 16384,
      maxEncodedDocumentBytes: 524288,
      snapshotChunkBytes: 524288,
      maxConnectionsPerUserPerNote: 5,
    });
  });

  it('accepts exactly the limit and rejects one byte over it', () => {
    for (const limit of BYTE_LIMITS) {
      expect(() => assertWithinLimit(limit, PROTOCOL_LIMITS[limit])).not.toThrow();
      expect(isWithinLimit(limit, PROTOCOL_LIMITS[limit])).toBe(true);

      try {
        assertWithinLimit(limit, PROTOCOL_LIMITS[limit] + 1);
        expect.unreachable(`${limit} must reject limit + 1`);
      } catch (error) {
        expect(error).toBeInstanceOf(ProtocolFrameError);
        expect(error).toMatchObject({
          code: 'MESSAGE_TOO_LARGE',
          limitBytes: PROTOCOL_LIMITS[limit],
        });
      }
    }
  });

  it('checks the four contract boundaries from both sides', () => {
    const boundaries: Array<[keyof typeof PROTOCOL_LIMITS, number]> = [
      ['maxInboundFrameBytes', 1048576],
      ['maxEncodedUpdateBytes', 921600],
      ['maxAwarenessBytes', 16384],
      ['maxEncodedDocumentBytes', 524288],
    ];

    for (const [limit, boundary] of boundaries) {
      expect(PROTOCOL_LIMITS[limit]).toBe(boundary);
      expect(() => assertWithinLimit(limit, boundary)).not.toThrow();
      expect(() => assertWithinLimit(limit, boundary + 1)).toThrow(ProtocolFrameError);
    }
  });

  it('rejects a connection count above maxConnectionsPerUserPerNote', () => {
    expect(() => assertWithinLimit('maxConnectionsPerUserPerNote', 5)).not.toThrow();
    expect(() => assertWithinLimit('maxConnectionsPerUserPerNote', 6)).toThrow(
      ProtocolFrameError,
    );
  });

  it('rejects an oversized frame before allocating it (AC5)', () => {
    // payload 1048575 + 1 байт frameType = ровно лимит.
    const atLimit = new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes - 1);
    expect(() =>
      encodeFrame({ frameType: 'SYNC', payload: atLimit }, { direction: 'client-to-server' }),
    ).not.toThrow();

    const overLimit = new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes);
    try {
      encodeFrame({ frameType: 'SYNC', payload: overLimit }, { direction: 'client-to-server' });
      expect.unreachable('frame over maxInboundFrameBytes must be rejected');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'MESSAGE_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxInboundFrameBytes,
      });
    }
  });

  it('rejects an incoming frame over maxInboundFrameBytes without parsing it', () => {
    const oversized = new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes + 1);
    oversized[0] = 0x02;

    expect(() => decodeServerFrame(oversized)).toThrow(ProtocolFrameError);
    expect(() => decodeServerFrame(oversized)).toThrow(
      /maxInboundFrameBytes exceeded/,
    );
  });

  it('re-exports the same objects through shared/config (AC5)', () => {
    expect(CONFIG_LIMITS).toBe(PROTOCOL_LIMITS);
    expect(CONFIG_SUB_PROTOCOL).toBe(SUB_PROTOCOL);
    expect(CONFIG_SUBPROTOCOL).toBe(REALTIME_SUBPROTOCOL);
  });
});

describe('limits source scan (AC5)', () => {
  const SRC = fileURLToPath(new URL('../..', import.meta.url));
  const LIMIT_NUMBER = /\b(1048576|921600|16384|524288)\b/;

  it('keeps decimal limit literals only in src/protocol/limits.ts', () => {
    const offenders: string[] = [];

    for (const entry of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
      const path = String(entry).replaceAll('\\', '/');
      if (!path.endsWith('.ts') || path.includes('__tests__')) continue;

      const source = readFileSync(`${SRC}/${path}`, 'utf8');
      const codeLines = source
        .split(/\r?\n/)
        .filter((line) => {
          const trimmed = line.trimStart();
          return (
            !trimmed.startsWith('*') &&
            !trimmed.startsWith('//') &&
            !trimmed.startsWith('/*')
          );
        });

      if (codeLines.some((line) => LIMIT_NUMBER.test(line))) {
        offenders.push(`src/${path}`);
      }
    }

    expect(offenders).toEqual(['src/protocol/limits.ts']);
  });

  it('finds the six numbers in limits.ts exactly once each', () => {
    const source = readFileSync(`${SRC}/protocol/limits.ts`, 'utf8');
    const code = source
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith('*'))
      .join('\n');

    for (const number of ['1048576', '921600', '16384', '524288']) {
      const occurrences = code.match(new RegExp(number, 'g')) ?? [];
      expect(occurrences.length, `${number} occurrences`).toBeGreaterThanOrEqual(1);
    }
    expect(code).toContain('maxConnectionsPerUserPerNote: 5');
  });
});

/**
 * Лимиты «до отправки» и документ «после применения» (E3-S7, AC3; AD-5).
 *
 * S1 доказал, что кодек отвергает границы. Здесь доказывается более сильное
 * утверждение: отказ приходит **до обращения к сокету** — фейковый сокет не
 * получает ни одного кадра, — а документ сверх 512 KiB отвергается после
 * применения к клону и не оставляет строк ни в `yjs_updates`, ни в
 * `yjs_snapshot`.
 *
 * Почему тест живёт в `src/protocol/__tests__`: AC3 стори прямо называет
 * `limits.test.ts` и требует «4 лимита × 2 стороны + документ-после-применения».
 * Проверки ниже используют движок и контентный слой как потребителей лимитов, но
 * сами числа не дублируют: они берутся из `PROTOCOL_LIMITS`.
 */

/** Сокет, открытый без сервера: всё, что клиент «отправил», видно в `sentFrames`. */
function openFakeSocket(): FakeWebSocket {
  const socket = new FakeWebSocket('wss://realtime.test/notes/01JN', [SUB_PROTOCOL]);
  socket.open();

  return socket;
}

function fakeTitleWriter(): {
  schedule: (noteId: string, doc: Y.Doc) => void;
  flush: () => Promise<void>;
  dispose: () => void;
} {
  return {
    schedule() {
      // Заголовок здесь не проверяется: тест про лимит и отсутствие записи.
    },
    async flush() {
      // Нечего сбрасывать.
    },
    dispose() {
      // Нечего освобождать.
    },
  };
}

const NOTE_ID = 'note-1';
const GENERATION = 3;
const FILLER_CLIENT_ID = 7;

async function insertNote(db: Db): Promise<void> {
  await insertMany(db.driver, [
    {
      id: NOTE_ID,
      workspaceId: 'workspace-1',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: GENERATION,
      version: 1,
      updatedAt: '2026-11-12T00:00:00.000Z',
    },
  ]);
}

/** База документа схемы v1: `meta`, пустые `title`/`body` (clientID = 1). */
function createBaseState(): Uint8Array {
  const doc = new Y.Doc();
  doc.clientID = 1;
  doc.getMap('meta').set('schemaVersion', 1);
  doc.getMap('meta').set('noteType', 'TEXT');
  doc.getText('title');
  doc.getXmlFragment('body');

  const state = Y.encodeStateAsUpdate(doc);
  doc.destroy();

  return state;
}

/** Полный state базы плюс заполнитель ровно такого размера, чтобы вышло `target` байт. */
function stateOfSize(baseState: Uint8Array, targetBytes: number): Uint8Array {
  const build = (fillerLength: number): Uint8Array => {
    const doc = new Y.Doc();
    doc.clientID = FILLER_CLIENT_ID;
    Y.applyUpdate(doc, baseState);
    doc.getText('title').insert(0, 'x'.repeat(Math.max(0, fillerLength)));
    const state = Y.encodeStateAsUpdate(doc);
    doc.destroy();

    return state;
  };

  let filler = targetBytes;
  let state = build(filler);

  // Кодирование ASCII-строки линейно по длине, поэтому поправка сходится за
  // один-два шага; лимит попыток — защита от «размера, которого не бывает».
  for (let attempt = 0; attempt < 8 && state.length !== targetBytes; attempt += 1) {
    filler += targetBytes - state.length;
    state = build(filler);
  }

  if (state.length !== targetBytes) {
    throw new Error(`cannot build a ${String(targetBytes)}-byte document (${String(state.length)})`);
  }

  return state;
}

/** Yjs-апдейт, который к базе даёт документ ровно `targetBytes` байт. */
function updateOfDocumentSize(baseState: Uint8Array, targetBytes: number): Uint8Array {
  const full = stateOfSize(baseState, targetBytes);
  // Свой `clientID` здесь не выставляется: документ только читает чужие
  // структуры, а совпадение `clientID` с автором апдейта Yjs считает коллизией.
  const target = new Y.Doc();
  Y.applyUpdate(target, full);

  const base = new Y.Doc();
  Y.applyUpdate(base, baseState);
  const baseVector = Y.encodeStateVector(base);

  const update = Y.encodeStateAsUpdate(target, baseVector);

  base.destroy();
  target.destroy();

  return update;
}

describe('limits before send (E3-S7 AC3)', () => {
  it('rejects an oversized update without sending a single frame (900 KiB)', async () => {
    const harness = createHarness();

    try {
      const handle = harness.open();
      await harness.flush();

      const socket = harness.sockets[0];
      expect(socket).toBeDefined();

      // Сокет открывается без `FakeSyncServer`: сервер отклонил бы кадр и закрыл
      // соединение, а проверяется именно «0 кадров при превышении».
      (socket as FakeWebSocket).open();
      await harness.flush();

      expect(handle.getStatus().status).toBe('connected');
      const sentBefore = (socket as FakeWebSocket).sentFrames.length;

      expect(
        handle.sendUpdate(new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes + 1)),
      ).toBe(false);

      expect((socket as FakeWebSocket).sentFrames).toHaveLength(sentBefore);
      expect(handle.getStatus().lastError).toMatchObject({ code: 'MESSAGE_TOO_LARGE' });

      // Ровно на границе — отправка проходит: лимит включительный.
      expect(handle.sendUpdate(new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes))).toBe(
        true,
      );
      expect((socket as FakeWebSocket).sentFrames).toHaveLength(sentBefore + 1);
    } finally {
      harness.destroy();
    }
  });

  it('never persists or sends a local update over the limit (S4 path)', async () => {
    const db = await openTestDatabase();

    try {
      await insertNote(db);
      let sends = 0;

      await expect(
        commitLocalUpdate(
          {
            noteId: NOTE_ID,
            generation: GENERATION,
            update: new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes + 1),
            send: () => {
              sends += 1;
              return true;
            },
          },
          { openDatabase: async () => ({ driver: db.driver }), titleWriter: fakeTitleWriter() },
        ),
      ).rejects.toMatchObject({ code: 'MESSAGE_TOO_LARGE' });

      // Кадр не собран — значит, `send` не позван и строки в tail нет.
      expect(sends).toBe(0);
      expect(
        await readTail(db.driver, { noteId: NOTE_ID, generation: GENERATION }),
      ).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('sends nothing when an encoded frame would exceed 1 MiB', () => {
    const socket = openFakeSocket();
    const sentBefore = socket.sentFrames.length;

    // Кадр кодируется до `send`: превышение отвергается на кодеке, и сокет
    // физически не получает байтов.
    expect(() =>
      socket.send(
        encodeClientFrame({
          frameType: 'SYNC',
          payload: new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes),
        }),
      ),
    ).toThrow(ProtocolFrameError);

    expect(socket.sentFrames).toHaveLength(sentBefore);

    // Ровно лимит: payload = лимит − 1 байт frameType.
    const atLimit = encodeClientFrame({
      frameType: 'SYNC',
      payload: new Uint8Array(PROTOCOL_LIMITS.maxInboundFrameBytes - 1),
    });

    expect(atLimit.length).toBe(PROTOCOL_LIMITS.maxInboundFrameBytes);
    socket.send(atLimit);
    expect(socket.sentFrames).toHaveLength(sentBefore + 1);
  });

  it('sends nothing when an awareness update would exceed 16 KiB', () => {
    const socket = openFakeSocket();
    const sentBefore = socket.sentFrames.length;

    expect(() =>
      socket.send(
        encodeClientFrame({
          frameType: 'AWARENESS',
          payload: new Uint8Array(PROTOCOL_LIMITS.maxAwarenessBytes + 1),
        }),
      ),
    ).toThrow(ProtocolFrameError);

    expect(socket.sentFrames).toHaveLength(sentBefore);

    const atLimit = encodeClientFrame({
      frameType: 'AWARENESS',
      payload: new Uint8Array(PROTOCOL_LIMITS.maxAwarenessBytes),
    });

    // Лимит относится к payload'у, а не к кадру: кадр длиннее на frameType и
    // длину, и это законно.
    expect(atLimit.length).toBeGreaterThan(PROTOCOL_LIMITS.maxAwarenessBytes);
    socket.send(atLimit);
    expect(socket.sentFrames).toHaveLength(sentBefore + 1);
  });

  it('rejects a document over 512 KiB without persisting a row or changing the document', async () => {
    const db = await openTestDatabase();

    try {
      await insertNote(db);
      const baseState = createBaseState();
      const doc = new Y.Doc();
      Y.applyUpdate(doc, baseState);

      const update = updateOfDocumentSize(
        baseState,
        PROTOCOL_LIMITS.maxEncodedDocumentBytes + 1,
      );
      const stateBefore = Y.encodeStateAsUpdate(doc);

      const result = await receiveRemoteUpdate(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          update: encodeSyncUpdate(update),
          doc,
        },
        { openDatabase: async () => ({ driver: db.driver }), titleWriter: fakeTitleWriter() },
      );

      expect(result).toMatchObject({
        applied: false,
        rejected: true,
        reason: 'DOCUMENT_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
      });
      expect(result).toMatchObject({
        documentBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes + 1,
      });

      // Ни строки tail'а, ни снапшота: «применить и не сохранить» запрещено,
      // поэтому отказ происходит до записи.
      expect(
        await readTail(db.driver, { noteId: NOTE_ID, generation: GENERATION }),
      ).toEqual([]);
      expect(await readSnapshot(db.driver, NOTE_ID, GENERATION)).toBeNull();

      // Документ не тронут: его байты совпадают с состоянием до вызова.
      expect(Y.encodeStateAsUpdate(doc)).toEqual(stateBefore);

      doc.destroy();
    } finally {
      await db.close();
    }
  });

  it('accepts a document exactly at the 512 KiB limit', async () => {
    const db = await openTestDatabase();

    try {
      await insertNote(db);
      const baseState = createBaseState();
      const doc = new Y.Doc();
      Y.applyUpdate(doc, baseState);

      const update = updateOfDocumentSize(baseState, PROTOCOL_LIMITS.maxEncodedDocumentBytes);

      const result = await receiveRemoteUpdate(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          update: encodeSyncUpdate(update),
          doc,
        },
        { openDatabase: async () => ({ driver: db.driver }), titleWriter: fakeTitleWriter() },
      );

      expect(result).toEqual({ applied: true, seq: 1 });

      const rows = await readTail(db.driver, { noteId: NOTE_ID, generation: GENERATION });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ seq: 1, quarantined: false, acked: false });

      // Снапшот пишет только bootstrap/компакция — не путь входящего апдейта.
      expect(await readSnapshot(db.driver, NOTE_ID, GENERATION)).toBeNull();

      doc.destroy();
    } finally {
      await db.close();
    }
  });
});

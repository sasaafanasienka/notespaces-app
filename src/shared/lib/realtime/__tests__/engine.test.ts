import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { ApiError } from '../../../api';
import { CLOSE_CODES } from '../../../../protocol/closeCodes';
import {
  decodeClientFrame,
  encodeServerFrame,
} from '../../../../protocol/frames';
import { decodePing } from '../../../../protocol/ping';
import {
  SYNC_MESSAGE_TYPE,
  encodeSyncUpdate,
  readSyncMessageType,
} from '../../../../protocol/sync';
import { SUB_PROTOCOL } from '../../../../protocol/frames';
import { FakeWebSocket } from '../../../../test/webSocket';
import {
  getRealtimeStatus,
  realtimeSocketsCount,
  subscribeRealtimeStatus,
  type RealtimeHandle,
  type RealtimeStatus,
} from '..';
import {
  FakeTickets,
  TEST_NOTE_ID,
  TEST_USER_ID,
  createHarness,
  type Harness,
  type HarnessOptions,
} from './harness';

/**
 * Движок на фейковом сокете и фейковом сервере (AC2–AC10).
 *
 * Каждый случай закрытия — отдельный тест с числами: сколько сокетов осталось,
 * сколько тикетов запрошено, какой статус увидел подписчик. Именно числа
 * доказывают «ровно один повтор» и «не переподключаться», а не факт вызова
 * функции.
 */

let harness: Harness | null = null;

afterEach(() => {
  harness?.destroy();
  harness = null;
});

/** Кадр `SYNC` с одним Yjs-апдейтом в направлении server-to-client. */
function serverUpdateFrame(update: Uint8Array): Uint8Array {
  return encodeServerFrame({ frameType: 'SYNC', payload: encodeSyncUpdate(update) });
}

interface ConnectedHarness {
  readonly h: Harness;
  readonly handle: RealtimeHandle;
  readonly tickets: FakeTickets;
}

/** Стенд с открытым и уже подключённым сокетом. */
async function connected(options: HarnessOptions = {}): Promise<ConnectedHarness> {
  const tickets = new FakeTickets();
  const h = createHarness({ ticketProvider: tickets, ...options });
  harness = h;
  const handle = await h.openAndConnect();
  return { h, handle, tickets };
}

/** Сокет последней попытки; отсутствие сокета — ошибка стенда, а не теста. */
function socketOf(h: Harness): FakeWebSocket {
  const socket = h.sockets[h.sockets.length - 1];
  if (socket === undefined) throw new Error('harness: no socket has been created yet');
  return socket;
}

function sentFramesOf(h: Harness): Uint8Array[] {
  const socket = socketOf(h);
  if (socket === null) return [];
  return socket.sentFrames.filter((frame): frame is Uint8Array => frame instanceof Uint8Array);
}

/**
 * Кадры рукопожатия и апдейтов — без собственного присутствия (E10-S2, AC1).
 *
 * Публикация присутствия добавляет в сокет ровно один `AWARENESS`-кадр после
 * `sync-step-1`. Там, где проверяется «в сокет ушёл один sync-step-1», кадр
 * присутствия не должен попадать в счёт: иначе счёт перестал бы доказывать
 * «шаг рукопожатия один» и стал бы «шаг плюс маркер». Само присутствие
 * проверяется отдельным тестом и на этом же стенде.
 */
function handshakeFrames(frames: readonly Uint8Array[]): Uint8Array[] {
  return frames.filter((frame) => decodeClientFrame(frame).frameType !== 'AWARENESS');
}

describe('realtime engine: connect and handshake (AC2, AC3)', () => {
  it('opens with the contract subprotocol, arraybuffer and step-1 first', async () => {
    const h = createHarness();
    harness = h;

    const handle = h.open();
    await h.flush();

    const socket = h.sockets[0];
    expect(socket).toBeDefined();
    expect(socket?.protocol).toBe(SUB_PROTOCOL);
    expect(socket?.binaryType).toBe('arraybuffer');
    // URL из S2: ровно один query-параметр `ticket`, без base64 и без сессии.
    const url = new URL(socket?.url ?? '');
    expect(url.searchParams.getAll('ticket')).toHaveLength(1);
    // До `open` в сокет не уходит ни байта.
    expect(socket?.sentFrames).toHaveLength(0);

    h.connectLast();
    await h.flush();

    const frames = handshakeFrames(sentFramesOf(h));
    expect(frames).toHaveLength(1);

    const first = decodeClientFrame(frames[0]);
    expect(first.frameType).toBe('SYNC');
    if (first.frameType === 'SYNC') {
      expect(readSyncMessageType(first.payload)).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_1);
    }

    // `connected` — только после отправленного step-1.
    expect(handle.getStatus().status).toBe('connected');
    expect(handle.generation).toBe(1);
    expect(handle.epoch).toBe(0);
  });

  it('sends sync-step-1 from the current state vector on every upgrade', async () => {
    const h = createHarness();
    harness = h;

    h.stateVector.value = new Uint8Array([0]);
    const handle = h.open();
    await h.flush();
    h.connectLast();
    await h.flush();
    expect(handle.getStatus().status).toBe('connected');

    const firstFrames = handshakeFrames(sentFramesOf(h));
    expect(firstFrames).toHaveLength(1);

    // Разрыв и повторный upgrade: вектор берётся у порта заново.
    h.stateVector.value = new Uint8Array([1, 2, 3]);
    h.server.close(socketOf(h), CLOSE_CODES.INTERNAL_ERROR);
    await h.flush();
    h.timers.runNext();
    await h.flush();
    h.connectLast();
    await h.flush();

    expect(h.sockets).toHaveLength(2);
    const secondSocket = h.sockets[1];
    const secondFrames = handshakeFrames(
      (secondSocket?.sentFrames ?? []).filter(
        (frame): frame is Uint8Array => frame instanceof Uint8Array,
      ),
    );
    expect(secondFrames).toHaveLength(1);

    const second = decodeClientFrame(secondFrames[0] as Uint8Array);
    expect(second.frameType).toBe('SYNC');
    if (second.frameType === 'SYNC') {
      expect(readSyncMessageType(second.payload)).toBe(SYNC_MESSAGE_TYPE.SYNC_STEP_1);
      // Новый state vector (три байта) виден в длине сообщения.
      expect(second.payload.length).toBeGreaterThan(
        (decodeClientFrame(firstFrames[0] as Uint8Array) as { payload: Uint8Array }).payload.length,
      );
    }
    expect(handle.getStatus().status).toBe('connected');
  });

  it('delivers a sync-step-2 frame to onUpdate exactly once', async () => {
    const { h } = await connected();

    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]?.kind).toBe('sync-step-2');
    expect(h.updates[0]?.generation).toBe(1);
  });

  it('delivers an incremental sync update once per frame', async () => {
    const { h, handle } = await connected();
    const socket = socketOf(h);

    const update = new Uint8Array([9, 8, 7]);
    const frame = serverUpdateFrame(update);

    socket?.receive(frame);
    await h.flush();
    expect(h.updates).toHaveLength(2);
    expect(h.updates[1]).toMatchObject({ kind: 'update', generation: 1 });
    expect(h.updates[1]?.bytes).toEqual(encodeSyncUpdate(update));

    socket?.receive(frame);
    await h.flush();
    expect(h.updates).toHaveLength(3);

    expect(handle.getStatus().status).toBe('connected');
  });

  it('passes a durable state vector to its port with the ticket generation', async () => {
    const tickets = new FakeTickets();
    tickets.generation = 7;
    const h = createHarness({ ticketProvider: tickets });
    harness = h;

    await h.openAndConnect();
    const socket = socketOf(h);

    h.server.sendDurableStateVector(socket ?? undefined);
    await h.flush();

    expect(h.durable).toHaveLength(1);
    expect(h.durable[0]?.generation).toBe(7);
    expect(h.durable[0]?.bytes).toEqual(Y.encodeStateVector(h.server.doc));
  });

  it('records an unexpected server sync-step-1 and stays connected (no reply)', async () => {
    const { h, handle } = await connected({ serverSyncStep1: true });
    const socket = socketOf(h);

    // Сервер прислал свой step-1: кадр проигнорирован, ответа нет.
    const step1 = Y.encodeStateVector(h.server.doc);
    expect(step1).toBeDefined();

    expect(h.updates).toHaveLength(1);
    expect(handle.getStatus().status).toBe('connected');
    expect(handle.getStatus().lastError?.code).toBe('UNEXPECTED_SYNC_STEP_1');
    // Единственный кадр рукопожатия в сокет — наш собственный step-1.
    expect(handshakeFrames(sentFramesOf(h))).toHaveLength(1);
    expect(socket?.sentFrames).toBeDefined();
  });

  it('ignores a text frame: text is not part of the binary contract', async () => {
    const { h, handle } = await connected();
    const before = h.updates.length;

    socketOf(h).receive('{"not":"a frame"}');
    await h.flush();

    expect(h.updates).toHaveLength(before);
    expect(handle.getStatus().status).toBe('connected');
  });

  it('treats a malformed inbound frame as a typed diagnostic, not a crash', async () => {
    const { h, handle } = await connected();
    const socket = socketOf(h);

    socket?.receive(new Uint8Array([0x7f, 0x01, 0x00]));
    await h.flush();

    expect(handle.getStatus().status).toBe('connected');
    expect(handle.getStatus().lastError?.code).toBe('BAD_FRAME');
  });
});

describe('realtime engine: ping/pong (AC4)', () => {
  it('sends PING after the interval and clears the timeout on PONG', async () => {
    const { h, handle } = await connected();

    h.timers.runDelay(25_000);
    const frames = sentFramesOf(h);
    const last = frames[frames.length - 1];
    expect(last).toBeDefined();

    const ping = decodePing(last as Uint8Array);
    expect(ping).toHaveLength(8);

    // Сервер отвечает PONG теми же байтами (autoPong по умолчанию включён).
    await h.flush();
    // Остался только интервал: таймаут снят.
    expect(h.timers.delays).toEqual([25_000]);
    expect(handle.getStatus().status).toBe('connected');
  });

  it('closes with ping-timeout and reconnects with a new ticket', async () => {
    const tickets = new FakeTickets();
    const h = createHarness({ ticketProvider: tickets, autoPong: false });
    harness = h;

    const handle = await h.openAndConnect();
    const firstSocket = socketOf(h);

    h.timers.runDelay(25_000);
    h.timers.runDelay(10_000);
    await h.flush();

    expect(firstSocket?.closeCalls).toEqual([{ code: 1000, reason: 'ping-timeout' }]);
    expect(handle.getStatus()).toMatchObject({
      status: 'reconnecting',
      attempt: 1,
      nextDelayMs: 250,
    });

    h.timers.runNext();
    await h.flush();
    h.connectLast();
    await h.flush();

    expect(tickets.calls).toBe(2);
    expect(h.sockets).toHaveLength(2);
    expect(handle.getStatus()).toMatchObject({ status: 'connected', attempt: 0 });
  });
});

describe('realtime engine: ERROR frames (AC5)', () => {
  it('keeps a non-fatal error as lastError and the connection alive', async () => {
    const { h, handle } = await connected();
    const socket = socketOf(h);

    h.server.sendError(socket ?? undefined, {
      code: 'BAD_FRAME',
      message: 'bad frame from client',
      fatal: false,
    });
    await h.flush();

    expect(handle.getStatus().status).toBe('connected');
    expect(handle.getStatus().lastError).toMatchObject({
      code: 'BAD_FRAME',
      message: 'bad frame from client',
      fatal: false,
      defect: null,
    });
    expect(h.sockets).toHaveLength(1);
  });

  it('goes read-only on NOTE_GENERATION_STALE without reconnecting', async () => {
    const { h, handle, tickets } = await connected();
    const socket = socketOf(h);

    h.server.sendError(socket ?? undefined, {
      code: 'NOTE_GENERATION_STALE',
      message: 'stale generation',
      fatal: false,
    });
    await h.flush();

    expect(handle.getStatus().status).toBe('read-only');
    expect(handle.getStatus().lastError?.code).toBe('NOTE_GENERATION_STALE');
    expect(realtimeSocketsCount()).toBe(0);
    expect(h.timers.size).toBe(0);
    expect(tickets.calls).toBe(1);
  });

  it('triggers the AD-32 barrier on ACCESS_REVOKED', async () => {
    const { h, handle, tickets } = await connected();
    const socket = socketOf(h);

    h.server.sendError(socket ?? undefined, {
      code: 'ACCESS_REVOKED',
      message: 'access revoked',
      fatal: true,
    });
    await h.flush();

    expect(h.accessRevoked.count).toBe(1);
    expect(handle.getStatus().status).toBe('read-only');
    expect(handle.getStatus().lastError?.code).toBe('ACCESS_REVOKED');
    expect(realtimeSocketsCount()).toBe(0);
    expect(h.timers.size).toBe(0);
    expect(tickets.calls).toBe(1);

    // Повторный open не воскрешает сокет.
    h.open();
    await h.flush();
    expect(h.sockets).toHaveLength(1);
    expect(tickets.calls).toBe(1);
  });

  it('stops and reports deletion on NOTE_DELETED', async () => {
    const { h, handle } = await connected();
    const socket = socketOf(h);

    h.server.sendError(socket ?? undefined, {
      code: 'NOTE_DELETED',
      message: 'note deleted',
      fatal: true,
    });
    await h.flush();

    expect(h.noteDeleted.count).toBe(1);
    expect(handle.getStatus().status).toBe('offline');
    expect(realtimeSocketsCount()).toBe(0);
  });

  it('keeps an unknown ERROR code as UNSUPPORTED and continues', async () => {
    const { h, handle } = await connected();
    const socket = socketOf(h);

    socket?.receive(
      encodeServerFrame({
        frameType: 'ERROR',
        // Расширение контракта из будущего: клиент не подменяет код известным.
        error: { code: 'SOMETHING_NEW', message: 'future error', fatal: false },
      } as unknown as Parameters<typeof encodeServerFrame>[0]),
    );
    await h.flush();

    expect(handle.getStatus().lastError).toMatchObject({
      code: 'UNSUPPORTED',
      message: 'future error',
      fatal: false,
    });
    expect(handle.getStatus().status).toBe('connected');
  });

  it('stops on a fatal error that is not about the session', async () => {
    const { h, handle } = await connected();
    const socket = socketOf(h);

    h.server.sendError(socket ?? undefined, {
      code: 'INTERNAL_ERROR',
      message: 'actor fell over',
      fatal: true,
    });
    await h.flush();

    expect(handle.getStatus().status).toBe('offline');
    expect(handle.getStatus().lastError).toMatchObject({ code: 'INTERNAL_ERROR', fatal: true });
    expect(realtimeSocketsCount()).toBe(0);
    expect(h.timers.size).toBe(0);
  });

  it('keeps the frame defect when the server reports it in ERROR before closing', async () => {
    const { h, handle } = await connected();

    h.server.sendError(socketOf(h), {
      code: 'MESSAGE_TOO_LARGE',
      message: 'frame is bigger than the limit',
      fatal: true,
    });
    await h.flush();

    expect(handle.getStatus().status).toBe('offline');
    expect(handle.getStatus().lastError).toMatchObject({
      code: 'MESSAGE_TOO_LARGE',
      defect: 'frame-too-large',
      fatal: true,
    });
    expect(realtimeSocketsCount()).toBe(0);
  });
});

describe('realtime engine: close code table (AC6)', () => {
  it('1000 reconnects with backoff and a new ticket', async () => {
    const { h, handle, tickets } = await connected();
    h.server.close(socketOf(h), CLOSE_CODES.NORMAL);
    await h.flush();

    expect(handle.getStatus()).toMatchObject({
      status: 'reconnecting',
      attempt: 1,
      nextDelayMs: 250,
    });
    expect(realtimeSocketsCount()).toBe(0);

    h.timers.runNext();
    await h.flush();
    h.connectLast();
    await h.flush();

    expect(tickets.calls).toBe(2);
    expect(tickets.noteIds).toEqual([TEST_NOTE_ID, TEST_NOTE_ID]);
    expect(handle.getStatus()).toMatchObject({ status: 'connected', attempt: 0 });
  });

  it('1002 stops with the malformed-frame defect and no retry', async () => {
    const { h, handle, tickets } = await connected();
    h.server.close(socketOf(h), CLOSE_CODES.PROTOCOL_ERROR);
    await h.flush();

    expect(handle.getStatus()).toMatchObject({ status: 'offline', attempt: 0, nextDelayMs: null });
    expect(handle.getStatus().lastError).toMatchObject({
      code: 'BAD_FRAME',
      defect: 'malformed-frame',
      fatal: true,
    });
    expect(realtimeSocketsCount()).toBe(0);
    expect(h.timers.size).toBe(0);
    expect(tickets.calls).toBe(1);
  });

  it('1009 stops with the frame-too-large defect and no retry', async () => {
    const { h, handle, tickets } = await connected();
    h.server.close(socketOf(h), CLOSE_CODES.MESSAGE_TOO_BIG);
    await h.flush();

    expect(handle.getStatus().status).toBe('offline');
    expect(handle.getStatus().lastError).toMatchObject({
      code: 'MESSAGE_TOO_LARGE',
      defect: 'frame-too-large',
    });
    expect(realtimeSocketsCount()).toBe(0);
    expect(tickets.calls).toBe(1);
  });

  it('1008 + ACCESS_REVOKED applies the barrier', async () => {
    const { h, handle, tickets } = await connected();
    h.server.close(socketOf(h), CLOSE_CODES.POLICY_VIOLATION, 'ACCESS_REVOKED');
    await h.flush();

    expect(h.accessRevoked.count).toBe(1);
    expect(handle.getStatus().status).toBe('read-only');
    expect(tickets.calls).toBe(1);
    expect(h.timers.size).toBe(0);
  });

  it('1008 + NOTE_DELETED stops with the deletion notice', async () => {
    const { h, handle } = await connected();
    h.server.close(socketOf(h), CLOSE_CODES.POLICY_VIOLATION, 'NOTE_DELETED');
    await h.flush();

    expect(h.noteDeleted.count).toBe(1);
    expect(handle.getStatus().status).toBe('offline');
  });

  it('1008 + an expired ticket retries exactly once with a new ticket', async () => {
    const { h, handle, tickets } = await connected();

    h.server.close(socketOf(h), CLOSE_CODES.POLICY_VIOLATION, 'UNAUTHORIZED');
    await h.flush();
    expect(handle.getStatus()).toMatchObject({ status: 'reconnecting', attempt: 1 });

    h.timers.runNext();
    await h.flush();
    h.connectLast();
    await h.flush();
    expect(tickets.calls).toBe(2);
    expect(handle.getStatus().status).toBe('connected');

    // Второй такой же код — стоп, третьего тикета нет.
    h.server.close(socketOf(h), CLOSE_CODES.POLICY_VIOLATION, 'UNAUTHORIZED');
    await h.flush();

    expect(handle.getStatus().status).toBe('offline');
    expect(handle.getStatus().lastError?.code).toBe('UNAUTHORIZED');
    expect(tickets.calls).toBe(2);
    expect(h.timers.size).toBe(0);
  });

  it('1011 and 1013 reconnect with backoff', async () => {
    const { h, handle } = await connected();

    h.server.close(socketOf(h), CLOSE_CODES.INTERNAL_ERROR);
    await h.flush();
    expect(handle.getStatus().nextDelayMs).toBe(250);

    h.timers.runNext();
    await h.flush();
    h.server.close(socketOf(h), CLOSE_CODES.TRY_AGAIN_LATER);
    await h.flush();
    // Попытка не сброшена: вторая задержка больше первой.
    expect(handle.getStatus()).toMatchObject({ status: 'reconnecting', attempt: 2, nextDelayMs: 500 });
  });

  it('4001 retries exactly once with a new ticket, then stops', async () => {
    const { h, handle, tickets } = await connected();

    h.server.close(socketOf(h), CLOSE_CODES.TICKET_ALREADY_CONSUMED);
    await h.flush();
    expect(handle.getStatus().status).toBe('reconnecting');

    h.timers.runNext();
    await h.flush();
    h.connectLast();
    await h.flush();
    expect(tickets.calls).toBe(2);
    expect(handle.getStatus().status).toBe('connected');

    h.server.close(socketOf(h), CLOSE_CODES.TICKET_ALREADY_CONSUMED);
    await h.flush();

    expect(handle.getStatus()).toMatchObject({ status: 'offline', attempt: 0 });
    expect(handle.getStatus().lastError?.code).toBe('TICKET_ALREADY_CONSUMED');
    expect(tickets.calls).toBe(2);
    expect(h.timers.size).toBe(0);
  });

  it('4002 goes read-only with no reconnect', async () => {
    const { h, handle, tickets } = await connected();
    h.server.close(socketOf(h), CLOSE_CODES.SCHEMA_VERSION_UNSUPPORTED);
    await h.flush();

    expect(handle.getStatus()).toMatchObject({ status: 'read-only', attempt: 0, nextDelayMs: null });
    expect(handle.getStatus().lastError?.code).toBe('SCHEMA_VERSION_UNSUPPORTED');
    expect(tickets.calls).toBe(1);
    expect(h.timers.size).toBe(0);
  });

  it('an unknown close code stops with UNKNOWN_CLOSE_CODE', async () => {
    for (const code of [4000, 4999]) {
      const { h, handle, tickets } = await connected();
      h.server.close(socketOf(h), code);
      await h.flush();

      expect(handle.getStatus().status).toBe('offline');
      expect(handle.getStatus().lastError?.code).toBe('UNKNOWN_CLOSE_CODE');
      expect(tickets.calls).toBe(1);
      expect(h.timers.size).toBe(0);

      h.destroy();
      harness = null;
    }
  });

  it('1008 without a confirming reason is not guessed', async () => {
    const { h, handle } = await connected();
    h.server.close(socketOf(h), CLOSE_CODES.POLICY_VIOLATION, '');
    await h.flush();

    expect(handle.getStatus().status).toBe('offline');
    expect(handle.getStatus().lastError?.code).toBe('UNKNOWN_CLOSE_CODE');
    expect(h.timers.size).toBe(0);
  });
});

describe('realtime engine: backoff and tickets (AC7)', () => {
  it('asks for a new ticket on every attempt and grows the delay', async () => {
    const { h, handle, tickets } = await connected();
    const delays: number[] = [];

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      h.server.close(socketOf(h), CLOSE_CODES.INTERNAL_ERROR);
      await h.flush();
      const status = handle.getStatus();
      delays.push(status.nextDelayMs ?? -1);
      // Тикет запрашивается только когда наступает запланированная попытка.
      expect(tickets.calls).toBe(attempt);

      h.timers.runNext();
      await h.flush();
      expect(tickets.calls).toBe(attempt + 1);
      // Сокет создан, но не открыт: закрываем до upgrade — тикет всё равно новый.
    }

    expect(delays).toEqual([250, 500, 1000]);
    expect(tickets.calls).toBe(4);
    // Все тикеты разные: провайдер получил четыре отдельных запроса.
    expect(new Set(tickets.urls).size).toBe(4);
  });

  it('resets the attempt counter after open and sync-step-1', async () => {
    const { h, handle } = await connected();

    h.server.close(socketOf(h), CLOSE_CODES.INTERNAL_ERROR);
    await h.flush();
    expect(handle.getStatus().attempt).toBe(1);

    h.timers.runNext();
    await h.flush();
    h.connectLast();
    await h.flush();

    expect(handle.getStatus()).toMatchObject({ status: 'connected', attempt: 0, nextDelayMs: null });

    // Следующий разрыв снова начинает с 250 мс.
    h.server.close(socketOf(h), CLOSE_CODES.INTERNAL_ERROR);
    await h.flush();
    expect(handle.getStatus().nextDelayMs).toBe(250);
  });

  it('retries a network ticket failure by backoff, then connects', async () => {
    const tickets = new FakeTickets();
    // Сетевой отказ — единственный класс, который ретраится (S2: `kind: network`).
    tickets.queue(ApiError.network());
    const h = createHarness({ ticketProvider: tickets });
    harness = h;

    const handle = h.open();
    await h.flush();

    expect(handle.getStatus()).toMatchObject({ status: 'reconnecting', attempt: 1 });
    expect(handle.getStatus().lastError?.code).toBe('TICKET_FAILED');
    expect(h.sockets).toHaveLength(0);

    h.timers.runNext();
    await h.flush();
    h.connectLast();
    await h.flush();

    expect(tickets.calls).toBe(2);
    expect(h.sockets).toHaveLength(1);
    expect(handle.getStatus().status).toBe('connected');
  });

  it('stops on an unknown ticket failure instead of looping', async () => {
    const tickets = new FakeTickets();
    tickets.queue(new Error('unexpected provider failure'));
    const h = createHarness({ ticketProvider: tickets });
    harness = h;

    const handle = h.open();
    await h.flush();

    // Неизвестная ошибка провайдера — стоп (а не бесконечный повтор).
    expect(handle.getStatus().status).toBe('offline');
    expect(handle.getStatus().lastError).toMatchObject({ code: 'TICKET_FAILED', fatal: false });
    expect(h.sockets).toHaveLength(0);
    expect(h.timers.size).toBe(0);
  });

  it('drops a ticket response that belongs to a previous epoch', async () => {
    const tickets = new FakeTickets();
    const h = createHarness({ ticketProvider: tickets });
    harness = h;

    const handle = h.open();
    // Поколение меняется, пока тикет в пути.
    h.epoch.value = 1;
    await h.flush();

    expect(h.sockets).toHaveLength(0);
    expect(handle.getStatus().status).toBe('offline');
    expect(realtimeSocketsCount()).toBe(0);
  });
});

describe('realtime engine: AppState and session gates (AC8)', () => {
  it('closes on background without scheduling a reconnect, and reopens on active', async () => {
    const { h, handle, tickets } = await connected();

    h.appState.emit('background');
    await h.flush();

    expect(handle.getStatus()).toMatchObject({ status: 'offline', attempt: 0, nextDelayMs: null });
    expect(realtimeSocketsCount()).toBe(0);
    expect(h.timers.size).toBe(0);
    expect(tickets.calls).toBe(1);

    h.appState.emit('active');
    await h.flush();
    h.connectLast();
    await h.flush();

    expect(tickets.calls).toBe(2);
    expect(h.sockets).toHaveLength(2);
    expect(handle.getStatus().status).toBe('connected');
    // Новый upgrade — новый sync-step-1 (присутствие считается отдельно).
    expect(handshakeFrames(sentFramesOf(h))).toHaveLength(1);
  });

  it('treats inactive like background', async () => {
    const { h, handle, tickets } = await connected();

    h.appState.emit('inactive');
    await h.flush();

    expect(handle.getStatus().status).toBe('offline');
    expect(realtimeSocketsCount()).toBe(0);
    expect(tickets.calls).toBe(1);
  });

  it('does not open a socket in DEGRADED but goes read-only in REJECTED and LOGGED_OUT', async () => {
    for (const sessionState of ['DEGRADED', 'REJECTED', 'LOGGED_OUT'] as const) {
      const h = createHarness({ sessionState });
      harness = h;

      const handle = h.open();
      await h.flush();

      expect(h.sockets).toHaveLength(0);
      expect(realtimeSocketsCount()).toBe(0);

      if (sessionState === 'DEGRADED') {
        expect(handle.getStatus().status).toBe('offline');
        expect(handle.getStatus().attempt).toBe(0);
      } else {
        expect(handle.getStatus().status).toBe('read-only');
      }

      h.destroy();
      harness = null;
    }
  });

  it('closes a live socket when a repeated open reports DEGRADED or enabled: false', async () => {
    for (const overrides of [
      { sessionState: 'DEGRADED' as const },
      { enabled: false },
    ]) {
      const { h, handle, tickets } = await connected();
      expect(handle.getStatus().status).toBe('connected');

      h.open(overrides);
      await h.flush();

      expect(handle.getStatus()).toMatchObject({ status: 'offline', attempt: 0, nextDelayMs: null });
      expect(realtimeSocketsCount()).toBe(0);
      expect(h.timers.size).toBe(0);
      expect(tickets.calls).toBe(1);

      h.destroy();
      harness = null;
    }
  });

  it('goes read-only when a repeated open reports REJECTED', async () => {
    for (const sessionState of ['REJECTED', 'LOGGED_OUT'] as const) {
      const { h, handle, tickets } = await connected();

      h.open({ sessionState });
      await h.flush();

      expect(handle.getStatus().status).toBe('read-only');
      expect(realtimeSocketsCount()).toBe(0);
      expect(h.timers.size).toBe(0);
      expect(tickets.calls).toBe(1);

      h.destroy();
      harness = null;
    }
  });

  it('does not open a socket when disabled', async () => {
    const h = createHarness({ enabled: false });
    harness = h;

    const handle = h.open();
    await h.flush();

    expect(h.sockets).toHaveLength(0);
    expect(handle.getStatus().status).toBe('offline');

    // Включение через повторный open подключает сокет.
    h.open({ enabled: true });
    await h.flush();
    h.connectLast();
    await h.flush();
    expect(handle.getStatus().status).toBe('connected');
  });
});

describe('realtime engine: view-only SYNC in v2 (S1, AD-59)', () => {
  it('exposes no sendUpdate door on the handle', async () => {
    const { handle } = await connected();

    expect((handle as unknown as { sendUpdate?: unknown }).sendUpdate).toBeUndefined();
  });

  it('sends only sync-step-1 as a client SYNC frame after connect', async () => {
    const { h } = await connected();
    const sent = sentFramesOf(h);

    const syncFrames = sent
      .map((frame) => decodeClientFrame(frame))
      .filter((frame) => frame.frameType === 'SYNC');

    expect(syncFrames.length).toBeGreaterThanOrEqual(1);
    for (const frame of syncFrames) {
      expect(frame.frameType).toBe('SYNC');
      if (frame.frameType === 'SYNC') {
        // `sync-step-1` — единственный клиентский SYNC; update/step-2 как
        // запись в 2.0.0 не отправляются.
        expect(frame.payload[0]).toBe(0);
      }
    }
    // Никаких SAVE-кадров без подтверждённого права/пакета S4.
    expect(sent.map((frame) => decodeClientFrame(frame).frameType)).not.toContain('SAVE');
  });
});

describe('realtime engine: v2 lease/save frames reach ports (S3)', () => {
  it('delivers LEASE_STATE, SAVE_RESULT and SAVED_UPDATE without closing the socket', async () => {
    const h = createHarness();
    harness = h;
    const handle = h.open();
    await h.flush();
    h.connectLast();
    await h.flush();

    const socket = socketOf(h);

    socket.receive(
      encodeServerFrame({
        frameType: 'LEASE_STATE',
        observation: {
          noteId: TEST_NOTE_ID,
          state: 'FREE',
          lease: null,
          savedRevision: 1,
          noteGeneration: 1,
        },
      }),
    );
    socket.receive(
      encodeServerFrame({
        frameType: 'SAVE_RESULT',
        result: {
          requestId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
          status: 'REJECTED',
          error: { code: 'LEASE_NOT_HELD', fatal: false },
        },
      }),
    );
    socket.receive(
      encodeServerFrame({
        frameType: 'SAVED_UPDATE',
        saved: {
          noteId: TEST_NOTE_ID,
          savedRevision: 2,
          update: 'AQEC',
        },
      }),
    );
    // Три кадра идут через async-цепочку сокета; 8 микрозадач одного flush
    // обрабатывают только часть очереди — дожидаемся всех.
    await h.flush();
    await h.flush();

    expect(h.leaseStates).toEqual([
      {
        noteId: TEST_NOTE_ID,
        state: 'FREE',
        lease: null,
        savedRevision: 1,
        noteGeneration: 1,
      },
    ]);
    expect(h.saveResults).toEqual([
      {
        requestId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
        status: 'REJECTED',
        error: { code: 'LEASE_NOT_HELD', fatal: false },
      },
    ]);
    expect(handle.getStatus().lastError).toBeNull();
    expect(h.savedUpdates).toEqual([
      { noteId: TEST_NOTE_ID, savedRevision: 2, update: 'AQEC' },
    ]);
    expect(handle.getStatus().status).toBe('connected');
  });

  it('a non-fatal lease error frame does not close the socket', async () => {
    const h = createHarness();
    harness = h;
    const handle = h.open();
    await h.flush();
    h.connectLast();
    await h.flush();

    socketOf(h).receive(
      encodeServerFrame({
        frameType: 'ERROR',
        error: { code: 'LEASE_NOT_HELD', message: 'lease lost', fatal: false },
      }),
    );
    await h.flush();

    expect(handle.getStatus()).toMatchObject({
      status: 'connected',
      lastError: { code: 'LEASE_NOT_HELD', fatal: false },
    });
  });
});

describe('realtime engine: status model and subscription (AC10)', () => {
  it('walks offline → connected → reconnecting → connected → read-only', async () => {
    const h = createHarness();
    harness = h;

    const seen: RealtimeStatus[] = [];
    const unsubscribe = subscribeRealtimeStatus(
      { userId: TEST_USER_ID, noteId: TEST_NOTE_ID },
      (status) => seen.push(status),
    );

    const handle = h.open();
    await h.flush();
    h.connectLast();
    await h.flush();

    h.server.close(socketOf(h), CLOSE_CODES.INTERNAL_ERROR);
    await h.flush();
    h.timers.runNext();
    await h.flush();
    h.connectLast();
    await h.flush();

    h.server.sendError(socketOf(h), {
      code: 'NOTE_GENERATION_STALE',
      message: 'stale',
      fatal: false,
    });
    await h.flush();

    expect(seen.map((status) => `${status.status}:${status.lastError?.code ?? '-'}`)).toEqual([
      'connected:-',
      // Запланированная попытка: задержка известна.
      'reconnecting:-',
      // Попытка началась: задержки ещё/уже нет, но статус тот же.
      'reconnecting:-',
      'connected:-',
      // `ERROR` не меняет статус, но меняет `lastError` — подписчик обязан
      // увидеть диагностику, поэтому это отдельное уведомление.
      'connected:NOTE_GENERATION_STALE',
      'read-only:NOTE_GENERATION_STALE',
    ]);

    expect(getRealtimeStatus({ userId: TEST_USER_ID, noteId: TEST_NOTE_ID }).status).toBe(
      'read-only',
    );

    unsubscribe();
    unsubscribe();
    expect(handle.getStatus().status).toBe('read-only');
  });

  it('shows reconnecting only while an attempt is scheduled', async () => {
    const { h, handle } = await connected();
    expect(handle.getStatus().nextDelayMs).toBeNull();

    h.server.close(socketOf(h), CLOSE_CODES.TRY_AGAIN_LATER);
    await h.flush();
    expect(handle.getStatus()).toMatchObject({ status: 'reconnecting', nextDelayMs: 250 });

    h.timers.runNext();
    await h.flush();
    h.connectLast();
    await h.flush();
    expect(handle.getStatus()).toMatchObject({ status: 'connected', nextDelayMs: null });
  });

  it('records the moment of the last error from the injected clock', async () => {
    const { h, handle } = await connected();
    h.now.value = 1_234_567;
    h.server.sendError(socketOf(h), {
      code: 'BAD_FRAME',
      message: 'bad',
      fatal: false,
    });
    await h.flush();

    expect(handle.getStatus().lastError?.atMs).toBe(1_234_567);
  });

  it('sees status updates subscribed before the engine opened the note', async () => {
    const h = createHarness();
    harness = h;

    const seen: string[] = [];
    // Подписка до openRealtime: экран подписывается раньше, чем движок готов.
    subscribeRealtimeStatus({ userId: TEST_USER_ID, noteId: TEST_NOTE_ID }, (status) =>
      seen.push(status.status),
    );

    h.open();
    await h.flush();
    h.connectLast();
    await h.flush();

    expect(seen).toContain('connected');
  });

  it('closes all sockets and clears injected timers on closeAllRealtime', async () => {
    const { closeAllRealtime, realtimeSocketsCount } = await import('..');
    const h = createHarness();
    harness = h;
    await h.openAndConnect();

    closeAllRealtime();

    expect(realtimeSocketsCount()).toBe(0);
    expect(h.timers.size).toBe(0);
  });
});

describe('realtime engine: awareness is protocol-only (E11-S8)', () => {
  it('sends no AWARENESS frame and ignores an inbound AWARENESS frame without touching ports', async () => {
    const { h, handle } = await connected();
    const socket = socketOf(h);

    // Клиент больше не публикует присутствие: в сокете только рукопожатие/SAVE.
    const types = sentFramesOf(h).map((frame) => decodeClientFrame(frame).frameType);
    expect(types).not.toContain('AWARENESS');

    const before = h.updates.length;
    socket.receive(encodeServerFrame({ frameType: 'AWARENESS', payload: new Uint8Array([1, 2, 3]) }));
    await h.flush();

    // Кадр остаётся частью протокола/кодека, но не меняет продукт.
    expect(h.updates).toHaveLength(before);
    expect(handle.getStatus().status).toBe('connected');
  });
});

describe('realtime engine: SAVE frames (E11-S4, AC2)', () => {
  const batch = {
    editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
    fence: 3,
    baseSavedRevision: 2,
    requestId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y2',
    update: 'AQEC',
  } as const;

  it('sends one SAVE frame and refuses a second package while one is in flight', async () => {
    const { h, handle } = await connected();

    expect(handle.sendSave?.(batch)).toBe(true);
    expect(handle.sendSave?.(batch)).toBe(false);

    const savedFrames = sentFramesOf(h)
      .map((frame) => decodeClientFrame(frame))
      .filter((frame) => frame.frameType === 'SAVE');

    expect(savedFrames).toEqual([{ frameType: 'SAVE', batch }]);

    socketOf(h).receive(
      encodeServerFrame({
        frameType: 'SAVE_RESULT',
        result: { requestId: batch.requestId, status: 'SAVED', savedRevision: 3 },
      }),
    );
    await h.flush();
    expect(h.saveResults).toHaveLength(1);

    expect(handle.sendSave?.(batch)).toBe(true);
  });

  it('returns false when the socket is not open', async () => {
    const h = createHarness();
    harness = h;
    const handle = h.open();
    await h.flush();

    expect(handle.sendSave?.(batch)).toBe(false);
  });
});
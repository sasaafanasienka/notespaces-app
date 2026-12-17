/**
 * `FakeSyncServer` — серверная половина обвязки над `FakeWebSocket` (AC9).
 *
 * Настоящего сервера в тестах нет: этот класс отвечает на кадры так, как обязан
 * отвечать актор заметки по контракту 1.1.0:
 *
 * - `sync-step-1` → `sync-step-2` с недостающими апдейтами, сразу за ним
 *   `sync-step-1` сервера (клиент отвечает своим step-2, как в y-websocket);
 * - `sync-step-2`/`update` → применяет апдейт к документу, ответа не шлёт;
 * - `PING` → `PONG` с теми же байтами;
 * - `AWARENESS` → запоминает update (awareness серверу для тестов не нужен,
 *   поэтому интервал `Awareness` не создаётся — держать его незачем);
 * - умеет прислать `DURABLE_STATE_VECTOR`, `ERROR` и закрыть сокет заданным
 *   кодом.
 *
 * Битый кадр сервер не игнорирует: он отвечает `ERROR` с `fatal: true` и
 * закрывает сокет (`1002` для битого кадра, `1009` для превышения лимита).
 */

import * as Y from 'yjs';

import { CLOSE_CODES } from '../protocol/closeCodes';
import { encodeDurableStateVector } from '../protocol/durableStateVector';
import { SUB_PROTOCOL, decodeFrame, encodeFrame } from '../protocol/frames';
import { encodePong } from '../protocol/ping';
import {
  ProtocolFrameError,
  type ProtocolErrorBody,
  type ProtocolErrorBodyCode,
} from '../protocol/protocolError';
import {
  SYNC_MESSAGE_TYPE,
  decodeSyncMessage,
  encodeSyncStep1,
} from '../protocol/sync';
import { FakeWebSocket, type FakeFrame } from './webSocket';

const SERVER_URL = 'wss://realtime.test/notes/01JN';

export interface FakeSyncServerOptions {
  /** Документ сервера; по умолчанию создаётся пустой и уничтожается в destroy(). */
  readonly doc?: Y.Doc;
  /** Отвечать ли на PING (по умолчанию да). */
  readonly autoPong?: boolean;
  /**
   * Слать ли свой `sync-step-1` после ответа на клиентский (по умолчанию да).
   *
   * Так ведёт себя `y-websocket`, но **не** контракт `notespaces-yjs-v1` 1.1.0:
   * актор заметки отвечает `sync-step-2` + `DURABLE_STATE_VECTOR`, а своего
   * `sync-step-1` не шлёт. Флаг позволяет realtime-движку (E3-S3) проверять
   * оба поведения: штатное (`false`) и «неожиданный step-1» (`true`).
   */
  readonly serverSyncStep1?: boolean;
}

export class FakeSyncServer {
  readonly doc: Y.Doc;
  readonly sockets: FakeWebSocket[] = [];
  readonly sentFrames: Uint8Array[] = [];
  readonly receivedAwareness: Uint8Array[] = [];
  readonly closedCodes: number[] = [];

  private readonly ownsDoc: boolean;
  private readonly autoPong: boolean;
  private readonly serverSyncStep1: boolean;

  constructor(options: FakeSyncServerOptions = {}) {
    this.doc = options.doc ?? new Y.Doc();
    this.ownsDoc = options.doc === undefined;
    this.autoPong = options.autoPong !== false;
    this.serverSyncStep1 = options.serverSyncStep1 !== false;
  }

  /** Создаёт сокет, включает серверную обработку и «открывает» соединение. */
  connect(socket: FakeWebSocket = new FakeWebSocket(SERVER_URL, [SUB_PROTOCOL])): FakeWebSocket {
    socket.onSend = (frame) => {
      this.handleClientFrame(socket, frame);
    };
    socket.onClosed = (code) => {
      this.closedCodes.push(code);
    };

    this.sockets.push(socket);
    socket.open();
    return socket;
  }

  /** Отправляет `DURABLE_STATE_VECTOR`; по умолчанию — state vector сервера. */
  sendDurableStateVector(
    socket: FakeWebSocket,
    stateVector: Uint8Array = Y.encodeStateVector(this.doc),
  ): void {
    this.send(socket, encodeDurableStateVector(stateVector));
  }

  /** Отправляет `ERROR`; `fatal: true` дополнительно закрывает сокет. */
  sendError(socket: FakeWebSocket, body: ProtocolErrorBody): void {
    this.send(
      socket,
      encodeFrame({ frameType: 'ERROR', error: body }, { direction: 'server-to-client' }),
    );

    if (body.fatal) {
      this.close(socket, closeCodeFor(body.code));
    }
  }

  close(socket: FakeWebSocket, code: number = CLOSE_CODES.NORMAL, reason = 'fake server'): void {
    socket.close(code, reason);
  }

  /** Закрывает сокеты и уничтожает документ, если сервер его создал. */
  destroy(): void {
    for (const socket of this.sockets) {
      if (socket.readyState !== FakeWebSocket.CLOSED) {
        socket.close(CLOSE_CODES.NORMAL, 'test teardown');
      }
      socket.onSend = null;
      socket.onClosed = null;
    }
    this.sockets.length = 0;

    if (this.ownsDoc) {
      this.doc.destroy();
    }
  }

  private send(socket: FakeWebSocket, bytes: Uint8Array): void {
    this.sentFrames.push(bytes.slice());
    socket.receive(bytes);
  }

  private handleClientFrame(socket: FakeWebSocket, frame: FakeFrame): void {
    if (typeof frame === 'string') {
      this.reject(socket, 'UNSUPPORTED_PROTOCOL', 'text frames are not part of notespaces-yjs-v1');
      return;
    }

    try {
      const decoded = decodeFrame(frame, { direction: 'client-to-server' });

      switch (decoded.frameType) {
        case 'SYNC':
          this.handleSync(socket, decoded.payload);
          break;
        case 'AWARENESS':
          this.receivedAwareness.push(decoded.payload.slice());
          break;
        case 'PING':
          if (this.autoPong) {
            this.send(socket, encodePong(decoded.payload));
          }
          break;
        case 'SAVE':
          // 2.0.0 write path: the test server accepts the frame and the test
          // (or harness) supplies SAVE_RESULT/SAVED_UPDATE explicitly.
          break;
        default:
          // DURABLE_STATE_VECTOR и ERROR клиент присылать не имеет права; кодек
          // отвергает их направлением, но switch обязан быть полным.
          this.reject(socket, 'UNSUPPORTED_PROTOCOL', `${decoded.frameType} is server-to-client only`);
      }
    } catch (error) {
      if (error instanceof ProtocolFrameError) {
        this.reject(
          socket,
          error.code === 'MESSAGE_TOO_LARGE' ? 'MESSAGE_TOO_LARGE' : 'BAD_FRAME',
          error.message,
        );
        return;
      }
      throw error;
    }
  }

  private handleSync(socket: FakeWebSocket, payload: Uint8Array): void {
    let result: ReturnType<typeof decodeSyncMessage>;
    try {
      result = decodeSyncMessage(payload, this.doc, { origin: 'fake-server' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.reject(socket, 'BAD_FRAME', message);
      return;
    }

    if (result.reply !== null) {
      this.send(
        socket,
        encodeFrame({ frameType: 'SYNC', payload: result.reply }, { direction: 'server-to-client' }),
      );
    }

    if (this.serverSyncStep1 && result.messageType === SYNC_MESSAGE_TYPE.SYNC_STEP_1) {
      this.send(
        socket,
        encodeFrame(
          { frameType: 'SYNC', payload: encodeSyncStep1(this.doc) },
          { direction: 'server-to-client' },
        ),
      );
    }
  }

  private reject(socket: FakeWebSocket, code: ProtocolErrorBodyCode, message: string): void {
    const body: ProtocolErrorBody = {
      code,
      message: message.slice(0, 512),
      fatal: true,
    };

    this.send(
      socket,
      encodeFrame({ frameType: 'ERROR', error: body }, { direction: 'server-to-client' }),
    );
    this.close(
      socket,
      code === 'MESSAGE_TOO_LARGE' ? CLOSE_CODES.MESSAGE_TOO_BIG : CLOSE_CODES.PROTOCOL_ERROR,
      'fake server rejected the frame',
    );
  }
}

function closeCodeFor(code: ProtocolErrorBodyCode): number {
  switch (code) {
    case 'MESSAGE_TOO_LARGE':
      return CLOSE_CODES.MESSAGE_TOO_BIG;
    case 'UNAUTHORIZED':
    case 'ACCESS_REVOKED':
    case 'NOTE_DELETED':
      return CLOSE_CODES.POLICY_VIOLATION;
    case 'INTERNAL_ERROR':
      return CLOSE_CODES.INTERNAL_ERROR;
    default:
      return CLOSE_CODES.PROTOCOL_ERROR;
  }
}

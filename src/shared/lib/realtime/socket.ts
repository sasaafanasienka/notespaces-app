/**
 * Тонкая обёртка над WebSocket (E3-S3, AC2, AC11).
 *
 * Здесь и только здесь в `src` создаётся `WebSocket` (grep-AC стори). Всё
 * остальное — движок и тесты — получает либо эту обёртку, либо инъекцию
 * `createSocket`, поэтому в vitest глобальный `WebSocket` (который
 * `src/test/setup.ts` подменяет бросающей функцией) не вызывается ни разу.
 *
 * Почему обёртка, а не работа с сырым сокетом в движке:
 *
 * - сабпротокол передаётся аргументом конструктора, а не заголовком: в RN
 *   другого способа нет, и передача сабпротокола конструктору — часть
 *   контракта, а не деталь реализации;
 * - `binaryType = 'arraybuffer'` выставляется до первого `send`: иначе RN отдаст
 *   `Blob`, и нормализация входящих станет обязательной на каждом кадре;
 * - входящее `event.data` бывает `ArrayBuffer`, `ArrayBufferView`, `Blob` и
 *   (в теории) строкой. Движок обязан видеть ровно `Uint8Array` и ровно один
 *   раз: кадр не декодируется дважды и не превращается в base64.
 *
 * Порядок доставки сохраняется даже для `Blob`: кадры складываются в цепочку
 * промисов, поэтому медленная асинхронная нормализация одного кадра не
 * переставляет следующие. Строковый кадр не является частью контракта: он
 * отбрасывается здесь и не доходит до портов.
 */

import { PROTOCOL_LIMITS, REALTIME_SUBPROTOCOL } from '../../config/realtime';

/** Состояния `readyState`; числа закреплены WebSocket API. */
export const SOCKET_READY_STATE = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
} as const;

/**
 * Событие сокета в объёме, который использует движок.
 *
 * Слушатель принимает `Event`: так `WebSocket` и `FakeWebSocket` (у него
 * `addEventListener(type, listener)`) структурно совместимы, и инъекция не
 * требует приведений в тестах.
 */
export type SocketListener = (event: Event) => void;

/**
 * Минимальный структурный тип WebSocket.
 *
 * Специально не `WebSocket` из `lib.dom`: движку нужны четыре члена, а тестовый
 * двойник не обязан изображать `bufferedAmount`, `extensions` и `dispatchEvent`.
 * Любой объект с этими членами подходит — и настоящий `WebSocket`, и
 * `FakeWebSocket`.
 */
export interface WebSocketLike {
  binaryType: string;
  readonly readyState: number;
  send(data: ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: SocketListener): void;
  removeEventListener(type: string, listener: SocketListener): void;
}

/**
 * Инъекция конструктора сокета.
 *
 * По умолчанию — глобальный `WebSocket`; тест подставляет `FakeWebSocket`.
 * Второй аргумент — массив сабпротоколов, как в браузерном API.
 */
export type CreateSocket = (url: string, protocols: readonly string[]) => WebSocketLike;

/** Обработчики, которые движок передаёт обёртке. */
export interface RealtimeSocketHandlers {
  /** Сокет открыт: можно слать `sync-step-1`. */
  onOpen(): void;
  /** Пришёл бинарный кадр, уже нормализованный в `Uint8Array`. */
  onFrame(bytes: Uint8Array): void;
  /** Сокет закрыт; код и причина — как их отдал сервер (или платформа). */
  onClose(code: number, reason: string): void;
}

/** Открытый сокет в объёме, которым пользуется движок. */
export interface RealtimeSocket {
  readonly url: string;
  readonly readyState: number;
  /**
   * `true`, если кадр ушёл; `false` — сокет не `OPEN`, `send` бросил или кадр
   * длиннее `PROTOCOL_LIMITS.maxInboundFrameBytes` (тогда в сокет не уходит
   * ничего).
   */
  send(bytes: Uint8Array): boolean;
  close(code: number, reason: string): void;
  /** Снимает слушателей; сам сокет не закрывает. */
  dispose(): void;
  /** Сколько кадров ещё в очереди нормализации (диагностика и тесты). */
  readonly pendingFrames: number;
}

export interface OpenSocketOptions {
  readonly url: string;
  readonly handlers: RealtimeSocketHandlers;
  /** Инъекция конструктора; по умолчанию — глобальный `WebSocket`. */
  readonly createSocket?: CreateSocket;
  /** Сабпротокол; по умолчанию — значение из `shared/config/realtime.ts`. */
  readonly subprotocol?: string;
}

/**
 * Конструктор по умолчанию.
 *
 * Единственное место в `src`, где вызывается `new WebSocket`. Сабпротокол — во
 * втором аргументе конструктора: заголовки в RN недоступны, а сервер
 * отказывает в upgrade без `Sec-WebSocket-Protocol` (AC2).
 */
export const defaultCreateSocket: CreateSocket = (url, protocols) =>
  new WebSocket(url, [...protocols]) as unknown as WebSocketLike;

/** Открывает сокет, выставляет `binaryType` и разводит события по обработчикам. */
export function openRealtimeSocket(options: OpenSocketOptions): RealtimeSocket {
  const createSocket = options.createSocket ?? defaultCreateSocket;
  const subprotocol = options.subprotocol ?? REALTIME_SUBPROTOCOL;
  const handlers = options.handlers;

  const socket = createSocket(options.url, [subprotocol]);
  // До первого `send`: иначе первые входящие кадры придут `Blob`-ом.
  socket.binaryType = 'arraybuffer';

  let disposed = false;
  let pendingFrames = 0;
  // Цепочка сохраняет порядок кадров даже в медленной Blob-ветке.
  let chain: Promise<void> = Promise.resolve();

  const onOpen: SocketListener = () => {
    if (disposed) return;
    handlers.onOpen();
  };

  const onMessage: SocketListener = (event) => {
    if (disposed) return;
    // Данные читаются синхронно, до постановки в очередь: событие может быть
    // переиспользовано платформой, а `Blob` — уже нет.
    const raw = readMessageData(event);
    if (raw === null) return;

    pendingFrames += 1;
    chain = chain
      .then(async () => {
        const bytes = await normalizeFrameData(raw);
        if (bytes !== null && !disposed) handlers.onFrame(bytes);
      })
      .catch(() => {
        // Битый/непонятный кадр не имеет права уронить обработчик сокета:
        // разбор кадра — забота движка, а не обёртки.
      })
      .finally(() => {
        pendingFrames -= 1;
      });
  };

  const onClose: SocketListener = (event) => {
    const closeEvent = event as Event & { readonly code?: number; readonly reason?: string };
    const code = typeof closeEvent.code === 'number' ? closeEvent.code : 1006;
    const reason = typeof closeEvent.reason === 'string' ? closeEvent.reason : '';

    // `close` проходит через ту же цепочку, что и кадры: платформа может
    // прислать `ERROR`-кадр и закрытие почти одновременно, и закрытие не имеет
    // права обогнать кадр, иначе таблица кодов увидит `1008` без причины и
    // назовёт отозванный доступ неизвестным кодом.
    chain = chain
      .then(() => {
        if (!disposed) handlers.onClose(code, reason);
      })
      .catch(() => {
        // Закрытие уже обработано или сокет уничтожен.
      });
  };

  socket.addEventListener('open', onOpen);
  socket.addEventListener('message', onMessage);
  socket.addEventListener('close', onClose);
  // `error` не обрабатывается отдельно: платформа всегда присылает `close`
  // следом, а решение «что делать» принимает таблица кодов закрытия.

  return {
    url: options.url,

    get readyState() {
      return socket.readyState;
    },

    get pendingFrames() {
      return pendingFrames;
    },

    send(bytes) {
      if (disposed || socket.readyState !== SOCKET_READY_STATE.OPEN) return false;

      // Потолок кадра (E3H-S3, AC3; AD-5, AD-33): проверка до провода и до
      // `socket.send`. Кадр сверх `maxInboundFrameBytes` не уходит вовсе —
      // иначе сервер закрыл бы соединение кодом `1009`, а клиент на `1009` не
      // переподключается. Лимит — из `PROTOCOL_LIMITS`, второй константы нет.
      // Содержимое кадра не логируется (AD-39): ни байтов, ни их base64.
      if (bytes.length > PROTOCOL_LIMITS.maxInboundFrameBytes) return false;

      try {
        socket.send(bytes);
        return true;
      } catch {
        // `send` в RN бросает, если сокет успел закрыться между проверкой и
        // вызовом. Это не повод падать: движок увидит `close` и решит сам.
        return false;
      }
    },

    close(code, reason) {
      if (disposed) return;
      try {
        socket.close(code, reason);
      } catch {
        // Сокет уже закрыт платформой — закрывать нечего.
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('message', onMessage);
      socket.removeEventListener('close', onClose);
    },
  };
}

/**
 * `event.data` как `unknown`.
 *
 * `Event` не объявляет `data`; браузерный `MessageEvent` объявляет. Чтение через
 * пересечение типов избавляет от `any` и от приведения всего события.
 */
function readMessageData(event: Event): unknown {
  const messageEvent = event as Event & { readonly data?: unknown };
  return messageEvent.data ?? null;
}

/**
 * Нормализация входящего кадра в `Uint8Array` (AC2).
 *
 * `Blob.arrayBuffer()` асинхронен, поэтому функция возвращает промис; строковый
 * кадр отбрасывается (`null`) — текстовых кадров в контракте нет.
 */
export async function normalizeFrameData(data: unknown): Promise<Uint8Array | null> {
  if (data instanceof Uint8Array) return data;

  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }

  if (data instanceof ArrayBuffer) return new Uint8Array(data);

  if (isBlobLike(data)) {
    return new Uint8Array(await data.arrayBuffer());
  }

  return null;
}

interface BlobLike {
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** `Blob` есть не во всех рантаймах: проверяется форма, а не `instanceof`. */
function isBlobLike(value: unknown): value is BlobLike {
  if (value === null || typeof value !== 'object') return false;
  return typeof (value as { arrayBuffer?: unknown }).arrayBuffer === 'function';
}

/**
 * `FakeWebSocket` — тестовый двойник браузерного WebSocket (AC9, инвариант 5).
 *
 * Сети в тестах нет: `src/test/setup.ts` подменяет `globalThis.WebSocket`
 * бросающей функцией, поэтому движок получает сокет через инъекцию, а тест
 * передаёт этот класс. Он не «мокает ответы», а воспроизводит ровно тот
 * минимум API, которым пользуется движок: конструктор `(url, protocols)`,
 * `binaryType`, `readyState`, `send`, `close`, `onopen`/`onmessage`/`onerror`/
 * `onclose`, `addEventListener`/`removeEventListener`, `dispatchEvent`.
 *
 * Всё детерминировано и синхронно — настоящих таймеров нет:
 *
 * - `open()` переводит сокет в `OPEN` и вызывает `open`-слушатели;
 * - `send()` записывает кадр в `sentFrames` и зовёт `onSend` (этот хук держит
 *   `FakeSyncServer`);
 * - `receive()` доставляет один серверный кадр немедленно;
 * - `enqueue()` + `flush()` — очередь с `defer` (задержка), `duplicate` (дубль)
 *   и `enqueueReversed()` (перестановка);
 * - `close(code, reason)` записывает код и вызывает `close`-слушатели.
 *
 * `sentFrames` хранит копии байтов: движок может переиспользовать буфер, а
 * тест обязан увидеть то, что реально ушло в сокет.
 */

export type FakeFrame = string | Uint8Array;

export type FakeReadyState = 0 | 1 | 2 | 3;

export interface EnqueueOptions {
  /** Не доставлять при `flush()`, пока не вызван `release()`. */
  readonly defer?: boolean;
  /** Доставить кадр дважды. */
  readonly duplicate?: boolean;
}

interface QueuedFrame {
  readonly data: FakeFrame;
  readonly deferred: boolean;
}

interface CloseCall {
  readonly code: number;
  readonly reason: string;
}

type Listener = (event: Event) => void;

const DEFAULT_URL = 'wss://realtime.test/notes/01JN';

export class FakeWebSocket implements WebSocket {
  static readonly CONNECTING = 0 as const;
  static readonly OPEN = 1 as const;
  static readonly CLOSING = 2 as const;
  static readonly CLOSED = 3 as const;

  readonly CLOSED = FakeWebSocket.CLOSED;
  readonly CLOSING = FakeWebSocket.CLOSING;
  readonly CONNECTING = FakeWebSocket.CONNECTING;
  readonly OPEN = FakeWebSocket.OPEN;

  readonly url: string;
  readonly protocol: string;
  readonly extensions = '';
  readonly bufferedAmount = 0;

  binaryType: BinaryType = 'blob';
  readyState: FakeReadyState = FakeWebSocket.CONNECTING;

  onopen: ((this: WebSocket, ev: Event) => unknown) | null = null;
  onmessage: ((this: WebSocket, ev: MessageEvent) => unknown) | null = null;
  onerror: ((this: WebSocket, ev: Event) => unknown) | null = null;
  onclose: ((this: WebSocket, ev: CloseEvent) => unknown) | null = null;

  /** Хук «клиент отправил кадр» — его использует `FakeSyncServer`. */
  onSend: ((frame: FakeFrame) => void) | null = null;

  /** Сколько раз вызывали `ping()` (WebSocket keepalive, не наш `PING`-кадр). */
  pingCalls = 0;

  /** Хук «сокет закрылся» — вторая половина серверной обвязки. */
  onClosed: ((code: number, reason: string) => void) | null = null;

  private readonly listeners = new Map<
    string,
    Map<EventListenerOrEventListenerObject, Listener>
  >();
  private readonly queued: QueuedFrame[] = [];

  /** Всё, что клиент отправил, в порядке отправки (копии байтов). */
  readonly sentFrames: FakeFrame[] = [];

  /** Всё, что клиент получил, в порядке доставки. */
  readonly receivedFrames: FakeFrame[] = [];

  /** Все вызовы `close()` — код и причина. */
  readonly closeCalls: CloseCall[] = [];

  constructor(url: string | URL = DEFAULT_URL, protocols?: string | string[]) {
    this.url = typeof url === 'string' ? url : url.href;

    const negotiated = Array.isArray(protocols)
      ? (protocols[0] ?? '')
      : (protocols ?? '');
    this.protocol = negotiated;

    if (protocols !== undefined && !Array.isArray(protocols)) {
      this.assertProtocolToken(protocols);
    }
  }

  /** Переводит сокет в `OPEN`; без этого `send()` бросает. */
  open(): void {
    if (this.readyState !== FakeWebSocket.CONNECTING) return;
    this.readyState = FakeWebSocket.OPEN;
    this.dispatch('open', createEvent<Event>('open', { target: this }));
  }

  /** Keepalive-пинг браузерного API: в тестах достаточно счётчика вызовов. */
  ping(): void {
    this.pingCalls += 1;
  }

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    if (this.readyState !== FakeWebSocket.OPEN) {
      throw new Error('FakeWebSocket: send() is not allowed before open()');
    }

    const frame: FakeFrame = typeof data === 'string' ? data : toBytes(data);
    this.sentFrames.push(frame);
    this.onSend?.(frame);
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;

    this.closeCalls.push({ code, reason });
    this.readyState = FakeWebSocket.CLOSING;
    this.readyState = FakeWebSocket.CLOSED;

    this.dispatch(
      'close',
      createEvent<CloseEvent>('close', {
        code,
        reason,
        wasClean: code === 1000,
        target: this,
      }),
    );
    this.onClosed?.(code, reason);
  }

  /** Доставляет серверный кадр немедленно (в обход очереди). */
  receive(data: FakeFrame): void {
    this.deliver(data);
  }

  /** Ставит кадр в очередь; `flush()`/`release()` решают, когда он придёт. */
  enqueue(data: FakeFrame, options: EnqueueOptions = {}): void {
    const entries = options.duplicate === true ? 2 : 1;
    for (let index = 0; index < entries; index += 1) {
      this.queued.push({ data, deferred: options.defer === true });
    }
  }

  /** Ставит кадры в очередь в обратном порядке — проверка перестановки. */
  enqueueReversed(frames: readonly FakeFrame[]): void {
    for (const frame of [...frames].reverse()) {
      this.enqueue(frame);
    }
  }

  /** Доставляет все неотложенные кадры в порядке очереди. */
  flush(): void {
    const ready = this.queued.filter((entry) => !entry.deferred);
    this.removeQueued((entry) => !entry.deferred);
    for (const entry of ready) {
      this.deliver(entry.data);
    }
  }

  /** Доставляет всё, включая отложенные кадры (аналог «задержка истекла»). */
  release(): void {
    const ready = [...this.queued];
    this.removeQueued(() => true);
    for (const entry of ready) {
      this.deliver(entry.data);
    }
  }

  /** Сколько кадров ещё не доставлено. */
  get pending(): number {
    return this.queued.length;
  }

  /** Ошибка уровня сокета: слушатели `error` получают событие. */
  emitError(message = 'FakeWebSocket: scripted error'): void {
    this.dispatch('error', createEvent<Event>('error', { message, target: this }));
  }

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    _options?: boolean | AddEventListenerOptions,
  ): void {
    if (listener === null) return;

    let forType = this.listeners.get(type);
    if (forType === undefined) {
      forType = new Map();
      this.listeners.set(type, forType);
    }
    if (forType.has(listener)) return;

    forType.set(listener, (event) => {
      if (typeof listener === 'function') {
        listener.call(this, event);
      } else {
        listener.handleEvent(event);
      }
    });
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    _options?: boolean | EventListenerOptions,
  ): void {
    if (listener === null) return;
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    return this.dispatch(event.type, event);
  }

  private dispatch(type: string, event: Event): boolean {
    switch (type) {
      case 'open':
        this.onopen?.call(this as unknown as WebSocket, event);
        break;
      case 'message':
        this.onmessage?.call(this as unknown as WebSocket, event as MessageEvent);
        break;
      case 'error':
        this.onerror?.call(this as unknown as WebSocket, event);
        break;
      case 'close':
        this.onclose?.call(this as unknown as WebSocket, event as CloseEvent);
        break;
      default:
        break;
    }

    for (const listener of this.listeners.get(type)?.values() ?? []) {
      listener(event);
    }
    return true;
  }

  private deliver(data: FakeFrame): void {
    if (this.readyState !== FakeWebSocket.OPEN) return;

    this.receivedFrames.push(typeof data === 'string' ? data : data.slice());

    this.dispatch(
      'message',
      createEvent<MessageEvent>('message', {
        data: this.encodeIncoming(data),
        target: this,
      }),
    );
  }

  private encodeIncoming(data: FakeFrame): string | ArrayBuffer | Blob {
    if (typeof data === 'string') return data;
    return this.binaryType === 'arraybuffer'
      ? data.slice().buffer
      : new Blob([data.slice()]);
  }

  private removeQueued(predicate: (entry: QueuedFrame) => boolean): void {
    const keep = this.queued.filter((entry) => !predicate(entry));
    this.queued.length = 0;
    this.queued.push(...keep);
  }

  private assertProtocolToken(protocol: string): void {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(protocol)) {
      throw new SyntaxError(`FakeWebSocket: invalid subprotocol token "${protocol}"`);
    }
  }
}

function toBytes(data: ArrayBufferLike | Blob | ArrayBufferView): Uint8Array {
  if (data instanceof Blob) {
    throw new Error('FakeWebSocket: Blob payloads are not supported in tests');
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  }
  return new Uint8Array(data).slice();
}

function createEvent<T extends Event>(
  type: string,
  init: Record<string, unknown> = {},
): T {
  const event = new Event(type);
  for (const [key, value] of Object.entries(init)) {
    Object.defineProperty(event, key, { value, enumerable: true, configurable: true });
  }
  return event as T;
}

/**
 * Стенд для тестов realtime-движка (E3-S3).
 *
 * Ничего не мокает «ответами»: собирает настоящий движок с инъектированными
 * планировщиком, `random`, провайдером тикетов и фейковым сокетом, поверх
 * которого работает `FakeSyncServer` из S1. Сети нет, реальных таймеров нет:
 * время двигает тест, кадры доставляет фейковый сервер.
 *
 * Почему `FakeSyncServer` создаётся с `serverSyncStep1: false` по умолчанию:
 * контракт `notespaces-yjs-v1` 1.1.0 не предусматривает серверного
 * `sync-step-1`, и штатное поведение движка проверяется именно на этом режиме.
 * Отдельный тест включает флаг и проверяет типизированную диагностику.
 */

import { Awareness, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';

import { FakeSyncServer } from '../../../../test/fakeServer';
import { FakeWebSocket } from '../../../../test/webSocket';
import {
  openRealtime,
  resetRealtimeForTests,
  type AppStateLike,
  type CreateSocket,
  type OpenRealtimeInput,
  type RealtimeHandle,
  type RealtimeSyncKind,
  type RealtimeTimers,
  type RealtimeTicketGrant,
  type TicketProvider,
} from '..';

export const TEST_NOTE_ID = '01JN0000000000000000000001';
export const TEST_USER_ID = 'user-1';

/** Планировщик, который двигает тест: ни одного реального таймера. */
export class FakeTimers implements RealtimeTimers {
  private nextId = 1;
  private readonly entries = new Map<number, { handler: () => void; ms: number }>();

  setTimeout(handler: () => void, ms: number): unknown {
    const id = this.nextId;
    this.nextId += 1;
    this.entries.set(id, { handler, ms });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === 'number') this.entries.delete(handle);
  }

  get size(): number {
    return this.entries.size;
  }

  get delays(): number[] {
    return Array.from(this.entries.values()).map((entry) => entry.ms);
  }

  /** Снимает и запускает самый ранний таймер; `null` — таймеров нет. */
  runNext(): number | null {
    let earliestId: number | null = null;
    let earliestMs = Number.POSITIVE_INFINITY;

    for (const [id, entry] of this.entries) {
      if (entry.ms < earliestMs) {
        earliestMs = entry.ms;
        earliestId = id;
      }
    }
    if (earliestId === null) return null;

    const entry = this.entries.get(earliestId);
    this.entries.delete(earliestId);
    entry?.handler();
    return earliestMs;
  }

  /**
   * Снимает и запускает первый таймер ровно с этой задержкой.
   *
   * Нужен, когда интервал и таймаут `PING` имеют разный порядок: «самый
   * ранний» — не всегда тот, который проверяет тест.
   */
  runDelay(ms: number): boolean {
    for (const [id, entry] of this.entries) {
      if (entry.ms !== ms) continue;
      this.entries.delete(id);
      entry.handler();
      return true;
    }
    return false;
  }

  /** Запускает таймеры, пока они есть; защита от бесконечного расписания. */
  runAll(limit = 20): number[] {
    const fired: number[] = [];
    while (this.entries.size > 0) {
      if (fired.length >= limit) throw new Error('FakeTimers: runaway schedule');
      const ms = this.runNext();
      if (ms !== null) fired.push(ms);
    }
    return fired;
  }
}

/** Провайдер тикетов: считает запросы и отдаёт заранее заданные ответы. */
export class FakeTickets implements TicketProvider {
  readonly noteIds: string[] = [];
  readonly urls: string[] = [];
  generation = 1;

  private readonly steps: Array<RealtimeTicketGrant | Error> = [];
  private counter = 0;

  queue(...steps: Array<RealtimeTicketGrant | Error>): void {
    this.steps.push(...steps);
  }

  async request(noteId: string): Promise<RealtimeTicketGrant> {
    this.noteIds.push(noteId);
    this.counter += 1;

    const step = this.steps.shift();
    if (step instanceof Error) throw step;

    const grant: RealtimeTicketGrant = step ?? {
      socketUrl: `wss://realtime.test/v1/realtime/notes/${noteId}?ticket=T${this.counter}`,
      noteGeneration: this.generation,
    };
    this.urls.push(grant.socketUrl);
    return grant;
  }

  get calls(): number {
    return this.noteIds.length;
  }
}

/** Провайдер, ответ которого тест отпускает вручную (гонка с `epoch`). */
export class DeferredTickets implements TicketProvider {
  readonly requests: Array<{
    noteId: string;
    resolve: (grant: RealtimeTicketGrant) => void;
    reject: (error: unknown) => void;
  }> = [];

  request(noteId: string): Promise<RealtimeTicketGrant> {
    return new Promise<RealtimeTicketGrant>((resolve, reject) => {
      this.requests.push({ noteId, resolve, reject });
    });
  }

  resolveNext(grant: RealtimeTicketGrant): void {
    this.requests.shift()?.resolve(grant);
  }

  rejectNext(error: unknown): void {
    this.requests.shift()?.reject(error);
  }
}

/** Фейковое `AppState`: тест сам решает, когда придёт `background`/`active`. */
export class FakeAppState implements AppStateLike {
  currentState: string | null = 'active';
  private readonly listeners = new Set<(state: string) => void>();

  addEventListener(
    _type: 'change',
    listener: (state: string) => void,
  ): { remove?: () => void } | undefined {
    this.listeners.add(listener);
    return {
      remove: () => {
        this.listeners.delete(listener);
      },
    };
  }

  emit(state: string): void {
    this.currentState = state;
    for (const listener of Array.from(this.listeners)) listener(state);
  }

  get listenerCount(): number {
    return this.listeners.size;
  }
}

export interface RecordedUpdate {
  readonly bytes: Uint8Array;
  readonly kind: RealtimeSyncKind;
  readonly generation: number;
}

export interface RecordedDurableStateVector {
  readonly bytes: Uint8Array;
  readonly generation: number;
}

export interface HarnessOptions {
  readonly userId?: string;
  readonly noteId?: string;
  readonly epoch?: number;
  readonly enabled?: boolean;
  readonly sessionState?: OpenRealtimeInput['sessionState'];
  readonly random?: () => number;
  readonly serverSyncStep1?: boolean;
  readonly autoPong?: boolean;
  readonly appState?: AppStateLike | null;
  readonly stateVector?: Uint8Array;
  readonly ticketProvider?: TicketProvider;
}

export interface Harness {
  readonly timers: FakeTimers;
  readonly tickets: TicketProvider;
  readonly server: FakeSyncServer;
  readonly sockets: FakeWebSocket[];
  readonly updates: RecordedUpdate[];
  readonly durable: RecordedDurableStateVector[];
  readonly appState: FakeAppState;
  readonly epoch: { value: number };
  readonly now: { value: number };
  readonly handles: RealtimeHandle[];
  /** Вектор состояния, который отдаёт порт getStateVector. */
  readonly stateVector: { value: Uint8Array };
  readonly accessRevoked: { count: number };
  readonly noteDeleted: { count: number };
  readonly createSocket: CreateSocket;
  open(overrides?: Partial<OpenRealtimeInput>): RealtimeHandle;
  openAndConnect(overrides?: Partial<OpenRealtimeInput>): Promise<RealtimeHandle>;
  connectLast(): FakeWebSocket | null;
  flush(): Promise<void>;
  destroy(): void;
}

/** Несколько микрозадач: тикет и кадры едут через промисы, а не таймеры. */
export async function flushMicrotasks(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const timers = new FakeTimers();
  const tickets = options.ticketProvider ?? new FakeTickets();
  const server = new FakeSyncServer({
    serverSyncStep1: options.serverSyncStep1 === true,
    autoPong: options.autoPong !== false,
  });
  const appState = new FakeAppState();
  const epoch = { value: options.epoch ?? 0 };
  const now = { value: 1_700_000_000_000 };
  const sockets: FakeWebSocket[] = [];
  const handles: RealtimeHandle[] = [];
  const updates: RecordedUpdate[] = [];
  const durable: RecordedDurableStateVector[] = [];
  const accessRevoked = { count: 0 };
  const noteDeleted = { count: 0 };

  const stateVector = { value: options.stateVector ?? new Uint8Array([0]) };

  const createSocket: CreateSocket = (url, protocols) => {
    const socket = new FakeWebSocket(url, [...protocols]);
    sockets.push(socket);
    return socket;
  };

  const buildInput = (overrides: Partial<OpenRealtimeInput> = {}): OpenRealtimeInput => ({
    userId: options.userId ?? TEST_USER_ID,
    noteId: options.noteId ?? TEST_NOTE_ID,
    enabled: options.enabled ?? true,
    sessionState: options.sessionState ?? 'AUTHENTICATED',
    getStateVector: () => stateVector.value,
    onUpdate: (bytes, meta) => {
      updates.push({ bytes: bytes.slice(), kind: meta.kind, generation: meta.generation });
    },
    onDurableStateVector: (bytes, meta) => {
      durable.push({ bytes: bytes.slice(), generation: meta.generation });
    },
    onAccessRevoked: () => {
      accessRevoked.count += 1;
    },
    onNoteDeleted: () => {
      noteDeleted.count += 1;
    },
    getEpoch: () => epoch.value,
    ticketProvider: tickets,
    createSocket,
    appState: options.appState === null ? undefined : (options.appState ?? appState),
    timers,
    random: options.random ?? (() => 1),
    now: () => now.value,
    ...overrides,
  });

  return {
    timers,
    tickets,
    server,
    sockets,
    updates,
    durable,
    appState,
    epoch,
    now,
    handles,
    stateVector,
    accessRevoked,
    noteDeleted,
    createSocket,

    open(overrides = {}) {
      const handle = openRealtime(buildInput(overrides));
      handles.push(handle);
      return handle;
    },

    async openAndConnect(overrides = {}) {
      const handle = this.open(overrides);
      await flushMicrotasks();
      this.connectLast();
      await flushMicrotasks();
      return handle;
    },

    connectLast() {
      const socket = sockets[sockets.length - 1];
      if (socket === undefined) return null;
      server.connect(socket);
      return socket;
    },

    flush: flushMicrotasks,

    destroy() {
      resetRealtimeForTests();
      server.destroy();
      for (const socket of sockets) {
        if (socket.readyState !== FakeWebSocket.CLOSED) socket.close(1000, 'teardown');
      }
    },
  };
}



/**
 * Awareness-update «чужого» клиента.
 *
 * `version` — сколько раз клиент выставлял состояние: первый `setLocalState`
 * даёт clock 0, и `applyAwarenessUpdate` такой update игнорирует, поэтому
 * минимальная версия — 2.
 */
export function remoteAwarenessUpdate(
  clientId: number,
  state: Record<string, unknown>,
  version = 2,
): Uint8Array {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.clientID = clientId;

  for (let step = 0; step < version; step += 1) {
    awareness.setLocalState(step === version - 1 ? state : {});
  }

  const update = encodeAwarenessUpdate(awareness, [clientId]);
  awareness.destroy();
  doc.destroy();
  return update;
}
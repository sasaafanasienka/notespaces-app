/**
 * Тесты чистого контроллера открытой заметки (E3-S6, AC6, AC7, AC8).
 *
 * Ни рендера, ни сети, ни реальных таймеров: движок соединений и все внешние
 * эффекты подменяются портами. Отдельная группа проверяет связку с настоящим
 * `shared/lib/realtime` через `FakeWebSocket` — там важно число созданных
 * сокетов, а не их поведение (это проверяет S3).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import type { NoteContentLoadResult } from '@/shared/lib/content';
import {
  INITIAL_REALTIME_STATUS,
  closeRealtime,
  openRealtime,
  resetRealtimeForTests,
  type AppStateLike,
  type OpenRealtimeInput,
  type RealtimeConnectionStatus,
  type RealtimeHandle,
  type RealtimeStatus,
  type RealtimeTarget,
} from '@/shared/lib/realtime';

import { FakeWebSocket } from '../../../../test/webSocket';
import { PROTOCOL_LIMITS } from '../../../../protocol/limits';
import {
  createNoteSession,
  type NoteSessionAvailability,
  type NoteSessionDeps,
  type NoteSessionNote,
  type NoteSessionState,
} from '../noteSession';

const NOTE: NoteSessionNote = { noteId: 'n1', noteType: 'TEXT', generation: 1 };

/** Тестовый документ схемы v1: `title` + `body` (AD-43). */
function makeDocument(title = 'Заголовок', paragraphs: readonly string[] = ['первый абзац']): Y.Doc {
  const doc = new Y.Doc();
  doc.getText('title').insert(0, title);

  const body = doc.getXmlFragment('body');

  for (const text of paragraphs) {
    const element = new Y.XmlElement('paragraph');
    const content = new Y.XmlText();
    content.insert(0, text);
    element.insert(0, [content]);
    body.push([element]);
  }

  return doc;
}

/** `setTimeout(0)` вместо таймеров движка: ждём только микро- и макрозадачи. */
function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

interface OpenRecord {
  readonly userId: string;
  readonly noteId: string;
  readonly enabled: boolean;
  readonly sessionState: NoteSessionState;
}

/** Фейковый порт движка: пишет трассу открытий/закрытий (AC8). */
interface FakeRealtime {
  readonly port: NoteSessionDeps['realtime'];
  readonly opens: OpenRecord[];
  readonly closes: RealtimeTarget[];
  readonly trace: string[];
  readonly inputs: OpenRealtimeInput[];
  emitStatus(status: RealtimeConnectionStatus): void;
  emitAccessRevoked(): void;
  emitNoteDeleted(): void;
}

function createFakeRealtime(): FakeRealtime {
  const opens: OpenRecord[] = [];
  const closes: RealtimeTarget[] = [];
  const trace: string[] = [];
  const inputs: OpenRealtimeInput[] = [];
  const listeners = new Set<(status: RealtimeStatus) => void>();
  let status: RealtimeStatus = INITIAL_REALTIME_STATUS;

  const port: NoteSessionDeps['realtime'] = {
    open(input: OpenRealtimeInput): RealtimeHandle {
      const epoch = input.getEpoch();
      inputs.push(input);
      opens.push({
        userId: input.userId,
        noteId: input.noteId,
        enabled: input.enabled,
        sessionState: input.sessionState,
      });
      trace.push(`open:${input.noteId}#${epoch}`);

      return {
        userId: input.userId,
        noteId: input.noteId,
        epoch,
        generation: 0,
        getStatus: () => status,
        subscribeStatus: (listener) => {
          listeners.add(listener);

          return () => {
            listeners.delete(listener);
          };
        },
        statusListenerCount: listeners.size,
        getAwareness: () => new Map(),
        sendUpdate: () => false,
      };
    },

    close(target: RealtimeTarget): void {
      closes.push(target);
      trace.push(`close:${target.noteId}`);
    },
  };

  return {
    port,
    opens,
    closes,
    trace,
    inputs,
    emitStatus(next) {
      status = { ...status, status: next };

      for (const listener of Array.from(listeners)) listener(status);
    },
    emitAccessRevoked() {
      inputs.at(-1)?.onAccessRevoked();
    },
    emitNoteDeleted() {
      inputs.at(-1)?.onNoteDeleted();
    },
  };
}

/** Собранная пара «контроллер + наблюдаемые зависимости» для теста. */
interface Harness {
  readonly controller: ReturnType<typeof createNoteSession>;
  readonly deps: NoteSessionDeps;
  readonly realtime: FakeRealtime;
  readonly openNoteIds: (string | null)[];
  readonly documents: Y.Doc[];
  readonly downloads: ReturnType<typeof vi.fn>;
}

interface HarnessOptions {
  readonly overrides?: Partial<NoteSessionDeps>;
  readonly note?: NoteSessionNote | null;
  readonly availability?: NoteSessionAvailability;
  readonly doc?: Y.Doc;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const realtime = createFakeRealtime();
  const openNoteIds: (string | null)[] = [];
  const documents: Y.Doc[] = [];
  const downloads = vi.fn(
    async (): Promise<NoteContentLoadResult> => ({
      kind: 'applied',
      etag: 'etag-1',
      title: 'Заголовок',
      stateBytes: 10,
      updateBytes: 8,
    }),
  );

  const note = options.note === undefined ? NOTE : options.note;
  const availability: NoteSessionAvailability = options.availability ?? {
    state: 'loaded',
    reason: null,
  };

  const deps: NoteSessionDeps = {
    readNote: async () => note,
    readAvailability: async () => availability,
    openDocument: async () => {
      const doc = options.doc ?? makeDocument();
      documents.push(doc);

      return doc;
    },
    downloadContent: downloads,
    receiveUpdate: async () => undefined,
    compact: async () => undefined,
    realtime: realtime.port,
    ticketProvider: {
      request: async () => ({
        socketUrl: 'wss://realtime.test/v1/realtime?ticket=test',
        noteGeneration: 1,
      }),
    },
    getEpoch: () => 1,
    setOpenNoteId: (noteId) => {
      openNoteIds.push(noteId);
    },
    ...options.overrides,
  };

  return {
    controller: createNoteSession(deps),
    deps,
    realtime,
    openNoteIds,
    documents,
    downloads,
  };
}

/** Вход активации по умолчанию: один пользователь, одна заметка, поколение 1. */
function activation(
  overrides: Partial<{ userId: string | null; noteId: string; epoch: number; sessionState: NoteSessionState }> = {},
) {
  return {
    userId: 'u1',
    noteId: 'n1',
    epoch: 1,
    sessionState: 'AUTHENTICATED' as NoteSessionState,
    ...overrides,
  };
}

describe('createNoteSession: локальные данные раньше сети', () => {
  it('открывает документ из локального снапшота без единого GET', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation());

    const view = harness.controller.getView();
    expect(view.phase).toBe('ready');
    expect(view.hasDocument).toBe(true);
    expect(view.title).toBe('Заголовок');
    expect(view.blocks).toHaveLength(1);
    // Размер отрендеренного документа — замер AC11, а не константа.
    expect(view.documentBytes).toBeGreaterThan(0);
    // AD-24: сеть не является условием показа.
    expect(harness.downloads).not.toHaveBeenCalled();
    expect(harness.openNoteIds).toEqual(['n1']);
    expect(harness.documents).toHaveLength(1);
  });

  it('открывает ровно один сокет на пару и отражает статус движка', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation());

    expect(harness.realtime.opens).toEqual([
      { userId: 'u1', noteId: 'n1', enabled: true, sessionState: 'AUTHENTICATED' },
    ]);
    expect(harness.controller.getView().connection).toBe('offline');

    harness.realtime.emitStatus('connected');
    expect(harness.controller.getView().connection).toBe('connected');
  });

  it('без userId не открывает сокет и зовёт повтор сессии, а с userId доходит до соединения', async () => {
    const recoverPrincipal = vi.fn(async () => undefined);
    const harness = createHarness({ overrides: { recoverPrincipal } });

    await harness.controller.activate(activation({ userId: null }));

    expect(harness.realtime.opens).toEqual([]);
    expect(recoverPrincipal).toHaveBeenCalledTimes(1);
    expect(harness.controller.getView().connection).toBe('offline');

    await harness.controller.activate(activation({ userId: 'u1' }));

    expect(harness.realtime.opens).toEqual([
      { userId: 'u1', noteId: 'n1', enabled: true, sessionState: 'AUTHENTICATED' },
    ]);
  });

  it('живой апдейт документа меняет заголовок и тело без перезагрузки (AC3)', async () => {
    const doc = makeDocument('до', ['абзац']);
    const harness = createHarness({ doc });

    await harness.controller.activate(activation());

    const source = new Y.Doc();
    Y.applyUpdate(source, Y.encodeStateAsUpdate(doc));
    source.getText('title').delete(0, 2);
    source.getText('title').insert(0, 'после');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(source, Y.encodeStateVector(doc)));

    expect(harness.controller.getView().title).toBe('после');
  });
});

describe('createNoteSession: loading/error/unavailable (AC2)', () => {
  it('контента нет, сеть отказала → error и повтор, который доводит до контента', async () => {
    const harness = createHarness({ availability: { state: 'missing', reason: null } });
    harness.downloads.mockRejectedValueOnce(new Error('Network request failed'));

    await harness.controller.activate(activation());

    expect(harness.controller.getView().phase).toBe('error');
    expect(harness.controller.getView().error).toContain('Network request failed');
    expect(harness.downloads).toHaveBeenCalledTimes(1);

    await harness.controller.retry();

    const view = harness.controller.getView();
    expect(view.phase).toBe('ready');
    expect(view.hasDocument).toBe(true);
    expect(view.error).toBeNull();
    expect(harness.downloads).toHaveBeenCalledTimes(2);
  });

  it('терминальный 404 от GET → unavailable с причиной, без повтора', async () => {
    const harness = createHarness({ availability: { state: 'missing', reason: null } });
    harness.downloads.mockResolvedValueOnce({
      kind: 'unavailable',
      reason: 'NOT_FOUND',
      code: 'NOTE_NOT_FOUND',
    });

    await harness.controller.activate(activation());
    expect(harness.controller.getView().phase).toBe('unavailable');
    expect(harness.controller.getView().unavailableReason).toBe('NOT_FOUND');
    expect(harness.documents).toHaveLength(0);

    await harness.controller.retry();
    expect(harness.downloads).toHaveBeenCalledTimes(1);
  });

  it('EVICTED при AUTHENTICATED делает ровно один GET и открывает документ', async () => {
    const harness = createHarness({ availability: { state: 'unavailable', reason: 'EVICTED' } });

    await harness.controller.activate(activation());

    expect(harness.downloads).toHaveBeenCalledTimes(1);
    const view = harness.controller.getView();
    expect(view.phase).toBe('ready');
    expect(view.hasDocument).toBe(true);
    expect(view.title).toBe('Заголовок');
    expect(view.unavailableReason).toBeNull();
    // Второй GET сам не планируется.
    expect(harness.downloads).toHaveBeenCalledTimes(1);
  });

  it('EVICTED: терминальный ответ GET → unavailable, повтор не зовёт второй GET', async () => {
    const harness = createHarness({ availability: { state: 'unavailable', reason: 'EVICTED' } });
    harness.downloads.mockResolvedValueOnce({
      kind: 'unavailable',
      reason: 'NOT_FOUND',
      code: 'NOTE_NOT_FOUND',
    });

    await harness.controller.activate(activation());

    expect(harness.downloads).toHaveBeenCalledTimes(1);
    expect(harness.controller.getView().phase).toBe('unavailable');
    expect(harness.controller.getView().unavailableReason).toBe('NOT_FOUND');
    expect(harness.documents).toHaveLength(0);

    await harness.controller.retry();
    expect(harness.downloads).toHaveBeenCalledTimes(1);
  });

  it('EVICTED: сеть без снимка → error, второй GET только по кнопке', async () => {
    const harness = createHarness({ availability: { state: 'unavailable', reason: 'EVICTED' } });
    harness.downloads.mockRejectedValueOnce(new Error('Network request failed'));

    await harness.controller.activate(activation());

    expect(harness.controller.getView().phase).toBe('error');
    expect(harness.controller.getView().error).toContain('Network request failed');
    expect(harness.downloads).toHaveBeenCalledTimes(1);

    await harness.controller.retry();

    expect(harness.downloads).toHaveBeenCalledTimes(2);
    expect(harness.controller.getView().phase).toBe('ready');
    expect(harness.controller.getView().hasDocument).toBe(true);
  });

  it('EVICTED в DEGRADED не скачивает и остаётся unavailable', async () => {
    const harness = createHarness({ availability: { state: 'unavailable', reason: 'EVICTED' } });

    await harness.controller.activate(activation({ sessionState: 'DEGRADED' }));

    expect(harness.downloads).not.toHaveBeenCalled();
    expect(harness.controller.getView().phase).toBe('unavailable');
    expect(harness.controller.getView().unavailableReason).toBe('EVICTED');
    expect(harness.realtime.opens).toHaveLength(0);

    // Смена только sessionState того же ключа start не вызывает.
    await harness.controller.activate(activation({ sessionState: 'AUTHENTICATED' }));

    expect(harness.downloads).not.toHaveBeenCalled();
    expect(harness.controller.getView().phase).toBe('unavailable');
  });

  it('EVICTED без загрузчика не скачивает, даже в AUTHENTICATED', async () => {
    const harness = createHarness({
      availability: { state: 'unavailable', reason: 'EVICTED' },
      overrides: { downloadContent: undefined },
    });

    await harness.controller.activate(activation());

    expect(harness.downloads).not.toHaveBeenCalled();
    expect(harness.controller.getView().phase).toBe('unavailable');
    expect(harness.controller.getView().unavailableReason).toBe('EVICTED');
  });

  it('терминальная отметка не скачивает даже в AUTHENTICATED', async () => {
    for (const reason of ['NOT_FOUND', 'CONFLICT', 'CONTENT_TOO_LARGE'] as const) {
      const harness = createHarness({ availability: { state: 'unavailable', reason } });

      await harness.controller.activate(activation());

      expect(harness.downloads).not.toHaveBeenCalled();
      expect(harness.controller.getView().phase).toBe('unavailable');
      expect(harness.controller.getView().unavailableReason).toBe(reason);
      harness.controller.dispose();
    }
  });

  it('офлайн без снимка и без EVICTED остаётся error, а не unavailable', async () => {
    const harness = createHarness({ availability: { state: 'missing', reason: null } });
    harness.downloads.mockRejectedValueOnce(new Error('Network request failed'));

    await harness.controller.activate(activation({ sessionState: 'DEGRADED' }));

    expect(harness.controller.getView().phase).toBe('error');
    expect(harness.controller.getView().unavailableReason).toBeNull();
    expect(harness.downloads).toHaveBeenCalledTimes(1);

    await harness.controller.retry();
    expect(harness.downloads).toHaveBeenCalledTimes(2);
  });

  it('нет строки проекции → error с повтором, а не unavailable', async () => {
    const harness = createHarness({ note: null });

    await harness.controller.activate(activation());

    expect(harness.controller.getView().phase).toBe('error');
    expect(harness.controller.getView().unavailableReason).toBeNull();
  });

  it('без загрузчика и без контента → error (показывать пустой документ нельзя)', async () => {
    const harness = createHarness({
      availability: { state: 'missing', reason: null },
      overrides: { downloadContent: undefined },
    });

    await harness.controller.activate(activation());

    expect(harness.controller.getView().phase).toBe('error');
    expect(harness.documents).toHaveLength(0);
  });
});

describe('createNoteSession: ключ сессии и epoch (AC8)', () => {
  it('смена noteId даёт ровно одно закрытие и одно открытие', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation());
    await harness.controller.activate(activation({ noteId: 'n2' }));

    expect(harness.realtime.trace).toEqual(['open:n1#1', 'close:n1', 'open:n2#1']);
    expect(harness.realtime.closes).toEqual([{ userId: 'u1', noteId: 'n1' }]);
    expect(harness.openNoteIds).toEqual(['n1', null, 'n2']);
  });

  it('смена epoch закрывает прошлое поколение и открывает новое', async () => {
    // Поколение — свойство сессии, поэтому его читает `getEpoch` зависимости, а
    // не поле активации; тест меняет его ровно так же, как это делает logout.
    let epoch = 1;
    const harness = createHarness({ overrides: { getEpoch: () => epoch } });

    await harness.controller.activate(activation({ epoch: 1 }));

    epoch = 2;
    await harness.controller.activate(activation({ epoch: 2 }));

    expect(harness.realtime.trace).toEqual(['open:n1#1', 'close:n1', 'open:n1#2']);
  });

  it('повторная активация того же ключа не открывает второй сокет', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation());
    await harness.controller.activate(activation());

    expect(harness.realtime.opens).toHaveLength(1);
    expect(harness.realtime.closes).toHaveLength(0);
  });

  it('смена аккаунта закрывает сокет прошлого пользователя', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation({ userId: 'u1' }));
    await harness.controller.activate(activation({ userId: 'u2' }));

    expect(harness.realtime.closes).toEqual([{ userId: 'u1', noteId: 'n1' }]);
    expect(harness.realtime.opens.at(-1)?.userId).toBe('u2');
  });

  it('сеть вернулась (DEGRADED → AUTHENTICATED): сокет не пересоздаётся, а включается', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation({ sessionState: 'DEGRADED' }));
    await harness.controller.activate(activation({ sessionState: 'AUTHENTICATED' }));

    expect(harness.realtime.closes).toHaveLength(0);
    expect(harness.realtime.opens.map((record) => record.enabled)).toEqual([false, true]);
    expect(harness.realtime.opens.map((record) => record.sessionState)).toEqual([
      'DEGRADED',
      'AUTHENTICATED',
    ]);
  });

  it('deactivate закрывает сокет, снимает защиту и уничтожает документ (AC7)', async () => {
    const doc = makeDocument();
    const harness = createHarness({ doc });

    await harness.controller.activate(activation());
    expect(doc.isDestroyed).toBe(false);

    harness.controller.deactivate();

    expect(harness.realtime.closes).toHaveLength(1);
    expect(harness.openNoteIds.at(-1)).toBeNull();
    expect(doc.isDestroyed).toBe(true);
    expect(harness.controller.getView().phase).toBe('idle');
  });
});

describe('createNoteSession: связка с настоящим движком (AC6)', () => {
  let created: FakeWebSocket[] = [];

  beforeEach(() => {
    resetRealtimeForTests();
    created = [];
  });

  afterEach(() => {
    resetRealtimeForTests();
  });

  function createEngineHarness(appState?: AppStateLike): {
    readonly controller: ReturnType<typeof createNoteSession>;
    readonly openNoteIds: (string | null)[];
  } {
    const openNoteIds: (string | null)[] = [];

    const controller = createNoteSession({
      readNote: async () => NOTE,
      readAvailability: async () => ({ state: 'loaded', reason: null }),
      openDocument: async () => makeDocument(),
      receiveUpdate: async () => undefined,
      compact: async () => undefined,
      realtime: {
        open: (input) =>
          openRealtime({
            ...input,
            createSocket: (url, protocols) => {
              const socket = new FakeWebSocket(url, [...protocols]);
              created.push(socket);

              return socket;
            },
          }),
        close: closeRealtime,
      },
      ticketProvider: {
        request: async () => ({
          socketUrl: 'wss://realtime.test/v1/realtime?ticket=test',
          noteGeneration: 1,
        }),
      },
      appState,
      getEpoch: () => 1,
      setOpenNoteId: (noteId) => {
        openNoteIds.push(noteId);
      },
    });

    return { controller, openNoteIds };
  }

  it('в DEGRADED сокет не создаётся, индикатор offline (AC6)', async () => {
    const harness = createEngineHarness();

    await harness.controller.activate(activation({ sessionState: 'DEGRADED' }));
    await flush();

    expect(created).toHaveLength(0);
    expect(harness.controller.getView().connection).toBe('offline');
  });

  it('в AUTHENTICATED создаётся ровно один сокет, connected — после open', async () => {
    const harness = createEngineHarness();

    await harness.controller.activate(activation());
    await flush();
    await flush();

    expect(created).toHaveLength(1);
    expect(harness.controller.getView().connection).toBe('offline');

    created[0]?.open();
    expect(harness.controller.getView().connection).toBe('connected');
  });

  it('уход с экрана закрывает сокет (AC6)', async () => {
    const harness = createEngineHarness();

    await harness.controller.activate(activation());
    await flush();
    await flush();
    created[0]?.open();

    harness.controller.deactivate();

    expect(created[0]?.closeCalls.length).toBeGreaterThan(0);
    expect(harness.openNoteIds.at(-1)).toBeNull();
  });

  it('смена аккаунта не оставляет открытым сокет прошлого пользователя (AC6)', async () => {
    const harness = createEngineHarness();

    await harness.controller.activate(activation({ userId: 'u1' }));
    await flush();
    await flush();
    created[0]?.open();

    await harness.controller.activate(activation({ userId: 'u2' }));
    await flush();
    await flush();

    expect(created[0]?.closeCalls.length).toBeGreaterThan(0);
    expect(created).toHaveLength(2);
  });

  it('background закрывает сокет и не переподключается (AC6)', async () => {
    const listeners: ((state: string) => void)[] = [];
    const appState: AppStateLike = {
      currentState: 'active',
      addEventListener: (type, listener) => {
        listeners.push(listener);

        return { remove: () => undefined };
      },
    };
    const harness = createEngineHarness(appState);

    await harness.controller.activate(activation());
    await flush();
    await flush();
    created[0]?.open();
    expect(harness.controller.getView().connection).toBe('connected');

    for (const listener of listeners) listener('background');

    expect(created[0]?.closeCalls.length).toBeGreaterThan(0);
    expect(harness.controller.getView().connection).toBe('offline');
  });
});

describe('createNoteSession: отзыв доступа и удаление заметки (AC6)', () => {
  it('ACCESS_REVOKED: сокет закрыт, индикатор read-only, повторов нет', async () => {
    const harness = createHarness();
    await harness.controller.activate(activation());

    harness.realtime.emitAccessRevoked();

    const view = harness.controller.getView();
    expect(view.accessRevoked).toBe(true);
    expect(view.connection).toBe('read-only');
    expect(harness.realtime.closes).toEqual([{ userId: 'u1', noteId: 'n1' }]);
  });

  it('NOTE_DELETED: соединение закрыто, экран показывает unavailable', async () => {
    const harness = createHarness();
    await harness.controller.activate(activation());

    harness.realtime.emitNoteDeleted();

    const view = harness.controller.getView();
    expect(view.phase).toBe('unavailable');
    expect(view.unavailableReason).toBe('NOTE_DELETED');
    expect(harness.realtime.closes).toHaveLength(1);
  });
});

describe('createNoteSession: очередь портов (AC4)', () => {
  it('апдейты обрабатываются строго по одному и в порядке прихода', async () => {
    const applied: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const harness = createHarness({
      overrides: {
        receiveUpdate: async ({ update }) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          // Разная задержка: без очереди порядок был бы обратным.
          await new Promise((resolve) => {
            setTimeout(resolve, 4 - (update[0] ?? 0));
          });
          applied.push(update[0] ?? 0);
          inFlight -= 1;
        },
      },
    });

    await harness.controller.activate(activation());
    const input = harness.realtime.inputs[0];

    input?.onUpdate(new Uint8Array([3]), { kind: 'update', generation: 1 });
    input?.onUpdate(new Uint8Array([2]), { kind: 'update', generation: 1 });
    input?.onUpdate(new Uint8Array([1]), { kind: 'update', generation: 1 });

    await harness.controller.settle();

    expect(applied).toEqual([3, 2, 1]);
    expect(maxInFlight).toBe(1);
  });

  it('durable state vector идёт в компакцию после апдейтов', async () => {
    const order: string[] = [];

    const harness = createHarness({
      overrides: {
        receiveUpdate: async () => {
          order.push('update');
        },
        compact: async () => {
          order.push('compact');
        },
      },
    });

    await harness.controller.activate(activation());
    const input = harness.realtime.inputs[0];

    input?.onUpdate(new Uint8Array([1]), { kind: 'update', generation: 1 });
    input?.onDurableStateVector(new Uint8Array([0, 0]), { generation: 1 });

    await harness.controller.settle();

    expect(order).toEqual(['update', 'compact']);
  });

  it('ошибка очереди попадает в состояние экрана, а не в unhandled rejection', async () => {
    const harness = createHarness({
      overrides: {
        receiveUpdate: async () => {
          throw new Error('TAIL_PERSIST_FAILED: disk is full');
        },
      },
    });

    await harness.controller.activate(activation());
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });

    await harness.controller.settle();

    expect(harness.controller.getView().error).toContain('TAIL_PERSIST_FAILED');
    // Показанный контент не теряется: фаза остаётся `ready`.
    expect(harness.controller.getView().phase).toBe('ready');
  });

  it('getStateVector порта — состояние вектора открытого документа', async () => {
    const doc = makeDocument();
    const harness = createHarness({ doc });

    await harness.controller.activate(activation());

    const vector = harness.realtime.inputs[0]?.getStateVector();

    expect(vector).toBeInstanceOf(Uint8Array);
    expect(Array.from(vector ?? new Uint8Array())).toEqual(
      Array.from(Y.encodeStateVector(doc)),
    );
  });
});

describe('createNoteSession: предел документа на экране (E3H-S3, AC2)', () => {
  /** Отказ так, как его отдаёт `receiveRemoteUpdate`: `limitBytes` из константы. */
  function tooLarge(): { applied: false; rejected: true; reason: 'DOCUMENT_TOO_LARGE'; limitBytes: number } {
    return {
      applied: false,
      rejected: true,
      reason: 'DOCUMENT_TOO_LARGE',
      limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
    };
  }

  it('отказ по пределу доходит до снимка экрана, вид остаётся `ready`', async () => {
    const harness = createHarness({
      overrides: { receiveUpdate: async () => tooLarge() },
    });

    await harness.controller.activate(activation());

    // Подписка ставится после активации: считаем ровно те эмиссии, которые даёт
    // отказ по пределу. Без них экран не перерисовался бы (AC2).
    let notifications = 0;
    const unsubscribe = harness.controller.subscribe(() => {
      notifications += 1;
    });

    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    unsubscribe();

    const view = harness.controller.getView();

    // Документ и контент на месте: предел ничего не отбирает у пользователя.
    expect(view.phase).toBe('ready');
    expect(view.hasDocument).toBe(true);
    expect(view.contentState).toBe('loaded');
    expect(view.unavailableReason).toBeNull();
    // Причина типизирована и несёт то же число, что контракт (AC1, AC2).
    expect(view.documentLimit).toEqual({
      reason: 'DOCUMENT_TOO_LARGE',
      limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
    });
    // Отказ по пределу — не ошибка загрузки: экрана `error` он не создаёт.
    expect(view.error).toBeNull();
    // Снимок действительно опубликован: без эмиссии React не увидел бы причину.
    expect(notifications).toBe(1);
  });

  it('следующий успешно применённый апдейт причину снимает', async () => {
    let next: unknown = tooLarge();
    const harness = createHarness({ overrides: { receiveUpdate: async () => next } });

    await harness.controller.activate(activation());

    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().documentLimit).not.toBeNull();

    next = { applied: true, seq: 1 };
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([2]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();

    expect(harness.controller.getView().documentLimit).toBeNull();
  });

  it('повторный такой же отказ оставляет причину, карантин её не трогает', async () => {
    let next: unknown = tooLarge();
    const harness = createHarness({ overrides: { receiveUpdate: async () => next } });

    await harness.controller.activate(activation());

    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();

    const expected = {
      reason: 'DOCUMENT_TOO_LARGE',
      limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
    };

    next = tooLarge();
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([2]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().documentLimit).toEqual(expected);

    // Карантин — не успешное применение: причина остаётся, пока апдейт не применён.
    next = { applied: false, quarantined: true, seq: 2, reason: 'GENERATION_MISMATCH' };
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([3]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().documentLimit).toEqual(expected);

    // Пустой исход порта — тоже «ничего не применилось»: причину не ставит и не снимает.
    next = undefined;
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([4]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().documentLimit).toEqual(expected);
  });
});

describe('createNoteSession: устойчивость к дефектам портов', () => {
  it('бросающий порт realtime не превращается в unhandled rejection', async () => {
    const harness = createHarness({
      overrides: {
        realtime: {
          open: () => {
            throw new Error('socket URL is broken');
          },
          close: () => undefined,
        },
      },
    });

    await expect(harness.controller.activate(activation())).resolves.toBeUndefined();

    const view = harness.controller.getView();
    expect(view.error).toContain('socket URL is broken');
    expect(view.connection).toBe('offline');
    // Контент уже показан: дефект соединения не отбирает документ.
    expect(view.phase).toBe('ready');
  });

  it('чек-лист не читает и не создаёт корень body (AD-43)', async () => {
    const doc = new Y.Doc();
    doc.getText('title').insert(0, 'Список дел');
    const harness = createHarness({
      note: { noteId: 'n1', noteType: 'CHECKLIST', generation: 1 },
      doc,
    });

    await harness.controller.activate(activation());

    expect(doc.share.has('body')).toBe(false);
    expect(harness.controller.getView().blocks).toEqual([]);
    expect(harness.controller.getView().title).toBe('Список дел');
  });

  it('уход с экрана во время загрузки не оставляет документ и сокет', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const harness = createHarness({
      overrides: {
        readNote: async () => {
          await gate;

          return NOTE;
        },
      },
    });

    const pending = harness.controller.activate(activation());
    harness.controller.deactivate();
    release();
    await pending;

    expect(harness.controller.getView().phase).toBe('idle');
    expect(harness.documents).toHaveLength(0);
    expect(harness.realtime.opens).toHaveLength(0);
    expect(harness.openNoteIds).toEqual(['n1', null]);
  });
});

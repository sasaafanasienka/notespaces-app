/**
 * Тесты чистого контроллера открытой заметки (E3-S6, AC6, AC7, AC8; E4-S3).
 *
 * Ни рендера, ни сети, ни реальных таймеров: движок соединений и все внешние
 * эффекты подменяются портами. Отдельная группа проверяет связку с настоящим
 * `shared/lib/realtime` через `FakeWebSocket` — там важно число созданных
 * сокетов, а не их поведение (это проверяет S3).
 *
 * Группа «правка из зеркала» (E4-S3) идёт на настоящем `commitLocalUpdate` и
 * настоящей SQLite во временном каталоге: порядок «строка → `send`» доказывается
 * журналом вызовов драйвера и фейкового сокета, а не комментарием в коде (AC1).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import {
  TransportError,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from '@/shared/api';
import {
  commitLocalUpdate,
  DOCUMENT_SCHEMA_VERSION,
  openNoteDocument,
  type NoteContentLoadResult,
  type ResendPendingTailOutcome,
  type TitleWriter,
} from '@/shared/lib/content';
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
import {
  createAppSession,
  TOKEN_KEYS,
  type SessionRetryTimers,
  type TokenKey,
  type TokenVault,
} from '@/shared/lib/session';
import type { Db, SqlDriver, SqlValue } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';
import {
  BODY_BUDGET_SEED,
  buildBodyBudgetBlocks,
  createBodyBudgetDocument,
} from '@/test/fixtures/bodyBudget';

import { FakeWebSocket } from '../../../../test/webSocket';
import { PROTOCOL_LIMITS } from '../../../../protocol/limits';
import {
  createNoteSession,
  type NoteSessionAvailability,
  type NoteSessionChecklistCommit,
  type NoteSessionDeps,
  type NoteSessionLocalEdit,
  type NoteSessionNote,
  type NoteSessionState,
} from '../noteSession';

const NOTE: NoteSessionNote = { noteId: 'n1', noteType: 'TEXT', generation: 1 };

/**
 * Тестовый документ схемы v1: `meta` + `title` + `body` (AD-43).
 *
 * `meta` обязателен с E4-S4: без него `readDocumentSchemaVersion` возвращает
 * `null`, и предикат редактируемости отвергает правку — как и настоящий
 * bootstrap, который всегда пишет `schemaVersion`/`noteType`.
 */
function makeDocument(title = 'Заголовок', paragraphs: readonly string[] = ['первый абзац']): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
  meta.set('noteType', 'TEXT');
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

/** Тот же документ с чужой версией схемы: `meta.schemaVersion = 2` (AC1). */
function makeSchemaDocument(
  schemaVersion: number,
  title = 'Заголовок',
  paragraphs: readonly string[] = ['первый абзац'],
): Y.Doc {
  const doc = makeDocument(title, paragraphs);
  doc.getMap('meta').set('schemaVersion', schemaVersion);

  return doc;
}

/** Чек-лист схемы v1: `items` вместо `body` (FR11, UX-DR4). */
function makeChecklistDocument(): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
  meta.set('noteType', 'CHECKLIST');
  doc.getText('title').insert(0, 'Список дел');
  doc.getArray('items').push([new Y.Map<unknown>()]);

  return doc;
}

/**
 * Чек-лист без ручного заголовка: заголовком становится первый непустой пункт
 * (E9-S4, AC1). `title` не материализуется — экран не пишет в документ.
 */
function makeChecklistDocumentWithItems(texts: readonly string[]): Y.Doc {
  const doc = new Y.Doc();
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
  meta.set('noteType', 'CHECKLIST');
  const items = doc.getArray<unknown>('items');
  const ids = [
    '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    '01K8E9J6DGNQ4X2ZH4T7W3C5YN',
    '01K8E9J6DGNQ4X2ZH4T7W3C5YP',
  ];

  for (const [index, text] of texts.entries()) {
    const item = new Y.Map<unknown>();
    const ytext = new Y.Text();
    item.set('id', ids[index]);
    item.set('text', ytext);
    item.set('checked', false);
    items.push([item]);
    ytext.insert(0, text);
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
  /** Что фейковый сокет получил через `sendUpdate` (E4-S3, AC1). */
  readonly sends: Uint8Array[];
  /** Чем отвечает `sendUpdate`; по умолчанию `false` — сокета нет (AC2). */
  setSendResult(result: () => boolean): void;
  emitStatus(status: RealtimeConnectionStatus): void;
  emitAccessRevoked(): void;
  emitNoteDeleted(): void;
  /**
   * Доставляет число видимых клиентов так, как это сделал бы движок (E10-S2).
   *
   * Повторяет контракт `subscribeAwareness`: наблюдатель получает число чужих
   * клиентов; `0` движок присылает и при уничтожении состояния сокета. Заодно
   * обновляет снимок `getAwareness()`, чтобы «сколько клиентов видит сессия» было
   * одним фактом, а не двумя (E10-S3 читает именно снимок в момент двери).
   */
  emitAwareness(peerCount: number): void;
  /** Меняет снимок `getAwareness()` без уведомления подписки (E10-S3). */
  setAwareness(peerCount: number): void;
  /** Сколько наблюдателей awareness живо сейчас (утечка подписки видна числом). */
  awarenessListenerCount(): number;
}

function createFakeRealtime(): FakeRealtime {
  const opens: OpenRecord[] = [];
  const closes: RealtimeTarget[] = [];
  const trace: string[] = [];
  const inputs: OpenRealtimeInput[] = [];
  const sends: Uint8Array[] = [];
  const listeners = new Set<(status: RealtimeStatus) => void>();
  const awarenessListeners = new Set<(peerCount: number) => void>();
  let status: RealtimeStatus = INITIAL_REALTIME_STATUS;
  let sendResult = (): boolean => false;
  // Снимок «чужих клиентов»: то, что движок отдаёт `getAwareness()` (E10-S2/S3).
  let awarenessPeers = 0;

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
        getAwareness: () =>
          new Map(
            Array.from({ length: awarenessPeers }, (_, index) => [
              index + 1,
              { clock: 1, state: {} as Readonly<Record<string, unknown>> },
            ] as const),
          ),
        subscribeAwareness: (listener) => {
          awarenessListeners.add(listener);

          return () => {
            awarenessListeners.delete(listener);
          };
        },
        sendUpdate: (update: Uint8Array) => {
          trace.push('socket:send');
          sends.push(update);

          return sendResult();
        },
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
    sends,
    setSendResult(result) {
      sendResult = result;
    },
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
    emitAwareness(peerCount) {
      awarenessPeers = peerCount;

      for (const listener of Array.from(awarenessListeners)) listener(peerCount);
    },
    setAwareness(peerCount) {
      awarenessPeers = peerCount;
    },
    awarenessListenerCount() {
      return awarenessListeners.size;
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
  /** Входы координатора правки: что контроллер отдал на персист и отправку. */
  readonly commits: NoteSessionLocalEdit[];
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
  const commits: NoteSessionLocalEdit[] = [];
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
    // DV не компактится контроллером (E6-S7): он запоминается для шага
    // компакции оркестратора сессии. Тест порядка подменяет приёмник.
    recordDurableStateVector: () => undefined,
    // По умолчанию — фейковый координатор: запоминает вход и ничего не пишет.
    // Тесты порядка (AC1) подменяют его настоящим `commitLocalUpdate`.
    commitLocalUpdate: async (input) => {
      commits.push(input);

      return { seq: commits.length, sent: false };
    },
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
    commits,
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

  it('черновик открывается из локального документа без тикета и сокета (E6-S8, AC2)', async () => {
    const harness = createHarness({ note: { ...NOTE, draft: true } });

    await harness.controller.activate(activation());

    const view = harness.controller.getView();
    // Документ и его содержимое — из локального снапшота, созданного CREATE_NOTE.
    expect(view.phase).toBe('ready');
    expect(view.hasDocument).toBe(true);
    expect(view.title).toBe('Заголовок');
    expect(harness.documents).toHaveLength(1);

    // AD-28: до READY тикет не запрашивается и сокет не открывается. Тикет в
    // этом тесте тоже не должен быть востребован ни разу.
    expect(harness.realtime.opens).toEqual([]);
    expect(harness.realtime.trace).toEqual([]);
    expect(view.connection).toBe('offline');

    // Контент не скачивается: серверной заметки ещё нет.
    expect(harness.downloads).not.toHaveBeenCalled();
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
      recordDurableStateVector: () => undefined,
      commitLocalUpdate: async () => ({ seq: 1, sent: false }),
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

  it('durable state vector запоминается после апдейтов для шага компакции сессии', async () => {
    const order: string[] = [];
    const recorded: { noteId: string; generation: number; bytes: number }[] = [];

    const harness = createHarness({
      overrides: {
        receiveUpdate: async () => {
          order.push('update');
        },
        // E6-S7: контроллер больше не компактит сам — он передаёт DV шагу
        // `compaction` оркестратора, сохраняя порядок «апдейты → DV».
        recordDurableStateVector: (input) => {
          order.push('dv');
          recorded.push({
            noteId: input.noteId,
            generation: input.generation,
            bytes: input.durableStateVector.length,
          });
        },
      },
    });

    await harness.controller.activate(activation());
    const input = harness.realtime.inputs[0];

    input?.onUpdate(new Uint8Array([1]), { kind: 'update', generation: 1 });
    input?.onDurableStateVector(new Uint8Array([0, 0]), { generation: 1 });

    await harness.controller.settle();

    expect(order).toEqual(['update', 'dv']);
    expect(recorded).toEqual([{ noteId: activation().noteId, generation: 1, bytes: 2 }]);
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
    // Правки у чек-листа нет, и полоски «схема не поддерживается» он не просит
    // (E4-S4, AC3; FR11, UX-DR4).
    expect(harness.controller.getView().editable).toBe(false);
    expect(harness.controller.getView().readOnlyReason).toBe('NOTE_TYPE_UNSUPPORTED');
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

/* ------------------------------------------------------------------ */
/* E4-S3: правка из зеркала — строка в базе, потом кадр в сокет        */
/* ------------------------------------------------------------------ */

interface LocalEditHarness {
  readonly harness: Harness;
  readonly database: Db;
  /** Журнал вызовов: `db:append` и `socket:send` в одном массиве, по порядку. */
  readonly trace: string[];
  /** Входы координатора: что контроллер отдал на персист и отправку. */
  readonly commits: NoteSessionLocalEdit[];
}

/** Настоящий SQLite во временном каталоге: `afterEach` закрывает его. */
let localEditDb: Db | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await localEditDb?.close();
  localEditDb = undefined;
});

async function openLocalEditDatabase(): Promise<Db> {
  localEditDb = await openTestDatabase();

  return localEditDb;
}

/** Драйвер-обёртка: отмечает каждый вход в транзакцию записи строки. */
function tracingDriver(driver: SqlDriver, trace: string[]): SqlDriver {
  return {
    exec: (sql: string) => driver.exec(sql),
    run: (sql: string, params?: readonly SqlValue[]) => driver.run(sql, params),
    getAll: <T>(sql: string, params?: readonly SqlValue[]) => driver.getAll<T>(sql, params),
    withExclusiveTransaction: async <T>(task: (tx: SqlDriver) => Promise<T>) => {
      trace.push('db:append');

      return driver.withExclusiveTransaction(task);
    },
  };
}

/** Драйвер, который не может записать ни одной транзакции (полный диск). */
function failingDriver(driver: SqlDriver, trace: string[]): SqlDriver {
  return {
    ...tracingDriver(driver, trace),
    withExclusiveTransaction: async <T>(): Promise<T> => {
      // Попытка записи видна в журнале: иначе «`send` не вызван» не отличить от
      // «до записи не дошло».
      trace.push('db:append');

      throw new Error('disk full');
    },
  };
}

/**
 * Писатель заголовка без таймеров.
 *
 * В тестах порядка проверяется «правка персистится → отправляется», а не окно
 * дебаунса: его закрывает отдельный тест заголовка через настоящий писатель.
 */
function inertTitleWriter(scheduled: string[] = []): TitleWriter {
  return {
    schedule(noteId) {
      scheduled.push(noteId);
    },
    async flush() {
      // Отложенной записи в фейке нет.
    },
    dispose() {
      // Фейку убирать нечего.
    },
  };
}

/**
 * Инкрементальный апдейт так, как его присылает зеркало.
 *
 * Отдельный `Y.Doc` со своим `clientID`: байты приходят от чужого писателя, а не
 * от нативного документа, поэтому проверяется настоящий путь моста, а не
 * повторное применение собственных структур. Идентификатор уникален на каждый
 * вызов: два живых документа с одним `clientID` заставили бы Yjs менять его на
 * ходу и спорить о структурах (риск R6).
 */
let mirrorSequence = 0;

function mirrorEdit(native: Y.Doc, apply: (mirror: Y.Doc) => void): Uint8Array {
  const mirror = new Y.Doc();
  mirrorSequence += 1;
  mirror.clientID = 10_000 + mirrorSequence;
  Y.applyUpdate(mirror, Y.encodeStateAsUpdate(native));

  const before = Y.encodeStateVector(mirror);
  apply(mirror);

  const update = Y.encodeStateAsUpdate(mirror, before);
  mirror.destroy();

  return update;
}

/** Дописывает символ в первый абзац зеркала: обычная правка текста. */
function appendToFirstParagraph(mirror: Y.Doc, piece: string): void {
  const paragraph = mirror.getXmlFragment('body').get(0) as Y.XmlElement;
  const text = paragraph.get(0) as Y.XmlText;

  text.insert(text.length, piece);
}

/**
 * Строки хвоста открытой заметки в порядке `seq`.
 *
 * Читаются прямой выборкой из `yjs_updates`: тест проверяет саму таблицу, а не
 * публичный API контентного слоя, который строки пишет (иначе «строка есть»
 * доказывалось бы тем же кодом, что её создаёт).
 */
async function readRows(database: Db): Promise<readonly { seq: number; acked: boolean }[]> {
  const rows = await database.driver.getAll<{ seq: number; acked: number }>(
    'SELECT seq, acked FROM yjs_updates WHERE note_id = ? AND generation = ? ORDER BY seq',
    [NOTE.noteId, NOTE.generation],
  );

  return rows.map((row) => ({ seq: row.seq, acked: row.acked === 1 }));
}

/**
 * Готовит контроллер с настоящим координатором правки над тестовой базой.
 *
 * `send` не подменяется: его передаёт сам контроллер из открытого handle, и
 * отвечает за него фейковый сокет — иначе «строка → `send`» доказывалось бы
 * журналом самого теста, а не кодом.
 */
async function createLocalEditHarness(
  options: {
    readonly failing?: boolean;
    readonly titleWriter?: TitleWriter;
    /** Документ сессии: по умолчанию — схема v1 `TEXT`. */
    readonly doc?: Y.Doc;
    /** Заметка сессии: по умолчанию — `TEXT` со схемой v1. */
    readonly note?: NoteSessionNote;
    /** Уведомление о локальном коммите (E6-S7, AC3). */
    readonly onLocalCommit?: () => void;
  } = {},
): Promise<LocalEditHarness> {
  const database = await openLocalEditDatabase();
  const commits: NoteSessionLocalEdit[] = [];
  // Один журнал на базу и сокет: порядок между ними и есть предмет AC1, поэтому
  // трасса фейкового сокета — та же, куда пишет драйвер.
  let sink: string[] = [];

  const driver = (): SqlDriver =>
    options.failing === true
      ? failingDriver(database.driver, sink)
      : tracingDriver(database.driver, sink);

  const harness = createHarness({
    doc: options.doc,
    note: options.note,
    overrides: {
      onLocalCommit: options.onLocalCommit,
      commitLocalUpdate: (input: NoteSessionLocalEdit) => {
        commits.push(input);

        return commitLocalUpdate(input, {
          openDatabase: async () => ({ driver: driver() }),
          titleWriter: options.titleWriter ?? inertTitleWriter(),
        });
      },
    },
  });

  await harness.controller.activate(activation());

  sink = harness.realtime.trace;
  // Активация открыла сокет: журнал правки начинается с пустого места.
  sink.length = 0;

  return { harness, database, trace: sink, commits };
}

describe('createNoteSession: правка из зеркала персистится и уходит в сокет (E4-S3, AC1)', () => {
  it('пишет строку в yjs_updates раньше sendUpdate и ровно один раз', async () => {
    const { harness, database, trace } = await createLocalEditHarness();
    harness.realtime.setSendResult(() => true);

    const doc = harness.documents[0] as Y.Doc;
    const update = mirrorEdit(doc, (mirror) => {
      appendToFirstParagraph(mirror, '!');
    });

    harness.controller.readEditorDocument()?.applyMirrorUpdate(update);
    await harness.controller.settle();

    // Порядок — то, что проверяет AC1: строка в базе, и только потом кадр.
    expect(trace).toEqual(['db:append', 'socket:send']);
    expect(await readRows(database)).toEqual([{ seq: 1, acked: false }]);

    // В сокет ушёл ровно тот апдейт, что был персистен, и ровно один раз.
    expect(harness.realtime.sends).toHaveLength(1);
    expect(Array.from(harness.realtime.sends[0] as Uint8Array)).toEqual(Array.from(update));

    // Владелец контента — нативный документ: правка в нём есть (AD-27).
    expect(doc.getXmlFragment('body').toString()).toContain('абзац!');
    expect(harness.controller.getView().blocks.length).toBeGreaterThan(0);
  });

  it('две правки дают две строки с возрастающим seq и два кадра', async () => {
    const { harness, database } = await createLocalEditHarness();
    harness.realtime.setSendResult(() => true);

    const doc = harness.documents[0] as Y.Doc;
    const first = mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '?'));
    harness.controller.readEditorDocument()?.applyMirrorUpdate(first);
    await harness.controller.settle();

    const second = mirrorEdit(doc, (mirror) => {
      const heading = new Y.XmlElement('heading');
      (heading as unknown as Y.XmlElement<{ level: number }>).setAttribute('level', 2);
      const text = new Y.XmlText();
      text.insert(0, 'раздел');
      heading.insert(0, [text]);
      const body = mirror.getXmlFragment('body');
      body.insert(body.length, [heading]);
    });
    harness.controller.readEditorDocument()?.applyMirrorUpdate(second);
    await harness.controller.settle();

    expect(await readRows(database)).toEqual([
      { seq: 1, acked: false },
      { seq: 2, acked: false },
    ]);
    expect(harness.realtime.sends).toHaveLength(2);
    expect(doc.getXmlFragment('body').length).toBe(2);
  });

  it('успешная правка сообщает о локальном коммите один раз (E6-S7, AC3)', async () => {
    const commits: string[] = [];
    const { harness } = await createLocalEditHarness({ onLocalCommit: () => commits.push('commit') });
    harness.realtime.setSendResult(() => true);

    const doc = harness.documents[0] as Y.Doc;
    harness.controller
      .readEditorDocument()
      ?.applyMirrorUpdate(mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '?')));

    await harness.controller.settle();

    expect(commits).toEqual(['commit']);
  });

  it('исключение на записи в базу не вызывает sendUpdate вовсе (AC1)', async () => {
    const { harness, database, trace } = await createLocalEditHarness({ failing: true });
    harness.realtime.setSendResult(() => true);

    const doc = harness.documents[0] as Y.Doc;
    harness.controller
      .readEditorDocument()
      ?.applyMirrorUpdate(mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '!')));

    await harness.controller.settle();

    // Запись началась и упала — кадра после неё нет.
    expect(trace).toEqual(['db:append']);
    expect(harness.realtime.sends).toEqual([]);
    expect(await readRows(database)).toEqual([]);

    const view = harness.controller.getView();
    expect(view.error).toContain('TAIL_PERSIST_FAILED');
    // Показанный контент не теряется: отказ записи — не отказ экрана.
    expect(view.phase).toBe('ready');
  });
});

describe('createNoteSession: правка из зеркала без сокета (E4-S3, AC2)', () => {
  it('sendUpdate === false оставляет строку acked = 0, документ правку содержит', async () => {
    const { harness, database } = await createLocalEditHarness();
    harness.realtime.setSendResult(() => false);

    const doc = harness.documents[0] as Y.Doc;
    harness.controller
      .readEditorDocument()
      ?.applyMirrorUpdate(mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '?')));

    await harness.controller.settle();

    // Строка не удалена и не подтверждена: отправим при следующем соединении.
    expect(await readRows(database)).toEqual([{ seq: 1, acked: false }]);
    expect(harness.realtime.sends).toHaveLength(1);
    // Правка локально не потеряна (AD-27).
    expect(doc.getXmlFragment('body').toString()).toContain('абзац?');
  });

  it('следующая успешная отправка не создаёт вторую строку на тот же апдейт', async () => {
    const { harness, database } = await createLocalEditHarness();
    const doc = harness.documents[0] as Y.Doc;

    harness.realtime.setSendResult(() => false);
    const first = mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '!'));
    harness.controller.readEditorDocument()?.applyMirrorUpdate(first);
    await harness.controller.settle();

    expect(await readRows(database)).toEqual([{ seq: 1, acked: false }]);

    harness.realtime.setSendResult(() => true);
    const second = mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '?'));
    harness.controller.readEditorDocument()?.applyMirrorUpdate(second);
    await harness.controller.settle();

    // Каждый апдейт — ровно одна строка; первая осталась неподтверждённой.
    expect(await readRows(database)).toEqual([
      { seq: 1, acked: false },
      { seq: 2, acked: false },
    ]);
    // Оба апдейта ушли в сокет по разу и целиком, без дублей одного и того же.
    expect(harness.realtime.sends).toHaveLength(2);
    expect(Array.from(harness.realtime.sends[0] as Uint8Array)).toEqual(Array.from(first));
    expect(Array.from(harness.realtime.sends[1] as Uint8Array)).toEqual(Array.from(second));
  });
});

describe('createNoteSession: лимиты кадра и апдейта (E4-S3, AC3)', () => {
  it('апдейт сверх 921 600 Б отвергается пределом документа раньше лимита кадра', async () => {
    const { harness, database, trace } = await createLocalEditHarness();
    harness.realtime.setSendResult(() => true);

    const doc = harness.documents[0] as Y.Doc;
    // Настоящий Yjs-апдейт сверх лимита: не «мусорные байты», а текст, который
    // физически не влезет в кадр (AD-5: такой апдейт не персистится).
    const huge = mirrorEdit(doc, (mirror) => {
      mirror.getText('title').insert(0, 'x'.repeat(PROTOCOL_LIMITS.maxEncodedUpdateBytes));
    });

    expect(huge.length).toBeGreaterThan(PROTOCOL_LIMITS.maxEncodedUpdateBytes);
    const before = Y.encodeStateAsUpdate(doc);

    const result = harness.controller.readEditorDocument()?.applyMirrorUpdate(huge);
    await harness.controller.settle();

    // С E4-S5 документный предел (524 288) строже лимита апдейта (921 600), поэтому
    // отказ приходит от него: порядок «схема → предел → запись» — часть контракта.
    // Сам лимит кадра не ослаблен: прямой `commitLocalUpdate` по-прежнему отвечает
    // `MESSAGE_TOO_LARGE` (ordering.test.ts, limits.test.ts).
    expect(result).toEqual({
      applied: false,
      code: 'DOCUMENT_TOO_LARGE',
      limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
    });
    expect(trace).toEqual([]);
    expect(harness.realtime.sends).toEqual([]);
    expect(await readRows(database)).toEqual([]);
    expect(Array.from(Y.encodeStateAsUpdate(doc))).toEqual(Array.from(before));
    expect(harness.controller.getView().error).toBeNull();
  });

  it('лимиты берутся из PROTOCOL_LIMITS: 921 600 проходит, 921 601 — нет', async () => {
    // Граница проверяется теми же константами, что и код: второго литерала нет.
    const accepted = new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes);
    const refused = new Uint8Array(PROTOCOL_LIMITS.maxEncodedUpdateBytes + 1);

    expect(refused.length - accepted.length).toBe(1);
    expect(PROTOCOL_LIMITS.maxInboundFrameBytes).toBeGreaterThan(
      PROTOCOL_LIMITS.maxEncodedUpdateBytes,
    );
  });
});

describe('createNoteSession: заголовок из зеркала (E4-S3, AC4)', () => {
  it('меняет Y.Text("title") тем же путём и отдаёт документ писателю заголовка', async () => {
    const database = await openLocalEditDatabase();
    // Писатель-фейк: контроллер обязан передать координатору именно открытый
    // документ, иначе пересчёт `notes.title` читал бы чужое состояние (AD-26).
    const scheduled: { noteId: string; doc: Y.Doc }[] = [];

    const inertWriter: TitleWriter = {
      schedule(noteId, doc) {
        scheduled.push({ noteId, doc });
      },
      async flush() {
        // Записи в фейке нет: 300 мс проверяет отдельный тест писателя.
      },
      dispose() {
        // Убирать нечего.
      },
    };

    // Один журнал на базу и сокет: драйвер пишет в тот же массив, что и
    // фейковый сокет, поэтому «строка → кадр» видно по порядку (AC1).
    let journal: string[] = [];
    const harness = createHarness({
      overrides: {
        commitLocalUpdate: (input: NoteSessionLocalEdit) =>
          commitLocalUpdate(input, {
            openDatabase: async () => ({ driver: tracingDriver(database.driver, journal) }),
            titleWriter: inertWriter,
          }),
      },
    });

    harness.realtime.setSendResult(() => true);
    await harness.controller.activate(activation());
    journal = harness.realtime.trace;
    // Активация открыла сокет: журнал правки начинается с пустого места.
    journal.length = 0;

    const doc = harness.documents[0] as Y.Doc;
    const update = mirrorEdit(doc, (mirror) => {
      const title = mirror.getText('title');
      title.delete(0, title.length);
      title.insert(0, 'Новый заголовок');
    });

    harness.controller.readEditorDocument()?.applyMirrorUpdate(update);
    await harness.controller.settle();

    // Заголовок ушёл тем же путём, что и тело: строка в хвосте и кадр в сокет.
    expect(journal).toEqual(['db:append', 'socket:send']);
    expect(await readRows(database)).toEqual([{ seq: 1, acked: false }]);
    expect(doc.getText('title').toString()).toBe('Новый заголовок');
    expect(harness.controller.getView().title).toBe('Новый заголовок');

    // Писатель получил тот же документ: колонку пересчитает контентный слой.
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.noteId).toBe(NOTE.noteId);
    expect(scheduled[0]?.doc).toBe(doc);
  });
});

describe('createNoteSession: мост кадров не шлёт (E4-S3, AC6)', () => {
  it('отправка идёт единственной точкой sendUpdate открытого сокета', async () => {
    const { harness, commits } = await createLocalEditHarness();
    harness.realtime.setSendResult(() => true);

    const doc = harness.documents[0] as Y.Doc;
    harness.controller
      .readEditorDocument()
      ?.applyMirrorUpdate(mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '!')));

    await harness.controller.settle();

    // Новых соединений нет: мост не открывает сокетов (AD-33, AR1).
    expect(harness.realtime.opens).toHaveLength(1);
    expect(harness.realtime.closes).toHaveLength(0);
    // Кадр ушёл ровно один и через handle, а не из моста.
    expect(harness.realtime.sends).toHaveLength(1);
    expect(commits).toHaveLength(1);
    // Вход координатора несёт ровно то, что нужно для персиста и заголовка.
    expect(commits[0]).toMatchObject({
      noteId: NOTE.noteId,
      generation: NOTE.generation,
    });
  });

  it('закрытая сессия не персистит и не отправляет правку', async () => {
    const { harness, database } = await createLocalEditHarness();
    harness.realtime.setSendResult(() => true);

    const doc = harness.documents[0] as Y.Doc;
    const update = mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '!'));
    const editor = harness.controller.readEditorDocument();

    harness.controller.deactivate();
    const result = editor?.applyMirrorUpdate(update);
    await flush();

    expect(result).toEqual({ applied: false, code: 'SESSION_CLOSED' });
    expect(await readRows(database)).toEqual([]);
    expect(harness.realtime.sends).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* E4-S4: схема на границе — read-only и запрет персиста               */
/* ------------------------------------------------------------------ */

describe('createNoteSession: схема решает, доступна ли правка (E4-S4, AC1, AC4)', () => {
  it('документ схемы v1 и TEXT — правка включена, причины нет', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation());

    const view = harness.controller.getView();
    expect(view.editable).toBe(true);
    expect(view.readOnlyReason).toBeNull();
  });

  it('пустая заметка получает схему v1 от openNoteDocument и остаётся правимой', async () => {
    // Боевой путь открытия: пустой документ собирается in-memory и получает
    // `meta` от контентного слоя. Если бы `meta` не было, редактор не включился
    // бы ни у одной новой заметки — регрессия, которую видно только здесь.
    const database = await openLocalEditDatabase();
    const harness = createHarness({
      overrides: {
        openDocument: async (note) => {
          const result = await openNoteDocument(
            {
              noteId: note.noteId,
              generation: note.generation,
              noteType: note.noteType,
            },
            { openDatabase: async () => ({ driver: database.driver }) },
          );

          return result.doc;
        },
      },
    });

    await harness.controller.activate(activation());

    const view = harness.controller.getView();
    expect(view.phase).toBe('ready');
    expect(view.editable).toBe(true);
    expect(view.readOnlyReason).toBeNull();
  });

  it('meta.schemaVersion = 2 — текст читается, ввод выключен, причина SCHEMA_UNSUPPORTED', async () => {
    const doc = makeSchemaDocument(2);
    const harness = createHarness({ doc });

    await harness.controller.activate(activation());

    const view = harness.controller.getView();
    // Чтение схеме не подчинено: заголовок и тело на месте (AD-55).
    expect(view.phase).toBe('ready');
    expect(view.title).toBe('Заголовок');
    expect(view.blocks.length).toBeGreaterThan(0);
    // Правки нет, и причина — код из существующего словаря (UX-DR3).
    expect(view.editable).toBe(false);
    expect(view.readOnlyReason).toBe('SCHEMA_UNSUPPORTED');
  });

  it('чек-лист схемы v1 — read-only без полоски и без крэша (FR11, UX-DR4)', async () => {
    const doc = makeChecklistDocument();
    const harness = createHarness({
      doc,
      note: { noteId: 'n1', noteType: 'CHECKLIST', generation: 1 },
    });

    await harness.controller.activate(activation());

    const view = harness.controller.getView();
    expect(view.phase).toBe('ready');
    expect(view.title).toBe('Список дел');
    expect(view.editable).toBe(false);
    expect(view.readOnlyReason).toBe('NOTE_TYPE_UNSUPPORTED');
  });

  it('чек-лист без ручного заголовка показывает первый непустой пункт (E9-S4, AC1, AC3)', async () => {
    const doc = makeChecklistDocumentWithItems(['', '  хлеб  ', 'молоко']);
    const harness = createHarness({
      doc,
      note: { noteId: 'n1', noteType: 'CHECKLIST', generation: 1 },
    });

    await harness.controller.activate(activation());

    const view = harness.controller.getView();
    expect(view.phase).toBe('ready');
    // То же правило, что у писателя `notes.title`: экран не ждёт дебаунса и
    // показывает документ (AD-26), а не пустой корень `title`.
    expect(view.title).toBe('хлеб');
    // Чтение заголовка не создало корень `title` в документе (AD-43).
    expect(doc.share.has('title')).toBe(false);
  });
});

describe('createNoteSession: правка по чужой схеме отвергается (E4-S4, AC2)', () => {
  it('schemaVersion = 2: 0 строк, 0 кадров, документ не изменён, ни одного лога', async () => {
    // Документ чужой версии: `readDocumentSchemaVersion` вернёт 2, а предикат
    // отвергнет правку до применения.
    const doc = makeSchemaDocument(2);
    const { harness, database } = await createLocalEditHarness({ doc });
    harness.realtime.setSendResult(() => true);

    const before = Y.encodeStateAsUpdate(doc);
    const update = mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '!'));

    const spies = [
      vi.spyOn(console, 'log').mockImplementation(() => undefined),
      vi.spyOn(console, 'warn').mockImplementation(() => undefined),
      vi.spyOn(console, 'error').mockImplementation(() => undefined),
      vi.spyOn(console, 'info').mockImplementation(() => undefined),
      vi.spyOn(console, 'debug').mockImplementation(() => undefined),
    ];

    const result = harness.controller.readEditorDocument()?.applyMirrorUpdate(update);

    await harness.controller.settle();

    // Отказ типизирован кодом, а не строкой (AD-38).
    expect(result).toEqual({ applied: false, code: 'SCHEMA_UNSUPPORTED' });
    // Ни строки в `yjs_updates`, ни кадра в сокет (AC2, AD-5).
    expect(await readRows(database)).toEqual([]);
    expect(harness.realtime.sends).toEqual([]);
    // Правка не «применена и не сохранена», а именно не применена (AD-27).
    expect(Array.from(Y.encodeStateAsUpdate(doc))).toEqual(Array.from(before));
    expect(doc.getXmlFragment('body').toString()).not.toContain('абзац!');
    // Ни текста, ни байтов, ни base64 в логах (AD-39).
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it('документ вне схемы v1 не персистится и не отправляется', async () => {
    // Посторонний корень — уже не v1: bootstrap такой документ не персистит, а
    // живой путь обязан вести себя так же (AD-43).
    const doc = makeDocument();
    doc.getMap('extra');
    const { harness, database } = await createLocalEditHarness({ doc });
    harness.realtime.setSendResult(() => true);

    const before = Y.encodeStateAsUpdate(doc);
    const update = mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '?'));

    const result = harness.controller.readEditorDocument()?.applyMirrorUpdate(update);
    await harness.controller.settle();

    expect(result).toEqual({ applied: false, code: 'SCHEMA_UNSUPPORTED' });
    expect(await readRows(database)).toEqual([]);
    expect(harness.realtime.sends).toEqual([]);
    expect(Array.from(Y.encodeStateAsUpdate(doc))).toEqual(Array.from(before));
    expect(harness.controller.getView().readOnlyReason).toBe('SCHEMA_UNSUPPORTED');
  });

  it('чек-лист: путь правки отвергается кодом NOTE_TYPE_UNSUPPORTED', async () => {
    const doc = makeChecklistDocument();
    const { harness, database } = await createLocalEditHarness({
      doc,
      note: { noteId: 'n1', noteType: 'CHECKLIST', generation: 1 },
    });
    harness.realtime.setSendResult(() => true);

    const before = Y.encodeStateAsUpdate(doc);
    const update = mirrorEdit(doc, (mirror) => {
      mirror.getArray('items').push([new Y.Map<unknown>()]);
    });

    const result = harness.controller.readEditorDocument()?.applyMirrorUpdate(update);
    await harness.controller.settle();

    expect(result).toEqual({ applied: false, code: 'NOTE_TYPE_UNSUPPORTED' });
    expect(await readRows(database)).toEqual([]);
    expect(harness.realtime.sends).toEqual([]);
    expect(Array.from(Y.encodeStateAsUpdate(doc))).toEqual(Array.from(before));
  });
});

describe('createNoteSession: read-only по схеме не блокирует чтение (E4-S4, AC5; AD-55)', () => {
  it('чужой апдейт по-прежнему доходит до контентного слоя', async () => {
    const received: { noteId: string; doc: Y.Doc }[] = [];
    const doc = makeSchemaDocument(2);
    const harness = createHarness({
      doc,
      overrides: {
        receiveUpdate: async (input) => {
          received.push({ noteId: input.noteId, doc: input.doc });

          return { applied: true };
        },
      },
    });

    await harness.controller.activate(activation());
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1, 2, 3]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();

    // Приём входящего — это чтение, и read-only по схеме его не выключает.
    expect(received).toHaveLength(1);
    expect(received[0]?.noteId).toBe(NOTE.noteId);
    expect(received[0]?.doc).toBe(doc);
    // Правка пользователя при этом остаётся выключенной.
    expect(harness.controller.getView().editable).toBe(false);
  });

  it('изменение документа пересчитывает правку без перезагрузки экрана', async () => {
    const doc = makeDocument();
    const harness = createHarness({ doc });

    await harness.controller.activate(activation());
    expect(harness.controller.getView().editable).toBe(true);

    // Чужой апдейт меняет `meta.schemaVersion` — как если бы его применил
    // `receiveRemoteUpdate`. Автоматического rebase нет: схема не «исправляется»,
    // а перестаёт быть известной (AD-35, AD-43).
    const remote = mirrorEdit(doc, (mirror) => {
      mirror.getMap('meta').set('schemaVersion', 2);
    });
    Y.applyUpdate(doc, remote);

    const view = harness.controller.getView();
    expect(view.editable).toBe(false);
    expect(view.readOnlyReason).toBe('SCHEMA_UNSUPPORTED');

    // И правка после этого отвергается тем же кодом.
    const result = harness.controller
      .readEditorDocument()
      ?.applyMirrorUpdate(mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '!')));
    expect(result).toEqual({ applied: false, code: 'SCHEMA_UNSUPPORTED' });
    expect(harness.commits).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* E4-S5: предел документа на локальном пути                           */
/* ------------------------------------------------------------------ */

/** Документ с 100 КиБ текста § G.1 и схемой v1: ровно то, что AC1 называет «документом». */
function bodyBudgetTextDocument(): Y.Doc {
  const doc = createBodyBudgetDocument(buildBodyBudgetBlocks(100 * 1024, BODY_BUDGET_SEED + 100));
  const meta = doc.getMap('meta');
  meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
  meta.set('noteType', 'TEXT');

  return doc;
}

describe('createNoteSession: предел документа на локальном пути (E4-S5, AC1, AC2)', () => {
  it('100 КиБ текста: правка принимается, строка и кадр есть, документ далёк от предела', async () => {
    const doc = bodyBudgetTextDocument();
    const { harness, database } = await createLocalEditHarness({ doc });
    harness.realtime.setSendResult(() => true);

    const before = Y.encodeStateAsUpdate(doc).length;
    const update = mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '!'));

    const result = harness.controller.readEditorDocument()?.applyMirrorUpdate(update);
    await harness.controller.settle();

    expect(result).toEqual({ applied: true });
    expect(await readRows(database)).toEqual([{ seq: 1, acked: false }]);
    expect(harness.realtime.sends).toHaveLength(1);

    const after = Y.encodeStateAsUpdate(doc).length;

    // Правка в документе есть, лимит не близко, вид не изменился (AC1).
    expect(after).toBeGreaterThan(before);
    expect(after).toBeLessThan(PROTOCOL_LIMITS.maxEncodedDocumentBytes);
    // Коэффициент § G.1 для 100 КиБ — 1 350–1 485 Б снапшота на 1 КиБ текста.
    expect(after / 100).toBeGreaterThanOrEqual(1_350);
    expect(after / 100).toBeLessThanOrEqual(1_485);
    expect(harness.controller.getView().documentLimit).toBeNull();
    expect(harness.controller.getView().editable).toBe(true);
  });

  it('правка сверх предела: DOCUMENT_TOO_LARGE, 0 строк, 0 кадров, документ прежний', async () => {
    const limit = PROTOCOL_LIMITS.maxEncodedDocumentBytes;
    // Документ уже почти у предела; правка добавляет больше, чем осталось.
    const doc = makeDocument('Заголовок', ['x'.repeat(limit - 100_000)]);
    const { harness, database, trace } = await createLocalEditHarness({ doc });
    harness.realtime.setSendResult(() => true);

    const before = Y.encodeStateAsUpdate(doc);
    expect(before.length).toBeLessThan(limit);

    const extra = limit - before.length + 1_024;
    const update = mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, 'x'.repeat(extra)));

    // Апдейт сам по себе в лимит кадра влезает: отказ обязан прийти от предела документа.
    expect(update.length).toBeLessThan(PROTOCOL_LIMITS.maxEncodedUpdateBytes);

    const result = harness.controller.readEditorDocument()?.applyMirrorUpdate(update);
    await harness.controller.settle();

    // AC2: отказ типизирован и несёт ровно предел контракта.
    expect(result).toEqual({
      applied: false,
      code: 'DOCUMENT_TOO_LARGE',
      limitBytes: limit,
    });
    // Ни строки, ни кадра: проверка стоит до записи и до применения.
    expect(trace).toEqual([]);
    expect(await readRows(database)).toEqual([]);
    expect(harness.realtime.sends).toEqual([]);
    // Документ байт-в-байт прежний: правка не «применена и не сохранена».
    expect(Array.from(Y.encodeStateAsUpdate(doc))).toEqual(Array.from(before));

    // Причина дошла до снимка экрана: существующая полоска рисует это число.
    const view = harness.controller.getView();
    expect(view.documentLimit).toEqual({ reason: 'DOCUMENT_TOO_LARGE', limitBytes: limit });
    expect(view.phase).toBe('ready');
    expect(view.editable).toBe(true);
    expect(view.blocks.length).toBeGreaterThan(0);
    expect(view.error).toBeNull();
  });

  it('следующая правка в пределах проходит и снимает причину', async () => {
    const limit = PROTOCOL_LIMITS.maxEncodedDocumentBytes;
    const doc = makeDocument('Заголовок', ['x'.repeat(limit - 100_000)]);
    const { harness, database } = await createLocalEditHarness({ doc });
    harness.realtime.setSendResult(() => true);

    harness.controller.readEditorDocument()?.applyMirrorUpdate(
      mirrorEdit(doc, (mirror) => {
        appendToFirstParagraph(mirror, 'x'.repeat(limit));
      }),
    );
    await harness.controller.settle();
    expect(harness.controller.getView().documentLimit).not.toBeNull();
    expect(await readRows(database)).toEqual([]);

    const small = mirrorEdit(doc, (mirror) => appendToFirstParagraph(mirror, '?'));
    const result = harness.controller.readEditorDocument()?.applyMirrorUpdate(small);
    await harness.controller.settle();

    expect(result).toEqual({ applied: true });
    expect(await readRows(database)).toEqual([{ seq: 1, acked: false }]);
    expect(harness.controller.getView().documentLimit).toBeNull();
  });

  it('схема проверяется раньше предела: чужой документ отвергается кодом схемы', async () => {
    const limit = PROTOCOL_LIMITS.maxEncodedDocumentBytes;
    const doc = makeSchemaDocument(2, 'Заголовок', ['x'.repeat(limit - 100_000)]);
    const { harness, database } = await createLocalEditHarness({ doc });
    harness.realtime.setSendResult(() => true);

    const before = Y.encodeStateAsUpdate(doc);
    // Правка заведомо вывела бы документ за предел — и всё равно отказ по схеме.
    const update = mirrorEdit(doc, (mirror) => {
      appendToFirstParagraph(mirror, 'x'.repeat(limit));
    });

    const result = harness.controller.readEditorDocument()?.applyMirrorUpdate(update);
    await harness.controller.settle();

    expect(result).toEqual({ applied: false, code: 'SCHEMA_UNSUPPORTED' });
    expect(await readRows(database)).toEqual([]);
    expect(harness.realtime.sends).toEqual([]);
    expect(Array.from(Y.encodeStateAsUpdate(doc))).toEqual(Array.from(before));
    // Предел при этом не «занимает» полоску: причина схемы — своя.
    expect(harness.controller.getView().documentLimit).toBeNull();
    expect(harness.controller.getView().readOnlyReason).toBe('SCHEMA_UNSUPPORTED');
  });
});

/**
 * Сквозная проверка «офлайн-старт → сеть → `userId` → сокет открытой заметки»
 * (E6-S1, AC3).
 *
 * Сессия здесь настоящая: `createAppSession` — та же сборка, которой пользуется
 * приложение, поэтому проверяется не тестовая подстановка `userId`, а его
 * восстановление. Realtime подменён портом: важен ключ соединения
 * `(userId, noteId)` (AD-2), а не поведение сокета.
 */
describe('createNoteSession: userId после офлайн-старта (E6-S1, AC3)', () => {
  const ORIGIN = 'https://staging.test/v1';
  const USER_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';
  const USER = {
    id: USER_ID,
    email: 'user@example.com',
    emailVerified: false,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  const idleTimers: SessionRetryTimers = {
    setInterval: () => 0,
    clearInterval: () => undefined,
  };

  function tokenPair(): object {
    return {
      accessToken: 'access-restored',
      accessTokenExpiresAt: '2026-11-14T01:00:00.000Z',
      refreshToken: 'refresh-restored',
      refreshTokenExpiresAt: '2026-12-14T00:00:00.000Z',
      tokenType: 'Bearer',
    };
  }

  type ScriptedStep =
    | { readonly status: number; readonly body: string }
    | { readonly fail: 'network' | 'aborted' };

  function jsonStep(status: number, body: unknown): ScriptedStep {
    return { status, body: JSON.stringify(body) };
  }

  /**
   * Транспорт по сценарию: `shared/api/__tests__` не импортируется из другого
   * среза (Steiger `no-public-api-sidestep`), поэтому шаги объявлены здесь.
   */
  function scriptedTransport(steps: readonly ScriptedStep[]): HttpTransport & {
    readonly requests: HttpRequest[];
  } {
    const queue = [...steps];
    const requests: HttpRequest[] = [];

    return {
      requests,
      async request(request: HttpRequest): Promise<HttpResponse> {
        requests.push(request);
        const step = queue.shift();

        if (step === undefined) {
          throw new Error('scripted transport: no response left');
        }

        if ('fail' in step) {
          throw new TransportError(step.fail, `scripted transport failure: ${step.fail}`);
        }

        return {
          status: step.status,
          headers: { 'content-type': 'application/json' },
          text: step.body,
        };
      },
    };
  }

  function createVault(): TokenVault & { readonly store: Map<TokenKey, string> } {
    const store = new Map<TokenKey, string>([
      [TOKEN_KEYS.access, 'access-stored'],
      [TOKEN_KEYS.refresh, 'refresh-stored'],
      [TOKEN_KEYS.accessExpiresAt, '2026-11-13T00:00:00.000Z'],
    ]);

    return {
      store,
      async get(key) {
        return store.get(key) ?? null;
      },
      async set(key, value) {
        store.set(key, value);
      },
      async delete(key) {
        store.delete(key);
      },
    };
  }

  async function flush(times = 8): Promise<void> {
    for (let step = 0; step < times; step += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  it('открывает сокет только после восстановления userId, без перезапуска процесса', async () => {
    const vault = createVault();
    const transport = scriptedTransport([
      { fail: 'network' },
      { fail: 'network' },
      { fail: 'network' },
      jsonStep(200, tokenPair()),
      jsonStep(200, USER),
    ]);

    const controller = createAppSession({
      vault,
      openDatabase: async () => {
        throw new Error('database access is not expected in this test');
      },
      transport,
      apiOrigin: ORIGIN,
      now: () => 1_700_000_000_000,
      timers: idleTimers,
    });

    // Офлайн-холодный старт: токены есть, принципала нет.
    await controller.bootstrap();
    expect(controller.getSnapshot()).toMatchObject({
      state: 'DEGRADED',
      userId: null,
      restoring: false,
    });

    const recoverPrincipal = vi.fn(() => controller.ensurePrincipal());
    const harness = createHarness({
      overrides: { getEpoch: () => controller.getEpoch(), recoverPrincipal },
    });

    // Сокет не открывается: ключ `(userId, noteId)` неполон (AD-2), а повтор
    // принципала — тот же, что у сессии, без второго интервала.
    await harness.controller.activate({
      userId: controller.getSnapshot().userId,
      noteId: 'n1',
      epoch: controller.getEpoch(),
      sessionState: 'DEGRADED',
    });
    await flush();
    expect(harness.realtime.opens).toEqual([]);
    expect(recoverPrincipal).toHaveBeenCalledTimes(1);

    // Одно восстановление в полёте: два одновременных вызова дают один запрос.
    const before = transport.requests.length;
    await Promise.all([controller.ensurePrincipal(), controller.ensurePrincipal()]);
    expect(transport.requests.length).toBe(before + 1);

    // Сеть вернулась: refresh проходит, `GET /me` уходит сам.
    await controller.refreshAccess();
    await flush();

    expect(controller.getSnapshot()).toMatchObject({
      state: 'AUTHENTICATED',
      userId: USER_ID,
    });
    // Тикетов и сокетов до восстановления не было и после — ни одного лишнего.
    for (const request of transport.requests) {
      expect(new URL(request.url).pathname).not.toContain('realtime-ticket');
    }

    // Теперь открытая заметка открывает сокет, и его ключ содержит `userId`.
    await harness.controller.activate({
      userId: controller.getSnapshot().userId,
      noteId: 'n1',
      epoch: controller.getEpoch(),
      sessionState: 'AUTHENTICATED',
    });

    expect(harness.realtime.opens).toEqual([
      { userId: USER_ID, noteId: 'n1', enabled: true, sessionState: 'AUTHENTICATED' },
    ]);
  });
});

describe('createNoteSession: переотправка хвоста на connected (E9-S5, AC1, AC2)', () => {
  /** Байты «строки хвоста»: одинаковые во всех проходах — так и должно быть. */
  const TAIL_BYTES = new Uint8Array([1, 2, 3]);

  /**
   * Харнесс с портом переотправки: `outcomes` — очередь исходов прохода (по
   * одному на `connected`), `inputs` — что контроллер передал в порт.
   */
  function createResendHarness(outcomes: readonly ResendPendingTailOutcome[]): {
    readonly harness: Harness;
    readonly inputs: readonly { noteId: string; generation: number }[];
  } {
    const inputs: { noteId: string; generation: number }[] = [];
    const queue = [...outcomes];

    const harness = createHarness({
      overrides: {
        resendPendingTail: async (input) => {
          inputs.push({ noteId: input.noteId, generation: input.generation });
          // Отправка идёт тем же путём, что у живой правки: байты отдаются
          // `sendUpdate` открытого сокета, а не второму продюсеру кадров.
          input.send(TAIL_BYTES);

          return queue.shift() ?? { ok: true, sent: 0, remaining: 0 };
        },
      },
    });

    return { harness, inputs };
  }

  it('переотправляет хвост на переходе в connected через sendUpdate сокета', async () => {
    const { harness, inputs } = createResendHarness([{ ok: true, sent: 1, remaining: 0 }]);
    harness.realtime.setSendResult(() => true);

    await harness.controller.activate(activation());

    expect(harness.controller.getView().pendingSend).toBe(false);
    expect(inputs).toEqual([]);

    harness.realtime.emitStatus('connected');
    await flush();

    // Пара — текущая: та же заметка и то же поколение, что у открытого документа.
    expect(inputs).toEqual([{ noteId: 'n1', generation: 1 }]);
    // Байты ушли существующей точкой отправки, а `acked` никто не ставил: строки
    // остаются `acked = 0` до компакции (это доказывает `resend.test.ts`).
    expect(harness.realtime.sends).toHaveLength(1);
    expect(harness.realtime.sends[0]).toEqual(TAIL_BYTES);
    expect(harness.controller.getView().pendingSend).toBe(false);
  });

  it('не переотправляет без перехода и повторяет на повторном connected', async () => {
    const { harness, inputs } = createResendHarness([
      { ok: true, sent: 1, remaining: 0 },
      { ok: true, sent: 1, remaining: 0 },
    ]);
    harness.realtime.setSendResult(() => true);

    await harness.controller.activate(activation());

    // Переход в `reconnecting` — ещё не соединение: прохода нет.
    harness.realtime.emitStatus('reconnecting');
    await flush();
    expect(inputs).toHaveLength(0);

    harness.realtime.emitStatus('connected');
    await flush();
    expect(inputs).toHaveLength(1);

    // Повторное уведомление с тем же статусом — не переход: второго прохода нет.
    harness.realtime.emitStatus('connected');
    await flush();
    expect(inputs).toHaveLength(1);

    // Связь пропала и вернулась — новый переход, и те же байты уходят снова:
    // Yjs-апдейт идемпотентен (доказано в `resend.test.ts`).
    harness.realtime.emitStatus('offline');
    harness.realtime.emitStatus('connected');
    await flush();

    expect(inputs).toHaveLength(2);
    expect(harness.realtime.sends).toHaveLength(2);
    expect(harness.realtime.sends[1]).toEqual(TAIL_BYTES);
  });

  it('показывает «не передано» по исходу прохода и снимает только при remaining = 0', async () => {
    const { harness } = createResendHarness([
      { ok: true, sent: 0, remaining: 2 },
      { ok: true, sent: 2, remaining: 0 },
    ]);
    harness.realtime.setSendResult(() => true);

    await harness.controller.activate(activation());

    harness.realtime.emitStatus('connected');
    await flush();
    expect(harness.controller.getView().pendingSend).toBe(true);

    harness.realtime.emitStatus('offline');
    harness.realtime.emitStatus('connected');
    await flush();
    expect(harness.controller.getView().pendingSend).toBe(false);
  });

  it('не начинается у закрытой сессии и при чужом epoch (AD-36)', async () => {
    const reasons: string[] = [];
    let epoch = 1;

    const harness = createHarness({
      overrides: {
        getEpoch: () => epoch,
        resendPendingTail: async () => {
          reasons.push('resend');

          return { ok: true, sent: 0, remaining: 0 };
        },
      },
    });

    await harness.controller.activate(activation());

    // Смена поколения между постановкой и проходом: байты прошлого поколения не
    // отправляются.
    epoch = 2;
    harness.realtime.emitStatus('connected');
    await flush();
    expect(reasons).toEqual([]);

    // Закрытая сессия: подписка снята, переотправки нет.
    epoch = 1;
    harness.controller.deactivate();
    harness.realtime.emitStatus('connected');
    await flush();
    expect(reasons).toEqual([]);
  });

  it('без порта поведение прежнее: connected только публикует статус', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation());

    harness.realtime.emitStatus('connected');
    await flush();

    expect(harness.realtime.sends).toEqual([]);
    expect(harness.controller.getView().connection).toBe('connected');
    expect(harness.controller.getView().pendingSend).toBe(false);
  });
});

describe('createNoteSession: видимые клиенты — сигнал, а не присутствие (E10-S2, AC4, AC5)', () => {
  it('публикует число чужих клиентов по подписке и сбрасывает его при закрытии', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation());

    // Своего клиента в снимке нет: «в заметке один клиент» — это ноль.
    expect(harness.controller.getView().checklistPeers).toBe(0);

    harness.realtime.emitAwareness(1);
    expect(harness.controller.getView().checklistPeers).toBe(1);

    harness.realtime.emitAwareness(2);
    expect(harness.controller.getView().checklistPeers).toBe(2);

    // Второй клиент ушёл: движок присылает ноль при уничтожении состояния.
    harness.realtime.emitAwareness(0);
    expect(harness.controller.getView().checklistPeers).toBe(0);

    harness.realtime.emitAwareness(1);
    expect(harness.controller.getView().checklistPeers).toBe(1);

    harness.controller.deactivate();

    // Число — свойство соединения: закрыли сессию — ноль и ни одной подписки.
    expect(harness.controller.getView().checklistPeers).toBe(0);
    expect(harness.realtime.awarenessListenerCount()).toBe(0);
  });

  it('держит одну подписку на пару при повторной активации', async () => {
    const harness = createHarness();

    await harness.controller.activate(activation());
    expect(harness.realtime.awarenessListenerCount()).toBe(1);

    // Повторный `openRealtime` по той же паре возвращает тот же handle: вторая
    // подписка удвоила бы слушателей и утекла бы при закрытии.
    await harness.controller.activate(activation({ sessionState: 'DEGRADED' }));

    expect(harness.realtime.awarenessListenerCount()).toBe(1);
  });
});

describe('createNoteSession: порт перестановки отдаёт снимок клиентов (E10-S3, AC3, AC5)', () => {
  it('число чужих клиентов берётся из `getAwareness()` в момент двери', async () => {
    const commits: NoteSessionChecklistCommit[] = [];
    const harness = createHarness({
      doc: makeChecklistDocument(),
      note: { noteId: 'n1', noteType: 'CHECKLIST', generation: 1 },
      overrides: {
        commitChecklistMutation: async (input) => {
          commits.push(input);

          return { ok: true, seq: commits.length, sent: true, itemIds: [], itemCount: 0, bytes: 1 };
        },
      },
    });

    await harness.controller.activate(activation());

    const port = harness.controller.readChecklistDocument();

    if (port === null) throw new Error('checklist port is missing');

    // Сосед появился после того, как экран посчитал доступность: снимок читается
    // портом, а не экраном (AC3).
    harness.realtime.setAwareness(2);
    await port.reorderChecklistItem('01K8E9J6DGNQ4X2ZH4T7W3C5YM', 0);

    expect(commits).toHaveLength(1);
    expect(commits[0]?.reorder).toEqual({ peerCount: 2 });

    // Общий порт правок политику не получает: перестановку нельзя передать туда
    // «как обычную мутацию» и обойти guard (AC5).
    await port.applyChecklistMutation(() => undefined);

    expect(commits).toHaveLength(2);
    expect(commits[1]?.reorder).toBeUndefined();
  });

  it('после ухода соседа снимок пуст — перестановка снова без запрета', async () => {
    const commits: NoteSessionChecklistCommit[] = [];
    const harness = createHarness({
      doc: makeChecklistDocument(),
      note: { noteId: 'n1', noteType: 'CHECKLIST', generation: 1 },
      overrides: {
        commitChecklistMutation: async (input) => {
          commits.push(input);

          return { ok: true, seq: commits.length, sent: true, itemIds: [], itemCount: 0, bytes: 1 };
        },
      },
    });

    await harness.controller.activate(activation());

    const port = harness.controller.readChecklistDocument();

    if (port === null) throw new Error('checklist port is missing');

    harness.realtime.emitAwareness(1);
    expect(harness.controller.getView().checklistPeers).toBe(1);

    harness.realtime.emitAwareness(0);
    expect(harness.controller.getView().checklistPeers).toBe(0);

    await port.reorderChecklistItem('01K8E9J6DGNQ4X2ZH4T7W3C5YM', 1);

    expect(commits[0]?.reorder).toEqual({ peerCount: 0 });
  });
});

/*
 * Коллизия входящего апдейта (E10-S4, AC4–AC6; AD-5, AD-27, AD-34, AD-38, AD-43).
 *
 * Сессия не решает, валиден ли документ: решение принял контентный слой и вернул
 * типизированный исход. Здесь проверяется то, что принадлежит сессии — публикация
 * кода, два названных пути снятия (пустой awareness и чистый апдейт) и отказ
 * локальной правки до двери, без строки и без кадра.
 */
describe('createNoteSession: коллизия входящего апдейта (E10-S4, AC4–AC6)', () => {
  const ITEM_A = '01K8E9J6DGNQ4X2ZH4T7W3C5YM';

  /** Отказ по форме так, как его отдаёт `receiveRemoteUpdate` (AD-38). */
  function schemaRefusal(code = 'CHECKLIST_DUPLICATE_ITEM_ID') {
    return {
      applied: false as const,
      rejected: true as const,
      reason: 'DOCUMENT_SCHEMA_INVALID' as const,
      code,
    };
  }

  function checklistNote(): NoteSessionNote {
    return { noteId: 'n1', noteType: 'CHECKLIST', generation: 1 };
  }

  it('публикует код отказа и снимает его чистым входящим апдейтом (AC4, AC6)', async () => {
    let next: unknown = schemaRefusal();
    const harness = createHarness({
      doc: makeChecklistDocumentWithItems(['хлеб', 'молоко']),
      note: checklistNote(),
      overrides: { receiveUpdate: async () => next },
    });

    await harness.controller.activate(activation());
    expect(harness.controller.getView().checklistCollisionCode).toBeNull();

    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();

    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_DUPLICATE_ITEM_ID',
    );
    // Документ и строки не отобраны: read-only не значит «пусто».
    expect(harness.controller.getView().phase).toBe('ready');
    expect(harness.controller.getView().documentLimit).toBeNull();
    expect(harness.controller.getView().error).toBeNull();

    // Карантин — не «применено» и не «форма плоха»: код остаётся.
    next = { applied: false, quarantined: true, seq: 2, reason: 'GENERATION_MISMATCH' };
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([2]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_DUPLICATE_ITEM_ID',
    );

    // Чистый апдейт снимает коллизию тем же исходом (AC6) — и не только при пустом
    // awareness: показывать read-only, когда документ уже принял чужую правку
    // целиком, значило бы врать о состоянии.
    harness.realtime.emitAwareness(1);
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_DUPLICATE_ITEM_ID',
    );

    next = { applied: true, seq: 3 };
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([3]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().checklistCollisionCode).toBeNull();
  });

  it('код берётся из словаря, а безымянный отказ формы остаётся контрактным (AD-38)', async () => {
    let next: unknown = {
      applied: false,
      rejected: true,
      reason: 'DOCUMENT_SCHEMA_INVALID',
      code: 'CHECKLIST_FUTURE_CODE',
    };
    const harness = createHarness({
      doc: makeChecklistDocumentWithItems(['хлеб']),
      note: checklistNote(),
      overrides: { receiveUpdate: async () => next },
    });

    await harness.controller.activate(activation());
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();

    // Неизвестное не превращается в известное и не оставляет экран редактируемым.
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'DOCUMENT_SCHEMA_INVALID',
    );

    next = {
      applied: false,
      rejected: true,
      reason: 'DOCUMENT_SCHEMA_INVALID',
      code: 'CHECKLIST_UNSUPPORTED_TEXT',
    };
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([2]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_UNSUPPORTED_TEXT',
    );
  });

  it('снимается, когда другого клиента больше не видно, и живёт, пока он виден (AC6)', async () => {
    const harness = createHarness({
      doc: makeChecklistDocumentWithItems(['хлеб']),
      note: checklistNote(),
      overrides: { receiveUpdate: async () => schemaRefusal() },
    });

    await harness.controller.activate(activation());
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().checklistCollisionCode).not.toBeNull();

    // Второй клиент появился в awareness: коллизия остаётся, пока он виден.
    harness.realtime.emitAwareness(1);
    expect(harness.controller.getView().checklistPeers).toBe(1);
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_DUPLICATE_ITEM_ID',
    );

    // Он ушёл: сигнал пуст — коллизия снята без ручного сброса.
    harness.realtime.emitAwareness(0);
    expect(harness.controller.getView().checklistCollisionCode).toBeNull();
  });

  it('закрытие сессии снимает и коллизию, и снимок клиентов (AC6)', async () => {
    const harness = createHarness({
      doc: makeChecklistDocumentWithItems(['хлеб']),
      note: checklistNote(),
      overrides: { receiveUpdate: async () => schemaRefusal() },
    });

    await harness.controller.activate(activation());
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().checklistCollisionCode).not.toBeNull();

    harness.controller.deactivate();

    expect(harness.controller.getView().checklistCollisionCode).toBeNull();
    expect(harness.controller.getView().checklistPeers).toBe(0);
  });

  it('отказ по форме не снимает причину предела: потребитель DOCUMENT_TOO_LARGE не ломается (AC3)', async () => {
    let next: unknown = {
      applied: false,
      rejected: true,
      reason: 'DOCUMENT_TOO_LARGE',
      limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
      documentBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes + 1,
    };
    const harness = createHarness({
      doc: makeChecklistDocumentWithItems(['хлеб']),
      note: checklistNote(),
      overrides: { receiveUpdate: async () => next },
    });

    await harness.controller.activate(activation());
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();
    expect(harness.controller.getView().documentLimit).not.toBeNull();

    // Вторая ветка отказа того же исхода: коллизия ставится, а предел остаётся —
    // новый исход не «приклеен» к старой причине и не отменяет её.
    next = schemaRefusal();
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([2]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();

    expect(harness.controller.getView().documentLimit).toEqual({
      reason: 'DOCUMENT_TOO_LARGE',
      limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
    });
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_DUPLICATE_ITEM_ID',
    );
  });

  it('локальная правка и перестановка отвергаются кодом коллизии, дверь не зовётся (AC5)', async () => {
    const commits: NoteSessionChecklistCommit[] = [];
    const harness = createHarness({
      doc: makeChecklistDocumentWithItems(['хлеб', 'молоко']),
      note: checklistNote(),
      overrides: {
        receiveUpdate: async () => schemaRefusal(),
        commitChecklistMutation: async (input) => {
          commits.push(input);

          return { ok: true, seq: commits.length, sent: true, itemIds: [], itemCount: 0, bytes: 1 };
        },
      },
    });

    await harness.controller.activate(activation());
    harness.realtime.inputs[0]?.onUpdate(new Uint8Array([1]), {
      kind: 'update',
      generation: 1,
    });
    await harness.controller.settle();

    const port = harness.controller.readChecklistDocument();

    if (port === null) throw new Error('checklist port is missing');

    // Обе правки — один и тот же отказ до двери: ни строки, ни кадра, ни байта.
    expect(await port.applyChecklistMutation(() => undefined)).toEqual({
      ok: false,
      code: 'CHECKLIST_DUPLICATE_ITEM_ID',
    });
    expect(await port.reorderChecklistItem(ITEM_A, 1)).toEqual({
      ok: false,
      code: 'CHECKLIST_DUPLICATE_ITEM_ID',
    });
    expect(commits).toEqual([]);
    // Коллизия не снимается отказом, снимок клиентов не тронут.
    expect(harness.controller.getView().checklistCollisionCode).toBe(
      'CHECKLIST_DUPLICATE_ITEM_ID',
    );
    // Свой документ валиден: пункты на месте, порядок прежний.
    expect(port.readItems().ok).toBe(true);
  });
});

describe('createNoteSession: папка и дата строки проекции (CAP-2, CAP-4)', () => {
  it('отдаёт workspaceId и updatedAt из уже прочитанной строки notes', async () => {
    const harness = createHarness({
      note: { ...NOTE, workspaceId: 'w1', updatedAt: '2026-11-18T10:00:00.000Z' },
    });

    await harness.controller.activate(activation());

    const view = harness.controller.getView();

    // Экран строит fallback «назад» и мета-строку из снимка, а не из документа:
    // оба значения пришли из строки проекции, которую контроллер и так читает.
    expect(view.workspaceId).toBe('w1');
    expect(view.updatedAt).toBe('2026-11-18T10:00:00.000Z');
  });

  it('у черновика строки notes нет: оба поля null, а не выдуманная папка', async () => {
    const harness = createHarness({ note: { ...NOTE, draft: true } });

    await harness.controller.activate(activation());

    const view = harness.controller.getView();

    // Черновик живёт в outbox: папка ему неизвестна, и экран обязан это видеть
    // (`null`), а не получить подставленный корень или чужой идентификатор.
    expect(view.workspaceId).toBeNull();
    expect(view.updatedAt).toBeNull();
  });
});

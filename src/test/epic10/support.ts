/**
 * Фикстура сквозного двухклиентского сценария эпика E10 (E10-S6; AD-30, AD-34,
 * AD-39, AD-42, AD-44, AD-50).
 *
 * Зачем ещё одна фикстура, если есть `src/test/epic9/support.ts`. Тот стенд
 * поднимает **один** клиентский стек и проверяет исходящий путь; здесь нужны
 * **два** независимых стека, которые видят друг друга: своя настоящая SQLite,
 * свой `Y.Doc` (база — байты контрактной фикстуры `yjsSchema`), своя
 * `createNoteSession` с полным набором портов, свой фейковый REST-транспорт и
 * своя сессия AD-30 с `recordingDriver`. Делят они ровно две вещи: документ
 * заметки (один `noteId`) и «сеть» — `LoopbackTransport`, тот же, что в S1.
 *
 * Что настоящее и что подменено:
 * - **настоящее:** две SQLite (`openTestDatabase`), два `Y.Doc` (открытие —
 *   `openNoteDocument`, контент — `loadNoteContent`), дверь записи
 *   (`commitChecklistMutation` → `commitLocalUpdate` → `yjs_updates`), входящий
 *   путь (`receiveRemoteUpdate`), переотправка (`resendPendingTail`), компакция
 *   (`compactWithDurableStateVector`), оркестратор (`createSyncSession`),
 *   awareness продукта (`createRealtimeAwareness`) и кодек контракта — кадры
 *   `SYNC`/`AWARENESS` собираются `encodeClientFrame`/`encodeServerFrame` и
 *   разбираются `decodeFrame` (AD-42);
 * - **подменено:** HTTP (очередь `FakeTransport`, шаги объявлены сценарием) и
 *   сокет (порт `realtime` ниже). Сети, таймеров и второго кодека нет.
 *
 * Почему серверная сторона awareness живёт здесь. Сокета нет, значит нет и
 * сервера, который пересылает присутствие в комнату и сообщает об уходе
 * клиента. Поэтому фикстура играет ровно две серверные операции, и обе — те же,
 * что у настоящего сервера: (1) новому участнику отдаётся присутствие уже
 * подключённых, (2) при закрытии сокета в комнату уходит removal-update
 * (`removeAwarenessStates` + `encodeAwarenessUpdate`). Ни одна из них не
 * придумывает состояния: и то, и другое — `y-protocols/awareness 1.0.7`.
 *
 * Почему два `LoopbackTransport`, а не один. Каналы разные по смыслу: кадры
 * данных доставляются по расписанию (`duplicateEvery`/`delayEvery`) и считаются
 * «кадрами данных», а присутствие — эфемерно и не участвует ни в счётчиках
 * данных, ни в шагах сессии (AD-30). Один общий транспорт смешал бы дубли
 * контента с дублями присутствия, и число `duplicates` перестало бы означать
 * «дубликат кадра правки». Реализация — тот же класс `LoopbackTransport`, то
 * есть второго транспорта не появляется.
 *
 * Чего здесь нет: утверждений (они в `endToEnd.test.ts`), текста пунктов в
 * счётчиках и печати (AD-39), ручной записи в `yjs_updates` и обхода двери
 * записи (AD-27, AD-50).
 */

import * as Y from 'yjs';
import { Awareness, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness';

import { encodeAwareness } from '@/protocol/awareness';
import { decodeFrame, encodeClientFrame, encodeServerFrame } from '@/protocol/frames';
import { encodeSyncUpdate } from '@/protocol/sync';
import {
  createApiClient,
  type ApiClient,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
  type SyncChange,
} from '@/shared/api';
import { FakeTransport, type FakeStep } from '@/shared/api/__tests__/fakeTransport';
import {
  commitChecklistMutation,
  commitLocalUpdate,
  compactWithDurableStateVector,
  DOCUMENT_SCHEMA_VERSION,
  loadNoteContent,
  openNoteDocument,
  readContentUnavailableReason,
  readNoteContentState,
  receiveRemoteUpdate,
  resendPendingTail,
  type ChecklistMutation,
  type CompactionResult,
  type NoteContentLoadResult,
  type TitleWriter,
} from '@/shared/lib/content';
import {
  createRealtimeAwareness,
  type RealtimeAwarenessState,
} from '@/shared/lib/realtime/awareness';
import type {
  OpenRealtimeInput,
  RealtimeConnectionStatus,
  RealtimeHandle,
  RealtimeStatus,
} from '@/shared/lib/realtime';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import type { Db } from '@/shared/lib/storage';
import {
  createPullRunner,
  createPushRunner,
  createSyncSession,
  type SyncDurableStateVector,
  type SyncExchangeStep,
  type SyncRunResult,
  type SyncSession,
  type SyncTicketStep,
  type SyncTriggerReason,
} from '@/shared/lib/sync';
import {
  noteUpsertChange,
  pullPage,
  pullResponse,
  recordingDriver,
  workspaceUpsertChange,
} from '@/shared/lib/sync/__tests__/pullSupport';
import { openTestDatabase } from '@/test/database';
import { hexToBytes, YJS_SCHEMA_DOCUMENTS } from '@/test/contract/fixtures';

import {
  createNoteSession,
  type NoteChecklistMutationResult,
  type NoteSessionAvailability,
  type NoteSessionController,
  type NoteSessionDeps,
  type NoteSessionNote,
} from '@/entities/note/model/noteSession';
import { readChecklistScheduleKind } from '@/entities/note/model/checklistScheduleKind';
import { createChecklistEditor, type ChecklistEditorResult } from '@/entities/note/model/useChecklistEditor';
import type { ChecklistCheckMode } from '@/entities/note/model/checklistEditorState';

import { LoopbackTransport, type LoopbackPeer, type LoopbackSchedule, type LoopbackStats } from '../convergence/loopback';

/** Один «канал» сценария: `a` и `b` — два независимых клиента. */
export type Epic10Peer = LoopbackPeer;

/** База API сценария: сравнение URL целиком, без реального хоста. */
export const API_ORIGIN = 'https://api.test/v1';

/** Участник A: свой `sync_state` (AD-37), своя база, свой документ. */
export const USER_A = '01K9E10USER00000000000000A';

/** Участник B: второй пользователь в той же области — это и есть «два клиента». */
export const USER_B = '01K9E10USER00000000000000B';

/** Общая область: заметка одна и та же, поэтому и документ один. */
export const WORKSPACE_ID = '01K9E10WORKSPACE0000000A';

/** Единственная заметка сценария — чек-лист без расписания. */
export const NOTE_ID = '01K9E10NOTE00000000000001';

/** Дата сервера: клиент её не вычисляет (AD-14, AD-40). */
export const LOCAL_DATE = '2026-11-17';

/** Поколение сессии и заметки: одно на прогон, чтобы строки хвоста скоупились. */
const EPOCH = 1;

/** Поколение заметки из тикета и проекции. */
const GENERATION = 1;

/** Часы сценария: фиксированные, чтобы время не влияло на данные. */
const FIXED_NOW = 1_763_390_400_000;

/** Записанный HTTP-запрос: метод, URL, тело и код ответа (AD-39). */
export interface RecordedCall {
  readonly method: string;
  readonly url: string;
  readonly body: string | undefined;
  /** Код ответа; `0` — транспорт отказал (сеть), ответа не было. */
  readonly status: number;
}

/** Транспорт сценария: `FakeTransport` плюс журнал ответов. */
class ScenarioTransport implements HttpTransport {
  readonly calls: RecordedCall[] = [];

  private readonly inner: FakeTransport;

  constructor(inner: FakeTransport) {
    this.inner = inner;
  }

  async request(request: HttpRequest): Promise<HttpResponse> {
    try {
      const response = await this.inner.request(request);

      this.calls.push({
        method: request.method,
        url: request.url,
        body: request.body,
        status: response.status,
      });

      return response;
    } catch (error) {
      this.calls.push({ method: request.method, url: request.url, body: request.body, status: 0 });

      throw error;
    }
  }

  push(...steps: readonly FakeStep[]): void {
    this.inner.push(...steps);
  }

  get remaining(): number {
    return this.inner.remaining;
  }
}

/**
 * Писатель заголовка, который только считает вызовы (E10-S6, AC2).
 *
 * В прогоне он инертный — так и названо в отчёте: `notes.title` пишет
 * существующий писатель, а его дебаунс и запись — предмет E9-S4. Здесь важно
 * ровно одно: отказ входящего апдейта не зовёт `schedule` ни разу, а применённый
 * зовёт один раз. Второго писателя нет, и это видно по тому, что колонка
 * `notes.title` после прогона осталась `NULL`.
 */
export interface TitleWriteRecord {
  readonly noteId: string;
  readonly documentBytes: number;
}

function recordingTitleWriter(writes: TitleWriteRecord[]): TitleWriter {
  return {
    schedule: (noteId: string, doc: Y.Doc) => {
      writes.push({ noteId, documentBytes: Y.encodeStateAsUpdate(doc).length });
    },
    flush: async () => undefined,
    dispose: () => undefined,
  };
}

/** Строка `yjs_updates` без bytes: номер, флаги, длина и сами байты. */
export interface TailRow {
  readonly seq: number;
  readonly acked: number;
  readonly quarantined: number;
  readonly bytes: number;
  readonly update: Uint8Array;
}

/** Строка `outbox` без `checklistState` в удобном виде. */
export interface OutboxRow {
  readonly type: string;
  readonly state: string;
  readonly entity_id: string;
  readonly payload_json: string;
}

/** Строка `notes`, которой достаточно для сессии: тип, поколение, `raw_json`. */
interface NoteRow {
  readonly id: string;
  readonly type: string;
  readonly note_generation: number;
  readonly raw_json: string;
}

/** Кадр, отданный сокету: заметка, байты апдейта и собранный кадр (AD-39). */
export interface SentFrame {
  readonly noteId: string;
  readonly update: Uint8Array;
  /** Кадр контракта целиком: `SYNC`-конверт вокруг `sync-v1`-сообщения. */
  readonly frame: Uint8Array;
}

/** Что сделал принятый кадр: применён, отброшен (сокет закрыт) или разобран. */
export type FrameKind = 'sync' | 'awareness' | 'dropped';

/** Итог приёма входящего апдейта: то, что экран и отчёт читают без контента. */
export interface ReceiveRecord {
  readonly applied: boolean;
  readonly rejected: boolean;
  /** Код формы из словаря читателя, если апдейт отвергнут по форме. */
  readonly code: string | null;
  readonly reason: string | null;
  /** Размер апдейта, байт (AD-39: размер — не содержимое). */
  readonly bytes: number;
}

/** Управление «сокетом» одного клиента: сеть играет сценарий, не движок. */
export interface ClientRealtime {
  readonly port: NoteSessionDeps['realtime'];
  /** Кадры `SYNC`, которые клиент отдал сокету (правки и переотправка). */
  readonly sent: SentFrame[];
  /** Открыт ли сокет прямо сейчас. */
  readonly connected: boolean;
  /** Сколько **чужих** клиентов видно; `0` — «никого, кроме меня». */
  readonly peers: number;
  /**
   * Сколько раз этот клиент опубликовал собственное присутствие.
   *
   * Считается отдельно от кадров на канале: кадр присутствия в закрытый сокет
   * сервер не доставляет, а «опубликовал» — свойство клиента. Второй источник
   * числа клиентов это не заводит: значение нужно только доказательству AC1.
   */
  readonly published: number;
  /** Открывает сокет: создаёт awareness и публикует присутствие. */
  connect(): void;
  /** Закрывает сокет: awareness уничтожается, снимок пуст. */
  disconnect(): void;
  /** Принимает кадр из сети; `dropped` — сокет закрыт (как у сервера). */
  receive(bytes: Uint8Array): FrameKind;
  /** Текущее awareness-состояние — нужно серверной стороне для пересылки. */
  nativeAwareness(): Awareness | null;
}

interface HandleState {
  readonly identity: RealtimeHandle;
  readonly listeners: Set<(status: RealtimeStatus) => void>;
  readonly awarenessListeners: Set<(peerCount: number) => void>;
  status: RealtimeStatus;
  socketOpen: boolean;
  awareness: RealtimeAwarenessState | null;
  clientId: number | null;
  input: OpenRealtimeInput;
}

/**
 * Порт realtime одного клиента (E10-S6, AC1; AD-33, AD-36, AD-42).
 *
 * Почему порт, а не настоящий движок. Движок E3 проверен своими тестами
 * (`engine.test.ts`, `awareness.test.ts`, S2) и держит тикет, backoff, ping и
 * upgrade — всё это к сценарию эпика отношения не имеет, а сокет в тестах
 * бросает. Здесь важно ровно то, что видит продукт: `sendUpdate` отдаёт настоящий
 * кадр в «сеть», входящий кадр идёт в `onUpdate` с поколением тикета, awareness
 * живёт и умирает вместе с соединением, а `getAwareness()` отдаёт **только
 * чужих**. Все четыре свойства — контракт `RealtimeHandle`, а не device.
 *
 * Почему `connect`/`disconnect` — методы фикстуры, а не продукта. Сокет
 * открывает и закрывает жизнь (сеть, background, уход со экрана); в сценарии это
 * делает тест, и он же проверяет последствия. Продукт эти методы не видит.
 */
function createClientRealtime(
  peer: Epic10Peer,
  getEpoch: () => number,
  data: LoopbackTransport,
  presence: LoopbackTransport,
): ClientRealtime {
  const sent: SentFrame[] = [];
  let handle: HandleState | null = null;
  let unsubscribeAwareness: (() => void) | null = null;
  let published = 0;

  function emitStatus(status: RealtimeStatus): void {
    if (handle === null) return;

    handle.status = status;

    for (const listener of Array.from(handle.listeners)) listener(status);
  }

  function statusOf(connection: RealtimeConnectionStatus): RealtimeStatus {
    return { status: connection, attempt: 0, nextDelayMs: null, lastError: null };
  }

  const port: NoteSessionDeps['realtime'] = {
    open(input: OpenRealtimeInput): RealtimeHandle {
      if (handle === null) {
        const identity: RealtimeHandle = {
          userId: input.userId,
          noteId: input.noteId,
          epoch: input.getEpoch(),
          get generation() {
            return GENERATION;
          },
          getStatus: () => handle?.status ?? statusOf('offline'),
          subscribeStatus: (listener) => {
            handle?.listeners.add(listener);

            return () => {
              handle?.listeners.delete(listener);
            };
          },
          get statusListenerCount() {
            return handle?.listeners.size ?? 0;
          },
          getAwareness: () =>
            handle?.awareness === null || handle?.awareness === undefined
              ? new Map()
              : handle.awareness.snapshot(),
          subscribeAwareness: (listener) => {
            if (handle === null) return () => undefined;

            handle.awarenessListeners.add(listener);

            return () => {
              handle?.awarenessListeners.delete(listener);
            };
          },
          sendUpdate: (update: Uint8Array) => sendUpdate(update),
        };

        handle = {
          identity,
          listeners: new Set(),
          awarenessListeners: new Set(),
          status: statusOf('offline'),
          socketOpen: false,
          awareness: null,
          clientId: null,
          input,
        };
      }

      // Повторный `open` для той же пары возвращает тот же handle (AD-33), но
      // порты обновляются: движок делает то же самое, иначе `onUpdate` после
      // повторного открытия указывал бы на закрытую сессию.
      handle.input = input;

      return handle.identity;
    },

    close(): void {
      clientRealtime.disconnect();
    },
  };

  /**
   * Отправка уже персистенного апдейта: конверт контракта, а не «похожий объект».
   *
   * `false` — сокета нет или `epoch` сменился: строка остаётся `acked = 0`
   * (AD-5, AD-36), и это то же правило, что у движка.
   */
  function sendUpdate(update: Uint8Array): boolean {
    if (handle === null || !handle.socketOpen) return false;
    if (getEpoch() !== handle.identity.epoch) return false;

    const frame = encodeClientFrame({ frameType: 'SYNC', payload: encodeSyncUpdate(update) });

    sent.push({ noteId: handle.identity.noteId, update: update.slice(), frame });
    data.send(peer, frame);

    return true;
  }

  const clientRealtime: ClientRealtime = {
    port,
    sent,
    get connected() {
      return handle?.socketOpen === true;
    },
    get peers() {
      return handle?.awareness?.peerCount() ?? 0;
    },
    get published() {
      return published;
    },

    connect() {
      if (handle === null || handle.socketOpen) return;

      const awareness = createRealtimeAwareness();

      handle.awareness = awareness;
      handle.clientId = awareness.native.clientID;
      handle.socketOpen = true;

      // Подписка продукта — одна на сессию: продление присутствия и входящий
      // awareness приходят сюда, а экран видит только число чужих клиентов.
      unsubscribeAwareness = awareness.subscribe((change) => {
        if (handle === null) return;

        for (const listener of Array.from(handle.awarenessListeners)) {
          listener(change.peerCount);
        }
      });

      // Публикация присутствия: ровно то, что делает движок после
      // `sync-step-1`. Маркер пустой — ни текста, ни id (AD-39).
      published += 1;
      presence.send(peer, encodeClientFrame({ frameType: 'AWARENESS', payload: encodeAwareness(awareness.native) }));

      emitStatus(statusOf('connected'));
    },

    disconnect() {
      if (handle === null || !handle.socketOpen) return;

      // Снимок уничтожается вместе с сокетом (AD-33): наблюдатели получают
      // `0`, и число клиентов на экране гаснет без «ручного сброса».
      handle.awareness?.destroy();
      handle.awareness = null;
      handle.clientId = null;
      handle.socketOpen = false;

      unsubscribeAwareness?.();
      unsubscribeAwareness = null;

      emitStatus(statusOf('offline'));
    },

    receive(bytes: Uint8Array): FrameKind {
      if (handle === null || !handle.socketOpen) return 'dropped';

      const frame = decodeFrame(bytes, { direction: 'server-to-client' });

      if (frame.frameType === 'AWARENESS') {
        handle.awareness?.apply(frame.payload);

        return 'awareness';
      }

      if (frame.frameType !== 'SYNC') {
        throw new Error(`epic10 harness received ${frame.frameType}, expected SYNC or AWARENESS`);
      }

      // Ровно то, что делает движок: сообщение `sync-v1` уходит в порт с
      // поколением тикета, а применяет его `receiveRemoteUpdate` (AD-35).
      handle.input.onUpdate(frame.payload, { kind: 'update', generation: GENERATION });

      return 'sync';
    },

    nativeAwareness() {
      return handle?.awareness?.native ?? null;
    },
  };

  return clientRealtime;
}

/** Открытая сессия заметки одного клиента: контроллер, документ и итоги открытий. */
export interface NoteSessionRecord {
  readonly noteId: string;
  readonly controller: NoteSessionController;
  readonly opens: readonly { readonly snapshotStateBytes: number; readonly tailCount: number }[];
  /** Живой документ; `null` — сессия закрыта (документ уничтожен). */
  doc(): Y.Doc | null;
  /** Байты состояния живого документа (доказательство «не изменился»). */
  bytes(): Uint8Array;
  /** Состояние экрана чек-листа этой заметки (порт → модель). */
  editor(): ChecklistEditorResult;
  /** Одна правка через порт сессии (то же, что делает экран). */
  apply(mutation: ChecklistMutation): Promise<NoteChecklistMutationResult>;
  /** Закрытие сессии: документ уничтожается, сокет закрывается. */
  close(): void;
}

/** Что запомнить о ходе сессии AD-30: порты в порядке вызова (AD-30). */
export type ScenarioTraceEntry = 'push' | 'pull' | 'tickets' | 'yjs-exchange' | 'compaction';

/** План шага `yjs-exchange`: подтвердить DV или не подтверждать. */
export interface ExchangePlan {
  /** `true` — сервер подтверждает состояние документа (DV для компакции). */
  readonly acknowledge?: boolean;
}

/** Один клиент сценария: всё своё, кроме документа и «сети». */
export interface Epic10Client {
  readonly peer: Epic10Peer;
  readonly userId: string;
  readonly db: Db;
  readonly recorder: ScenarioTransport;
  readonly client: ApiClient;
  readonly session: SyncSession;
  /** Вызовы портов по порядку: то, что доказывает AD-30. */
  readonly trace: ScenarioTraceEntry[];
  /** Чем закончилась каждая компакция прогона. */
  readonly compactions: CompactionResult[];
  /** Сколько эксклюзивных транзакций открыл pull-раннер (страница + курсор). */
  readonly pullTransactions: () => number;
  /** Вызовы существующего писателя заголовка (в прогоне он инертный). */
  readonly titleWrites: TitleWriteRecord[];
  /** Исходы входящего пути: применён / отвергнут по форме / карантин. */
  readonly receives: ReceiveRecord[];
  readonly realtime: ClientRealtime;
  /** Один прогон сессии AD-30. */
  run(reason?: SyncTriggerReason): Promise<SyncRunResult>;
  /** Поставить шаги транспорта перед прогоном. */
  script(...steps: readonly FakeStep[]): void;
  /** План следующего шага `yjs-exchange` (сбрасывается после выполнения). */
  planExchange(plan: ExchangePlan): void;
  /** Открывает заметку: активирует сессию и читает документ из своей базы. */
  openNote(noteId: string): Promise<NoteSessionRecord>;
  /** Сессия заметки, если она открыта. */
  noteSession(noteId: string): NoteSessionRecord | undefined;
  /** Число строк таблицы. */
  countRows(table: string): Promise<number>;
  /** Строки `yjs_updates` заметки: порядок `seq`, флаги, байты. */
  tailRows(noteId: string): Promise<readonly TailRow[]>;
  /** Строки `outbox` без сортировки: тип, состояние, сущность, payload. */
  outboxRows(): Promise<readonly OutboxRow[]>;
  /** Снимок всех таблиц сессии плюс версия схемы (девятая проверка). */
  snapshot(): Promise<readonly TableSnapshot[]>;
  /** Строки произвольного запроса без контента (AD-39). */
  rows<T>(sql: string, params?: readonly (string | number)[]): Promise<readonly T[]>;
  /** Номер версии схемы SQLite. */
  schemaVersion(): Promise<number>;
  close(): Promise<void>;
}

/** Снимок одной таблицы: число строк и дайджест значений. */
export interface TableSnapshot {
  readonly table: string;
  readonly count: number;
  readonly digest: string;
}

/** Итог доставки кадров данных: расписание плюс сколько дошло и сколько нет. */
export interface DataDelivery {
  readonly stats: LoopbackStats;
  /** Сколько кадров принято открытыми сокетами (с дублями). */
  readonly delivered: number;
  /** Сколько кадров пришлось на закрытый сокет (сервер их не доставляет). */
  readonly dropped: number;
}

/** Итог доставки присутствия: счётчики кадров, а не их содержимое (AD-39). */
export interface PresenceDelivery {
  readonly frames: number;
  readonly applied: number;
  readonly dropped: number;
}

/** Два клиента и их «сеть»: канал данных и канал присутствия. */
export interface Epic10Scenario {
  readonly a: Epic10Client;
  readonly b: Epic10Client;
  /** Канал кадров данных (`SYNC`): доставляется по расписанию. */
  readonly data: LoopbackTransport;
  /** Канал присутствия (`AWARENESS`): доставляется сразу. */
  readonly presence: LoopbackTransport;
  /** Счётчики канала присутствия за прогон (без содержимого). */
  readonly presenceStats: { sent: number; applied: number; dropped: number };
  /** Открывает сокет участнику и отдаёт ему присутствие уже подключённых. */
  connect(peer: Epic10Peer): Promise<void>;
  /** Закрывает сокет и сообщает комнате, что клиент ушёл (как сервер). */
  disconnect(peer: Epic10Peer): Promise<void>;
  /** Доставляет накопленные кадры данных по расписанию. */
  deliverData(schedule?: LoopbackSchedule): DataDelivery;
  /** Доставляет накопленные кадры присутствия. */
  deliverPresence(): PresenceDelivery;
  /** Сессия заметки участника (для проверок «у обеих сторон»). */
  noteSession(peer: Epic10Peer, noteId: string): NoteSessionRecord | undefined;
  close(): Promise<void>;
}

/** Дайджест строк: значения, а не только количество строк (AD-32). */
function digestRows(rows: readonly unknown[]): string {
  const text = JSON.stringify(rows, (_key, value) =>
    value instanceof Uint8Array ? Array.from(value).join(',') : value,
  );

  // FNV-1a: нужна не криптостойкость, а «то же самое или нет».
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return `${rows.length}:${hash.toString(16)}`;
}

/** `200` с JSON-телом: один ответ контракта. */
export function jsonStep(status: number, body: unknown): FakeStep {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

/** Тело `NoteContent` контракта: `update` и `stateVector` — base64 строки. */
export function contentBody(input: {
  readonly noteId: string;
  readonly update: Uint8Array;
  readonly stateVector: Uint8Array;
}): Record<string, unknown> {
  return {
    noteId: input.noteId,
    noteGeneration: GENERATION,
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    stateVector: Buffer.from(input.stateVector).toString('base64'),
    update: Buffer.from(input.update).toString('base64'),
  };
}

/** `200` ответ `GET /notes/{id}/content` плюс валидатор. */
export function contentStep(body: Record<string, unknown>, etag = '"e10-content-1"'): FakeStep {
  return {
    status: 200,
    headers: { 'Content-Type': 'application/json', etag },
    body: JSON.stringify(body),
  };
}

/**
 * Документ пустого чек-листа из контрактной фикстуры `yjsSchema` (AD-44).
 *
 * Обе стороны получают **один и тот же** контрактный документ: сценарий не
 * собирает «канонический» чек-лист сам, а исполняет фикстуру. Копия на каждый
 * вызов: два клиента не делят буфер, который мог бы быть изменён по месту.
 */
export function emptyChecklistFixture(): { update: Uint8Array; stateVector: Uint8Array } {
  const fixture = YJS_SCHEMA_DOCUMENTS.find((candidate) => candidate.noteType === 'CHECKLIST');

  if (fixture === undefined) throw new Error('yjsSchema has no CHECKLIST document');

  return { update: hexToBytes(fixture.updateHex), stateVector: hexToBytes(fixture.stateVectorHex) };
}

/** Initial snapshot: личная область и одна `CHECKLIST`-заметка. */
export function initialSnapshotChanges(): readonly SyncChange[] {
  return [
    workspaceUpsertChange({ changeId: 'ch-e10-workspace-1', workspaceId: WORKSPACE_ID }),
    noteUpsertChange({
      changeId: 'ch-e10-note-1',
      noteId: NOTE_ID,
      version: 1,
      workspaceId: WORKSPACE_ID,
      extra: { type: 'CHECKLIST' },
    }),
  ];
}

/** Страница pull с объявленным списком изменений и курсором. */
export function pageOf(input: {
  readonly cursor: string;
  readonly changes?: readonly SyncChange[];
  readonly snapshot?: boolean;
}): FakeStep {
  return pullResponse(
    pullPage({
      changes: input.changes ?? [],
      nextCursor: input.cursor,
      hasMore: false,
      snapshot: input.snapshot ?? false,
      watermark: 'watermark-e10-1',
      authorizationGeneration: 1,
    }),
  );
}

/**
 * Removal-update «клиент ушёл» (E10-S6, AC1; AD-33).
 *
 * Ровно то, что делает сервер: у себя он помечает состояние клиента снятым
 * (`removeAwarenessStates`) и рассылает комнате update с `state = null` и
 * поднятым clock. Второго способа снять присутствие нет — иначе сценарий
 * проверял бы выдуманный протокол, а не `awareness-v1`.
 */
export function removalUpdate(clientId: number): Uint8Array {
  const doc = new Y.Doc();
  const server = new Awareness(doc);

  try {
    server.clientID = clientId;
    server.setLocalState({});

    // Clock поднимается до заведомо большего, чем у получателя (у него — 1 от
    // публикации присутствия): `applyAwarenessUpdate` принимает только `>`.
    for (let step = 0; step < 3; step += 1) {
      server.setLocalState(server.getLocalState() ?? {});
    }

    removeAwarenessStates(server, [clientId], 'server');

    return encodeAwarenessUpdate(server, [clientId]);
  } finally {
    server.destroy();
    doc.destroy();
  }
}

/**
 * Открывает сценарий: две независимые базы, два транспорта ответов, две сессии.
 *
 * Заметка появляется в проекции **pull'ом** (initial snapshot), а документ —
 * `GET /notes/{id}/content`: сценарий не «знает» строку, которой ещё нет, и не
 * пишет в `yjs_updates` руками (AD-27, AD-50).
 */
export async function openEpic10Scenario(): Promise<Epic10Scenario> {
  const data = new LoopbackTransport();
  const presence = new LoopbackTransport();
  const presenceStats = { sent: 0, applied: 0, dropped: 0 };
  const clients = new Map<Epic10Peer, Epic10Client>();

  async function openClient(peer: Epic10Peer, userId: string): Promise<Epic10Client> {
    const db = await openTestDatabase();
    const transport = new FakeTransport();
    const recorder = new ScenarioTransport(transport);
    const trace: ScenarioTraceEntry[] = [];
    const compactions: CompactionResult[] = [];
    const titleWrites: TitleWriteRecord[] = [];
    const receives: ReceiveRecord[] = [];
    const records = new Map<string, NoteSessionRecord>();
    const titleWriter = recordingTitleWriter(titleWrites);
    const pullRecorder = recordingDriver(db.driver);
    let exchangePlan: ExchangePlan | null = null;

    const realtime = createClientRealtime(peer, () => EPOCH, data, presence);

    const client = createApiClient({
      transport: recorder,
      apiOrigin: API_ORIGIN,
      getAccessToken: () => `access-e10-${userId}`,
      getEpoch: () => EPOCH,
      random: () => 0.5,
      baseDelayMs: 500,
      sleep: async () => undefined,
    });

    const pushRunner = createPushRunner({
      driver: db.driver,
      client,
      getEpoch: () => EPOCH,
      random: () => 0.5,
      baseDelayMs: 500,
      sleep: async () => undefined,
    });

    const pullRunner = createPullRunner({
      driver: pullRecorder.driver,
      client,
      getUserId: () => userId,
      getEpoch: () => EPOCH,
      now: () => FIXED_NOW,
    });

    const openNoteIds = (): readonly string[] =>
      [...records.values()].filter((record) => record.doc() !== null).map((record) => record.noteId);

    const session = createSyncSession({
      driver: db.driver,
      push: {
        async push() {
          trace.push('push');

          return pushRunner.push();
        },
      },
      pull: {
        async pull() {
          trace.push('pull');

          return pullRunner.pull();
        },
      },
      getSessionState: () => 'AUTHENTICATED',
      getUserId: () => userId,
      getEpoch: () => EPOCH,
      readOpenNoteIds: openNoteIds,
      requestTickets: async (noteIds): Promise<SyncTicketStep> => {
        trace.push('tickets');

        return { requested: noteIds.length, failed: [] };
      },
      exchange: async (noteIds): Promise<SyncExchangeStep> => {
        trace.push('yjs-exchange');

        const plan = exchangePlan;
        exchangePlan = null;

        if (plan?.acknowledge !== true) return { notes: [] };

        const notes: SyncDurableStateVector[] = [];

        for (const noteId of noteIds) {
          const record = records.get(noteId);
          const doc = record?.doc();

          if (record === undefined || doc === null || doc === undefined) continue;

          notes.push({ noteId, generation: GENERATION, durableStateVector: Y.encodeStateVector(doc) });
        }

        return { notes };
      },
      compact: async (input): Promise<void> => {
        trace.push('compaction');

        compactions.push(
          await compactWithDurableStateVector(
            {
              noteId: input.noteId,
              generation: input.generation,
              durableStateVector: input.durableStateVector,
              now: FIXED_NOW,
            },
            { openDatabase: async () => db },
          ),
        );
      },
      now: () => FIXED_NOW,
    });

    /** Открывает сессию заметки: порт чек-листа, настоящая дверь, свой сокет. */
    async function openNoteSession(noteId: string): Promise<NoteSessionRecord> {
      records.get(noteId)?.close();

      const opens: { snapshotStateBytes: number; tailCount: number }[] = [];
      let doc: Y.Doc | null = null;

      const openDatabase = async (): Promise<Pick<Db, 'driver'>> => db;

      const deps: NoteSessionDeps = {
        readNote: async (id): Promise<NoteSessionNote | null> => {
          const rows = await db.driver.getAll<NoteRow>(
            'SELECT id, type, note_generation, raw_json FROM notes WHERE id = ?',
            [id],
          );
          const row = rows[0];

          if (row === undefined) return null;

          return {
            noteId: row.id,
            noteType: row.type,
            generation: row.note_generation,
            // Вид расписания — из той же строки проекции: у заметки сценария его
            // нет, и `null` означает ровно это, а не «неизвестно».
            scheduleKind: readChecklistScheduleKind(row.raw_json),
          };
        },
        readAvailability: async (note): Promise<NoteSessionAvailability> => {
          const state = await readNoteContentState(db.driver, note.noteId, note.generation);
          const reason = readContentUnavailableReason(note.noteId, note.generation);

          if (state === 'unavailable') {
            return { state, reason: reason ?? 'SCHEMA_UNSUPPORTED' };
          }

          return state === 'loaded' ? { state, reason: null } : { state: 'missing', reason: null };
        },
        openDocument: async (note) => {
          const opened = await openNoteDocument(
            { noteId: note.noteId, generation: note.generation, noteType: note.noteType },
            { openDatabase },
          );

          opens.push({ snapshotStateBytes: opened.snapshotStateBytes, tailCount: opened.tailCount });
          doc = opened.doc;

          return opened.doc;
        },
        downloadContent: async (note): Promise<NoteContentLoadResult> =>
          loadNoteContent(
            { client, openDatabase, titleWriter, now: () => FIXED_NOW },
            { noteId: note.noteId, noteType: note.noteType, noteGeneration: note.generation },
          ),
        receiveUpdate: async (input) => {
          const result = await receiveRemoteUpdate(input, { openDatabase, titleWriter });

          receives.push({
            applied: result.applied === true,
            rejected: result.applied === false && 'rejected' in result,
            code: !result.applied && 'rejected' in result && result.reason === 'DOCUMENT_SCHEMA_INVALID'
              ? result.code
              : null,
            reason: result.applied === true ? null : result.reason,
            bytes: input.update.length,
          });

          return result;
        },
        recordDurableStateVector: () => undefined,
        commitLocalUpdate: async (input) => commitLocalUpdate(input, { openDatabase, titleWriter }),
        commitChecklistMutation: async (input) => commitChecklistMutation(input, { openDatabase, titleWriter }),
        resendPendingTail: async (input) => resendPendingTail(input, { openDatabase }),
        realtime: realtime.port,
        ticketProvider: {
          request: async () => ({
            socketUrl: `wss://realtime.test/v1/realtime?ticket=e10-${peer}`,
            noteGeneration: GENERATION,
          }),
        },
        getEpoch: () => EPOCH,
        setOpenNoteId: () => undefined,
      };

      const controller = createNoteSession(deps);

      const record: NoteSessionRecord = {
        noteId,
        controller,
        opens,
        doc: () => doc,
        bytes: () => {
          if (doc === null) throw new Error('note document is closed');

          return Y.encodeStateAsUpdate(doc);
        },
        editor: () =>
          createChecklistEditor(
            controller.readChecklistDocument(),
            'CHECKLIST',
            'document' as ChecklistCheckMode,
            controller.getView().pendingSend,
            controller.getView().checklistPeers,
            controller.getView().checklistCollisionCode,
          ),
        apply: async (mutation) => {
          const port = controller.readChecklistDocument();

          if (port === null) return { ok: false, code: 'SESSION_CLOSED' };

          return port.applyChecklistMutation(mutation);
        },
        close: () => {
          controller.deactivate();
          controller.dispose();
          doc = null;
          records.delete(noteId);
          realtime.disconnect();
        },
      };

      records.set(noteId, record);

      return record;
    }

    const epic10Client: Epic10Client = {
      peer,
      userId,
      db,
      recorder,
      client,
      session,
      trace,
      compactions,
      pullTransactions: () => pullRecorder.transactions,
      titleWrites,
      receives,
      realtime,
      run: (reason = 'gesture') => session.runSync(reason),
      script: (...steps) => {
        recorder.push(...steps);
      },
      planExchange: (plan) => {
        exchangePlan = plan;
      },
      async openNote(noteId) {
        const record = await openNoteSession(noteId);

        await record.controller.activate({
          userId,
          noteId,
          epoch: EPOCH,
          sessionState: 'AUTHENTICATED',
        });

        return record;
      },
      noteSession: (noteId) => records.get(noteId),
      async countRows(table) {
        const rows = await db.driver.getAll<{ total: number }>(`SELECT COUNT(*) AS total FROM ${table}`);

        return rows[0]?.total ?? 0;
      },
      async tailRows(noteId) {
        return db.driver.getAll<TailRow>(
          `SELECT seq, acked, quarantined, length("update") AS bytes, "update" AS "update"
           FROM yjs_updates WHERE note_id = ? ORDER BY seq ASC`,
          [noteId],
        );
      },
      async outboxRows() {
        return db.driver.getAll<OutboxRow>(
          'SELECT type, state, entity_id, payload_json FROM outbox ORDER BY rowid ASC',
        );
      },
      async snapshot() {
        const tables: TableSnapshot[] = [];

        for (const table of SESSION_SCOPED_TABLES) {
          const rows = await db.driver.getAll<Readonly<Record<string, unknown>>>(`SELECT * FROM ${table}`);

          tables.push({ table, count: rows.length, digest: digestRows(rows) });
        }

        // Новых таблиц эпик не заводит: «девять» — восемь таблиц плюс версия схемы.
        const version = await epic10Client.schemaVersion();

        tables.push({ table: 'schema_version', count: version, digest: `v${version}` });

        return tables;
      },
      async rows<T>(sql: string, params: readonly (string | number)[] = []) {
        return db.driver.getAll<T>(sql, [...params]);
      },
      async schemaVersion() {
        const rows = await db.driver.getAll<{ user_version: number }>('PRAGMA user_version');

        return rows[0]?.user_version ?? -1;
      },
      async close() {
        for (const record of Array.from(records.values())) record.close();

        realtime.disconnect();
        session.dispose();
        await db.close();
      },
    };

    clients.set(peer, epic10Client);

    return epic10Client;
  }

  const a = await openClient('a', USER_A);
  const b = await openClient('b', USER_B);

  function otherOf(peer: Epic10Peer): Epic10Client {
    const other = clients.get(peer === 'a' ? 'b' : 'a');

    if (other === undefined) throw new Error('epic10 scenario has no second client');

    return other;
  }

  const scenario: Epic10Scenario = {
    a,
    b,
    data,
    presence,
    presenceStats,

    async connect(peer) {
      const client = clients.get(peer);

      if (client === undefined) throw new Error(`epic10 scenario has no client ${peer}`);

      client.realtime.connect();

      // Серверная сторона: новому участнику отдаётся присутствие уже
      // подключённых. Без этого второй клиент видел бы только себя, и сигнал
      // guard'а был бы односторонним — ровно та ловушка, о которой S2.
      const native = otherOf(peer).realtime.nativeAwareness();

      if (native !== null) {
        presence.send(
          otherOf(peer).peer,
          encodeServerFrame({ frameType: 'AWARENESS', payload: encodeAwareness(native) }),
        );
      }

      scenario.deliverPresence();

      // Присутствие и статус — события движка: даём сессии дообработать очередь
      // (переотправка хвоста висит именно на переходе в `connected`).
      await client.noteSession(NOTE_ID)?.controller.settle();
      await otherOf(peer).noteSession(NOTE_ID)?.controller.settle();
    },

    async disconnect(peer) {
      const client = clients.get(peer);

      if (client === undefined) throw new Error(`epic10 scenario has no client ${peer}`);

      const leaving = client.realtime.nativeAwareness()?.clientID ?? null;

      client.realtime.disconnect();

      // Серверная сторона: комната узнаёт, что клиент ушёл. Доставляется сразу —
      // присутствие эфемерно и в очередь данных не попадает.
      if (leaving !== null) {
        presence.send(
          client.peer,
          encodeServerFrame({ frameType: 'AWARENESS', payload: removalUpdate(leaving) }),
        );
      }

      scenario.deliverPresence();

      await otherOf(peer).noteSession(NOTE_ID)?.controller.settle();
    },

    deliverData(schedule: LoopbackSchedule = {}) {
      let delivered = 0;
      let dropped = 0;

      const stats = data.deliverAll((frame) => {
        const kind = otherOf(frame.from).realtime.receive(frame.bytes);

        if (kind === 'dropped') dropped += 1;
        else delivered += 1;
      }, schedule);

      return { stats, delivered, dropped };
    },

    deliverPresence() {
      let applied = 0;
      let dropped = 0;

      const stats = presence.deliverAll((frame) => {
        const kind = otherOf(frame.from).realtime.receive(frame.bytes);

        if (kind === 'dropped') dropped += 1;
        else applied += 1;
      });

      presenceStats.sent += stats.framesSent;
      presenceStats.applied += applied;
      presenceStats.dropped += dropped;

      return { frames: stats.framesSent, applied, dropped };
    },

    noteSession(peer, noteId) {
      return clients.get(peer)?.noteSession(noteId);
    },

    async close() {
      await a.close();
      await b.close();
    },
  };

  return scenario;
}

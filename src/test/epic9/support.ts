/**
 * Фикстура сквозного сценария эпика E9 (E9-S6; AD-30, AD-34, AD-39, AD-44,
 * AD-49, AD-50).
 *
 * Здесь только то, что нужно одному сценарию и ни одному другому тесту:
 * настоящая SQLite, сценарный транспорт без сети, две `CHECKLIST`-заметки в
 * проекции (без расписания и с `RECURRING`), фейковый realtime-порт, настоящая
 * сессия AD-30 и чтения сырых строк. Утверждений здесь нет — они в
 * `endToEnd.test.ts`.
 *
 * Границы, из которых фикстура не выходит:
 * - **сеть — только через `FakeTransport`.** Сеть в тестах бросает (`src/test/setup.ts`),
 *   а ответы объявлены шагами, поэтому «сколько запросов» и «какие коды» — числа,
 *   а не впечатление.
 * - **документ приходит сервером, а не пишется тестом в SQL.** Первый документ
 *   `CHECKLIST` — байты фикстуры `yjsSchema` (пустой чек-лист контракта), второй —
 *   документ, собранный писателями контентного слоя; оба приходят телом
 *   `GET /notes/{id}/content` и персистятся `loadNoteContent` (AD-44, AD-54).
 * - **продуктовые двери, а не самодельные вызовы.** Открытие — `openNoteDocument`
 *   (`snapshot + tail`), чтение/запись пунктов — порт `readChecklistDocument()`
 *   контроллера открытой заметки, переотправка — `resendPendingTail`, компакция —
 *   `compactWithDurableStateVector`, сессия — `createSyncSession` (AD-30).
 * - **ни контента в счётчиках.** Фикстура отдаёт строки, длины, состояния и
 *   дайджесты; ни текста пунктов, ни `checklistState`, ни payload, ни base64 в
 *   утверждения и печать не попадает (AD-39).
 */

import * as Y from 'yjs';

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
  occurrenceUpsertChange,
  pullPage,
  pullResponse,
  recordingDriver,
  scheduleUpsertChange,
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

/** База API сценария: сравнение URL целиком, без реального хоста. */
export const API_ORIGIN = 'https://api.test/v1';

/** Пользователь сценария: ключ `sync_state` (AD-37) и `userId` сессии. */
export const USER_ID = '01K9E9USER0000000000000001';

/** Личный workspace: приходит initial snapshot'ом вместе с заметками. */
export const WORKSPACE_ID = '01K9E9WORKSPACE00000000001';

/** Заметка `CHECKLIST` без расписания: на ней идёт весь документный путь. */
export const CHECKLIST_NOTE_ID = '01K9E9NOTE0000000000000001';

/** Заметка `CHECKLIST` + `RECURRING`: на ней проверяется авторитет overlay. */
export const RECURRING_NOTE_ID = '01K9E9NOTE0000000000000002';

/** Серверный id расписания recurring-заметки (его присылает pull). */
export const RECURRING_SCHEDULE_ID = '01K9E9SCHEDULE00000000001';

/** Дата сервера: клиент её не вычисляет (AD-14, AD-40). */
export const LOCAL_DATE = '2026-11-16';

/** Серверный id occurrence: формула живёт только в фикстуре (AD-14). */
export const RECURRING_OCCURRENCE_ID = `occ:v1:${RECURRING_SCHEDULE_ID}:1:${LOCAL_DATE}`;

/**
 * `id` пункта сценария: ULID-подобная строка из алфавита Crockford.
 *
 * Генерируется, а не перечисляется литералами: в ULID нет букв `I`, `L`, `O`,
 * `U`, и опечатка в длинном литерале дала бы не «странный id», а документ вне
 * схемы v1 (`CHECKLIST_UNSUPPORTED_ITEM`) — то есть упавший сценарий не там, где
 * ошибка.
 */
export function epic9ItemId(index: number): string {
  return `01K9E9A${String(index).padStart(19, '0')}`;
}

/**
 * Пункты recurring-документа: первый приходит от сервера **отмеченным в
 * документе** (`checked = true`) — именно это значение в режиме `overlay`
 * читаться не должно (AD-49).
 */
export const RECURRING_ITEM_IDS = [epic9ItemId(1), epic9ItemId(2)] as const;

/** Тексты-заглушки: короткие, чтобы документ был предсказуем по размеру. */
export const ITEM_TEXTS = ['A', 'B', 'C', 'D'] as const;

/** Пункт, который отмечается в документе (второй добавленный). */
export const CHECKED_ITEM_INDEX = 1;

/** Пункт, который удаляется (первый добавленный). */
export const REMOVED_ITEM_INDEX = 0;

/** Чужой пункт: приходит кадром `SYNC`, а не правкой пользователя. */
export const FOREIGN_ITEM_TEXT = 'R';

/** Предел страницы чтения: не нужен, но страница одна на шаг. */
const USER_VERSION_SQL = 'PRAGMA user_version';

/** Часы сценария: фиксированный шаг, чтобы время не влияло на данные. */
const FIXED_NOW = 1_763_328_000_000;

/** Поколение сессии: одно на прогон, чтобы строки хвоста скоупились парой. */
const EPOCH = 1;

/** Заглушка писателя заголовка: дебаунс — предмет S4, а не сквозного прогона. */
function inertTitleWriter(): TitleWriter {
  return {
    schedule: () => undefined,
    flush: async () => undefined,
    dispose: () => undefined,
  };
}

/** Один записанный запрос: метод, URL, тело и код ответа (AD-39). */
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
      this.calls.push({
        method: request.method,
        url: request.url,
        body: request.body,
        status: 0,
      });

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

/** Строка `occurrences`: то, что проверяет overlay-шаг. */
export interface OccurrenceRow {
  readonly id: string;
  readonly note_id: string;
  readonly note_type: string;
  readonly schedule_kind: string;
  readonly local_date: string;
  readonly status: string;
  readonly checklist_state: string | null;
  readonly version: number;
}

/** Итог открытия документа: из чего собран (AD-30, `snapshot + tail`). */
export interface OpenResult {
  readonly noteId: string;
  readonly snapshotStateBytes: number;
  readonly tailCount: number;
  readonly appliedSeq: number;
}

/** Кадр, отданный фейковому сокету: заметка и байты (AD-39). */
export interface SentFrame {
  readonly noteId: string;
  readonly update: Uint8Array;
}

/** Снимок одной таблицы: число строк и дайджест значений. */
export interface TableSnapshot {
  readonly table: string;
  readonly count: number;
  readonly digest: string;
}

/** Фейковый realtime-порт одной открытой заметки. */
export interface FakeRealtime {
  readonly port: NoteSessionDeps['realtime'];
  /** Что сокет получил через `sendUpdate`: заметка и байты. */
  readonly sends: SentFrame[];
  /** Чем отвечает `sendUpdate`; по умолчанию `true` — сокет принимает кадр. */
  setSendResult(result: () => boolean): void;
  /** Уведомление статуса, как его отдаёт движок (E9-S5: только переход важен). */
  emitStatus(status: RealtimeConnectionStatus): void;
  /** Входящий кадр `SYNC` с поколением тикета, как его отдаёт движок. */
  emitUpdate(bytes: Uint8Array, generation: number): void;
}

function createFakeRealtime(generation: number): FakeRealtime {
  const sends: SentFrame[] = [];
  const inputs: OpenRealtimeInput[] = [];
  const listeners = new Set<(status: RealtimeStatus) => void>();
  let status: RealtimeStatus = {
    status: 'offline',
    attempt: 0,
    nextDelayMs: null,
    lastError: null,
  };

  const port: NoteSessionDeps['realtime'] = {
    open(input: OpenRealtimeInput): RealtimeHandle {
      inputs.push(input);

      const own = new Set<(next: RealtimeStatus) => void>();

      return {
        userId: input.userId,
        noteId: input.noteId,
        epoch: input.getEpoch(),
        generation,
        getStatus: () => status,
        subscribeStatus: (listener) => {
          listeners.add(listener);
          own.add(listener);

          return () => {
            listeners.delete(listener);
            own.delete(listener);
          };
        },
        statusListenerCount: listeners.size,
      };
    },

    close: () => undefined,
  };

  return {
    port,
    sends,
    setSendResult(_result) {
      // В 2.0.0 SYNC-отправка удалена; оставлено для совместимости тестов.
    },
    emitStatus(next) {
      status = { ...status, status: next };

      for (const listener of Array.from(listeners)) listener(status);
    },
    emitUpdate(bytes, incomingGeneration) {
      for (const input of inputs) {
        input.onUpdate(bytes, { kind: 'update', generation: incomingGeneration });
      }
    },
  };
}

/** Открытая сессия одной заметки: контроллер, документ, сокет и итоги открытий. */
export interface NoteSessionRecord {
  readonly noteId: string;
  readonly controller: NoteSessionController;
  readonly realtime: FakeRealtime;
  /** Итоги открытия документа в порядке вызовов (`snapshot + tail`). */
  readonly opens: readonly OpenResult[];
  /** Живой документ; `null` — сессия закрыта (документ уничтожен). */
  doc(): Y.Doc | null;
  /** Байты состояния живого документа (доказательство «не изменился»). */
  bytes(): Uint8Array;
  /** Состояние экрана чек-листа этой заметки (порт → модель). */
  editor(mode?: ChecklistCheckMode): ChecklistEditorResult;
  /** Одна правка через порт сессии (то же, что делает экран). */
  apply(mutation: ChecklistMutation): Promise<NoteChecklistMutationResult>;
  /** Отписка и уничтожение документа. */
  close(): void;
}

/** Что запомнить о ходе сессии AD-30: порты в порядке вызова (AD-30). */
export type ScenarioTraceEntry = 'push' | 'pull' | 'tickets' | 'yjs-exchange' | 'compaction';

/** План шага `yjs-exchange`: подтвердить DV и/или впустить входящий кадр. */
export interface ExchangePlan {
  /** `true` — сервер подтверждает состояние документа (DV для компакции). */
  readonly acknowledge?: boolean;
  /** Входящий кадр `SYNC`: чужой апдейт, применённый через порт движка. */
  readonly frame?: Uint8Array;
}

/** Сценарий целиком: база, транспорт, сессия и открытые заметки. */
export interface Epic9Scenario {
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
  /** Один прогон сессии. */
  run(reason?: SyncTriggerReason): Promise<SyncRunResult>;
  /** Поставить шаги транспорта перед прогоном. */
  script(...steps: readonly FakeStep[]): void;
  /** План следующего шага `yjs-exchange` (сбрасывается после выполнения). */
  planExchange(plan: ExchangePlan): void;
  /** Открывает заметку: активирует сессию и читает документ из базы. */
  openNote(noteId: string): Promise<NoteSessionRecord>;
  /** Сессия заметки, если она открыта. */
  noteSession(noteId: string): NoteSessionRecord | undefined;
  /** Закрывает сессию заметки (документ уничтожается — «перезапуск»). */
  closeNote(noteId: string): void;
  /** Курсор и watermark пользователя. */
  readCursor(): Promise<{ cursor: string | null; watermark: string | null }>;
  /** Число строк таблицы. */
  countRows(table: string): Promise<number>;
  /** Строки `yjs_updates` заметки: порядок `seq`, флаги, байты. */
  tailRows(noteId: string): Promise<readonly TailRow[]>;
  /** Строки `outbox` без сортировки: тип, состояние, сущность, payload. */
  outboxRows(): Promise<readonly OutboxRow[]>;
  /** Строка `occurrences` по id. */
  occurrence(occurrenceId: string): Promise<OccurrenceRow | undefined>;
  /** Число строк `notes` в проекции. */
  countNotes(): Promise<number>;
  /** Снимок всех таблиц сессии плюс версия схемы (девятая проверка). */
  snapshot(): Promise<readonly TableSnapshot[]>;
  /** Строки произвольного запроса без контента (AD-39). */
  rows<T>(sql: string, params?: readonly (string | number)[]): Promise<readonly T[]>;
  /** Номер версии схемы SQLite. */
  schemaVersion(): Promise<number>;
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
  readonly noteGeneration?: number;
  readonly update: Uint8Array;
  readonly stateVector: Uint8Array;
}): Record<string, unknown> {
  return {
    noteId: input.noteId,
    noteGeneration: input.noteGeneration ?? 1,
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    stateVector: Buffer.from(input.stateVector).toString('base64'),
    update: Buffer.from(input.update).toString('base64'),
    savedRevision: 1,
  };
}

/** `200` ответ `GET /notes/{id}/content` плюс валидатор. */
export function contentStep(body: Record<string, unknown>, etag = '"e9-content-1"'): FakeStep {
  return {
    status: 200,
    headers: { 'Content-Type': 'application/json', etag },
    body: JSON.stringify(body),
  };
}

/**
 * Документ пустого чек-листа из контрактной фикстуры `yjsSchema`.
 *
 * Именно эти байты сервер отдаёт первым контентом заметки: сценарий не собирает
 * «канонический» документ сам, а исполняет контракт (AD-44).
 */
export function emptyChecklistFixture(): { update: Uint8Array; stateVector: Uint8Array } {
  const fixture = YJS_SCHEMA_DOCUMENTS.find((candidate) => candidate.noteType === 'CHECKLIST');

  if (fixture === undefined) throw new Error('yjsSchema has no CHECKLIST document');

  return {
    update: hexToBytes(fixture.updateHex),
    stateVector: hexToBytes(fixture.stateVectorHex),
  };
}

/** Документ recurring-заметки: два пункта, первый отмечен **в документе**. */
export function recurringChecklistDocument(): Y.Doc {
  const doc = new Y.Doc();

  doc.getMap('meta').set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
  doc.getMap('meta').set('noteType', 'CHECKLIST');
  doc.getText('title');

  const items = doc.getArray<unknown>('items');

  for (const [index, id] of RECURRING_ITEM_IDS.entries()) {
    const item = new Y.Map<unknown>();
    const text = new Y.Text();

    item.set('id', id);
    item.set('text', text);
    item.set('checked', index === 0);
    items.push([item]);
    text.insert(0, ITEM_TEXTS[index] ?? 'A');
  }

  return doc;
}

/** `Schedule` контракта для поля `schedule` заметки: адрес и правило серии. */
export function recurringScheduleField(noteId: string): Record<string, unknown> {
  return {
    id: RECURRING_SCHEDULE_ID,
    noteId,
    generation: 1,
    startDate: LOCAL_DATE,
    timezone: 'Europe/Warsaw',
    recurrence: {
      frequency: 'WEEKLY',
      interval: 1,
      weekdays: ['MO', 'WE', 'FR'],
      end: { count: 10 },
    },
  };
}

/** `WORKSPACE_UPSERT` личной области: приходит в том же initial snapshot. */
export function workspaceChange(): SyncChange {
  return workspaceUpsertChange({ changeId: 'ch-e9-workspace-1', workspaceId: WORKSPACE_ID });
}

/**
 * Initial snapshot: workspace и две заметки.
 *
 * Recurring-заметка приходит с полем `schedule` в `data` — тем самым, из которого
 * `readChecklistScheduleKind` читает вид расписания (E9-S3). Отдельного запроса к
 * `schedules` сценарий не делает: проекция и есть источник вида.
 */
export function initialSnapshotChanges(): readonly SyncChange[] {
  return [
    noteUpsertChange({
      changeId: 'ch-e9-note-1',
      noteId: CHECKLIST_NOTE_ID,
      version: 1,
      extra: { type: 'CHECKLIST' },
    }),
    noteUpsertChange({
      changeId: 'ch-e9-note-2',
      noteId: RECURRING_NOTE_ID,
      version: 1,
      extra: { type: 'CHECKLIST', schedule: recurringScheduleField(RECURRING_NOTE_ID) },
    }),
  ];
}

/** Страница pull с объявленным списком изменений и курсором. */
export function pageOf(input: {
  readonly cursor: string;
  readonly changes: readonly SyncChange[];
  readonly snapshot?: boolean;
}): FakeStep {
  return pullResponse(
    pullPage({
      changes: input.changes,
      nextCursor: input.cursor,
      hasMore: false,
      snapshot: input.snapshot ?? false,
      watermark: 'watermark-e9-1',
      authorizationGeneration: 1,
    }),
  );
}

/** Кадр `SYNC` с чужим пунктом: то, что отдаёт движок на `yjs-handle` (S3). */
export function foreignItemFrame(doc: Y.Doc, id: string): Uint8Array {
  const remote = new Y.Doc();

  try {
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc));

    remote.transact(() => {
      const item = new Y.Map<unknown>();
      const text = new Y.Text();

      item.set('id', id);
      item.set('text', text);
      item.set('checked', false);
      remote.getArray<unknown>('items').push([item]);
      text.insert(0, FOREIGN_ITEM_TEXT);
    });

    return encodeSyncUpdate(Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)));
  } finally {
    remote.destroy();
  }
}

/**
 * `SCHEDULE_UPSERT` и `OCCURRENCE_UPSERT` recurring-заметки.
 *
 * Проекция `occurrences` нужна overlay-шагу: `toggleOccurrenceItem` берёт из неё
 * `baseVersion` и подтверждённую карту, а не выдумывает их (AD-24, AD-49).
 */
export function recurringScheduleChanges(): readonly SyncChange[] {
  return [
    scheduleUpsertChange({
      changeId: 'ch-e9-schedule-1',
      noteId: RECURRING_NOTE_ID,
      scheduleId: RECURRING_SCHEDULE_ID,
      startDate: LOCAL_DATE,
      timezone: 'Europe/Warsaw',
      recurrence: {
        frequency: 'WEEKLY',
        interval: 1,
        weekdays: ['MO', 'WE', 'FR'],
        end: { count: 10 },
      },
    }),
    occurrenceUpsertChange({
      changeId: 'ch-e9-occurrence-1',
      occurrenceId: RECURRING_OCCURRENCE_ID,
      noteId: RECURRING_NOTE_ID,
      scheduleId: RECURRING_SCHEDULE_ID,
      localDate: LOCAL_DATE,
      noteType: 'CHECKLIST',
      scheduleKind: 'RECURRING',
      checklistState: { [RECURRING_ITEM_IDS[0]]: true },
    }),
  ];
}

/** Строка `notes`, которой достаточно для сессии: тип, поколение, `raw_json`. */
interface NoteRow {
  readonly id: string;
  readonly type: string;
  readonly note_generation: number;
  readonly raw_json: string;
}

/**
 * Открывает сценарий: база, транспорт, клиент и сессия AD-30.
 *
 * Заметок в проекции до первого прогона нет: они приходят initial snapshot'ом,
 * то есть pull'ом, а документ — `GET /notes/{id}/content` (AD-54). Порядок важен:
 * прогон не может «знать» строку, которой ещё нет.
 */
export async function openEpic9Scenario(): Promise<Epic9Scenario> {
  const db = await openTestDatabase();
  const transport = new FakeTransport();
  const recorder = new ScenarioTransport(transport);
  const trace: ScenarioTraceEntry[] = [];
  const compactions: CompactionResult[] = [];
  const records = new Map<string, NoteSessionRecord>();
  const pullRecorder = recordingDriver(db.driver);
  let exchangePlan: ExchangePlan | null = null;

  const client = createApiClient({
    transport: recorder,
    apiOrigin: API_ORIGIN,
    getAccessToken: () => 'access-e9-e2e',
    getEpoch: () => EPOCH,
    random: () => 0.5,
    baseDelayMs: 500,
    sleep: async () => undefined,
  });

  const pushRunner = createPushRunner({
    driver: db.driver,
    client,
    getEpoch: () => EPOCH,
    // E11-S5: schedule-команды идут от активного редактора.
    getEditContext: (noteId) => ({
      noteId,
      editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
      fence: 1,
    }),
    random: () => 0.5,
    baseDelayMs: 500,
    sleep: async () => undefined,
  });

  const pullRunner = createPullRunner({
    driver: pullRecorder.driver,
    client,
    getUserId: () => USER_ID,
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
    getUserId: () => USER_ID,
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

      if (plan?.frame !== undefined) {
        const record = records.get(CHECKLIST_NOTE_ID);

        // Ровно то, что делает движок: кадр `SYNC` уходит в порт `onUpdate` с
        // поколением тикета, а применяет его `receiveRemoteUpdate` (AD-35).
        record?.realtime.emitUpdate(plan.frame, EPOCH);
        await record?.controller.settle();
      }

      if (plan?.acknowledge !== true) return { notes: [] };

      const notes: SyncDurableStateVector[] = [];

      for (const noteId of noteIds) {
        const record = records.get(noteId);
        const doc = record?.doc();

        if (record === undefined || doc === undefined || doc === null) continue;

        notes.push({
          noteId,
          generation: 1,
          durableStateVector: Y.encodeStateVector(doc),
        });
      }

      return { notes };
    },
    compact: async (input): Promise<void> => {
      trace.push('compaction');

      const result = await compactWithDurableStateVector(
        {
          noteId: input.noteId,
          generation: input.generation,
          durableStateVector: input.durableStateVector,
          now: FIXED_NOW,
        },
        { openDatabase: async () => db },
      );

      compactions.push(result);
    },
    now: () => FIXED_NOW,
  });

  /** Открывает сессию заметки: порт чек-листа, настоящая дверь, фейковый сокет. */
  async function openNoteSession(noteId: string): Promise<NoteSessionRecord> {
    // Вторая сессия той же заметки удвоила бы подписчиков и оставила первый
    // документ живым: фикстура закрывает прошлую, как это сделал бы продукт.
    records.get(noteId)?.close();

    const realtime = createFakeRealtime(1);
    const opens: OpenResult[] = [];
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
          // Вид расписания — из той же строки проекции, что уже прочитана (E9-S3).
          scheduleKind: readChecklistScheduleKind(row.raw_json),
        };
      },
      readAvailability: async (note): Promise<NoteSessionAvailability> => {
        const state = await readNoteContentState(db.driver, note.noteId, note.generation);
        // Причина недоступности — из того же реестра, что у продукта: выдуманная
        // причина скрыла бы настоящую (AD-38).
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

        opens.push({
          noteId: note.noteId,
          snapshotStateBytes: opened.snapshotStateBytes,
          tailCount: opened.tailCount,
          appliedSeq: opened.appliedSeq,
        });

        doc = opened.doc;

        return opened.doc;
      },
      downloadContent: async (note): Promise<NoteContentLoadResult> =>
        loadNoteContent(
          { client, openDatabase, titleWriter: inertTitleWriter(), now: () => FIXED_NOW },
          { noteId: note.noteId, noteType: note.noteType, noteGeneration: note.generation },
        ),
      receiveUpdate: async (input) => receiveRemoteUpdate(input, { openDatabase }),
      recordDurableStateVector: () => undefined,
      commitLocalUpdate: async (input) => commitLocalUpdate(input, { openDatabase }),
      commitChecklistMutation: async (input) => commitChecklistMutation(input, { openDatabase }),
      // E11-S5: пункты пишутся только в подтверждённой редакции.
      acquireEditLease: async () => ({
        ok: true,
        lease: {
          editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
          fence: 1,
          expiresAt: '2026-12-16T00:00:30.000Z',
          holderUserId: USER_ID,
          noteGeneration: 1,
          workspaceAuthorizationEpoch: 1,
          acquiredAt: '2026-12-16T00:00:00.000Z',
        },
      }),
      releaseEditLease: async () => undefined,
      resendPendingTail: async (input) => resendPendingTail(input, { openDatabase }),
      realtime: realtime.port,
      ticketProvider: {
        request: async () => ({
          socketUrl: 'wss://realtime.test/v1/realtime?ticket=e9',
          noteGeneration: 1,
        }),
      },
      getEpoch: () => EPOCH,
      setOpenNoteId: () => undefined,
    };

    const controller = createNoteSession(deps);

    const record: NoteSessionRecord = {
      noteId,
      controller,
      realtime,
      opens,
      doc: () => doc,
      bytes: () => {
        if (doc === null) throw new Error('note document is closed');

        return Y.encodeStateAsUpdate(doc);
      },
      editor: (mode: ChecklistCheckMode = 'document') =>
        createChecklistEditor(
          controller.readChecklistDocument(),
          'CHECKLIST',
          mode,
          controller.getView().pendingSend,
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
      },
    };

    records.set(noteId, record);

    return record;
  }

  const scenario: Epic9Scenario = {
    db,
    recorder,
    client,
    session,
    trace,
    compactions,
    pullTransactions: () => pullRecorder.transactions,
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
        userId: USER_ID,
        noteId,
        epoch: EPOCH,
        sessionState: 'AUTHENTICATED',
      });
      await record.controller.requestEdit();

      return record;
    },
    noteSession: (noteId) => records.get(noteId),
    closeNote: (noteId) => {
      records.get(noteId)?.close();
    },
    async readCursor() {
      const rows = await db.driver.getAll<{ cursor: string | null; watermark: string | null }>(
        'SELECT cursor, watermark FROM sync_state WHERE user_id = ?',
        [USER_ID],
      );
      const row = rows[0];

      return { cursor: row?.cursor ?? null, watermark: row?.watermark ?? null };
    },
    async countRows(table) {
      const rows = await db.driver.getAll<{ total: number }>(
        `SELECT COUNT(*) AS total FROM ${table}`,
      );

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
    async occurrence(occurrenceId) {
      const rows = await db.driver.getAll<OccurrenceRow>(
        `SELECT id, note_id, note_type, schedule_kind, local_date, status, checklist_state, version
         FROM occurrences WHERE id = ?`,
        [occurrenceId],
      );

      return rows[0];
    },
    async countNotes() {
      const rows = await db.driver.getAll<{ total: number }>('SELECT COUNT(*) AS total FROM notes');

      return rows[0]?.total ?? 0;
    },
    async snapshot() {
      const tables: TableSnapshot[] = [];

      for (const table of SESSION_SCOPED_TABLES) {
        const rows = await db.driver.getAll<Readonly<Record<string, unknown>>>(
          `SELECT * FROM ${table}`,
        );

        tables.push({ table, count: rows.length, digest: digestRows(rows) });
      }

      // Новых таблиц эпик не заводит: «девять» — восемь таблиц плюс версия схемы.
      const version = await scenario.schemaVersion();

      tables.push({ table: 'schema_version', count: version, digest: `v${version}` });

      return tables;
    },
    async rows<T>(sql: string, params: readonly (string | number)[] = []) {
      return db.driver.getAll<T>(sql, [...params]);
    },
    async schemaVersion() {
      const rows = await db.driver.getAll<{ user_version: number }>(USER_VERSION_SQL);

      return rows[0]?.user_version ?? -1;
    },
    async close() {
      for (const record of Array.from(records.values())) {
        record.close();
      }

      session.dispose();
      await db.close();
    },
  };

  return scenario;
}

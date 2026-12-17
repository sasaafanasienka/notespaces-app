/**
 * Фикстура сквозного сценария эпика E8 (E8-S7; AD-10, AD-11, AD-13, AD-30, AD-32,
 * AD-36, AD-38, AD-39, AD-48).
 *
 * Здесь только то, что нужно одному сценарию и ни одному другому тесту: настоящая
 * SQLite, сценарный транспорт без сети, два пользователя с разными поколениями
 * сессии, фейковый сервер workspace-операций по контракту 1.1.0, реальная сессия
 * AD-30 и снимки таблиц. Утверждений здесь нет — они в `endToEnd.test.ts`.
 *
 * Границы, из которых фикстура не выходит:
 * - **сеть — только через `FakeTransport`.** `globalThis.fetch` и `WebSocket` в
 *   тестах бросают (`src/test/setup.ts`); все ответы объявлены шагами, поэтому
 *   «сколько запросов» и «какие коды» — числа, а не впечатление.
 * - **продуктовые пути, а не самодельный HTTP.** Все операции собираются
 *   группами `entities/workspace/model/workspaceApi` — теми же дверями, которые
 *   держат экраны (AD-50, AD-51).
 * - **два пользователя — два `auth`.** У A поколение 1, у B — 2: ответ чужого
 *   поколения отбрасывается до разбора (AD-36), и это проверяется на настоящем
 *   клиенте.
 * - **B читает только сеть.** Локальная база принадлежит устройству A; шаги B —
 *   приём приглашения и чтение списка. Локальные чтения в сценарии — A, и это
 *   названо в § `[E8]`, а не выдано за «два устройства».
 * - **ни контента в счётчиках.** Фикстура отдаёт строки, длины, состояния и
 *   дайджесты; ни email, ни токена, ни текста заметок в утверждения не попадает
 *   (AD-39).
 */

import * as Y from 'yjs';

import type { ApiClient, HttpRequest, HttpResponse, HttpTransport } from '@/shared/api';
import { FakeTransport, type FakeStep } from '@/shared/api/__tests__/fakeTransport';
import {
  commitLocalUpdate,
  compactWithDurableStateVector,
  DOCUMENT_SCHEMA_VERSION,
  isWorkspaceFenced,
  type CompactionResult,
} from '@/shared/lib/content';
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
  workspaceUpsertChange,
} from '@/shared/lib/sync/__tests__/pullSupport';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  createInvitationAcceptOperations,
  createWorkspaceApiClient,
  createWorkspaceInvitationOperations,
  createWorkspaceLifecycleOperations,
  createWorkspaceOperations,
  type WorkspaceSessionAuth,
} from '@/entities/workspace/model/workspaceApi';

/** База API сценария: сравнение URL целиком, без реального хоста. */
export const API_ORIGIN = 'https://api.test/v1';

/** Владелец сценария: создаёт область, приглашает, удаляет, восстанавливает. */
export const USER_A = '01K8E8USERA000000000000001';

/** Приглашённый: принимает приглашение и видит область в своём списке. */
export const USER_B = '01K8E8USERB000000000000002';

/** Access-токен A: проверяется, что он едет только заголовком. */
export const TOKEN_A = 'access-e8-owner';

/** Access-токен B: второй сессии не достаётся ничего от первой. */
export const TOKEN_B = 'access-e8-guest';

/** Личная область в ответе сервера и в проекции (AD-10). */
export const PERSONAL_ID = '01K8E8PERSONAL000000000001';

/** Личная заметка `TEXT` (в проекции, не трогается ни одной E8-операцией). */
export const TEXT_NOTE_ID = '01K8E8NOTE0000000000000001';

/** Вторая личная заметка: дайджест `notes` PERSONAL считается по двум строкам. */
export const SECOND_NOTE_ID = '01K8E8NOTE0000000000000002';

/** Личная заметка `CHECKLIST` с настоящим хвостом: на ней живёт компакция. */
export const CHECKLIST_NOTE_ID = '01K8E8NOTE0000000000000003';

/** Заметка общей области: приходит pull'ом после создания области. */
export const SHARED_NOTE_ID = '01K8E8NOTE0000000000000004';

/** Область, которую создаёт A: `id` — ULID клиента из намерения. */
export const SHARED_WORKSPACE_ID = '01K8E8SHARED00000000000001';

/** Идентификатор первого намерения: сервер отказывает ему `409`, область не создаётся. */
export const REJECTED_INTENT_ID = '01K8E8ATTEMPT000000000001';

/** Ключ первого (отвергнутого) намерения: тот же на повтор, но не на новое имя. */
export const KEY_REJECTED_INTENT = '01K8E8KEYREJECTED000000001';

/** Ключ создания области: один на намерение, повтор — те же байты. */
export const KEY_CREATE = '01K8E8KEYCREATE00000000001';

/** Ключ приглашения B. */
export const KEY_INVITE_B = '01K8E8KEYINVITEB0000000001';

/** Ключ второго приглашения: оно останется `PENDING` и будет отозвано (`204`). */
export const KEY_INVITE_PENDING = '01K8E8KEYINVITEP0000000001';

/** Ключ восстановления: один на намерение (AC5). */
export const KEY_RESTORE = '01K8E8KEYRESTORE0000000001';

/** Ключ попытки восстановления во время саги: сервер ответит `409`. */
export const KEY_RESTORE_DURING_SAGA = '01K8E8KEYRESTOREB000000001';

/** Приглашение B (будет принято). */
export const INVITATION_B_ID = '01K8E8INVITE00000000000001';

/** Второе приглашение: остаётся `PENDING`, отзывается после восстановления. */
export const INVITATION_PENDING_ID = '01K8E8INVITE00000000000002';

/** Токен приглашения B: 32…512, уходит только телом (AD-13). */
export const INVITE_TOKEN_B = 'e8-invitation-token-0000000000000000001';

/** Токен второго приглашения: им B пробует принять область во время саги. */
export const INVITE_TOKEN_PENDING = 'e8-invitation-token-0000000000000000002';

/** Email приглашённого: данные строки, в утверждения и печать не попадают (AD-39). */
export const EMAIL_B = 'friend@example.com';

/** Email второго приглашённого: тоже не печатается. */
export const EMAIL_PENDING = 'colleague@example.com';

/** Первое имя области: его отвергнет `409 IDEMPOTENCY_KEY_REUSED`. */
export const REJECTED_NAME = 'Дача';

/** Имя области после переименования (AC1: `version` растёт, имя — из ответа). */
export const RENAMED_NAME = 'Дача у озера';

/** Часы сценария: фиксированный шаг, чтобы время не влияло на данные. */
const FIXED_NOW = 1_763_241_600_000;

/** Шаг транспорта с JSON-телом: один ответ контракта. */
export function jsonStep(status: number, body: unknown): FakeStep {
  return {
    status,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

/** Документ `application/problem+json` с кодом контракта. */
export function problemStep(status: number, code: string): FakeStep {
  return {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
    body: JSON.stringify({ type: 'about:blank', title: code, status, code, traceId: `t-${code}` }),
  };
}

/** `Workspace` контракта 1.1.0: ровно обязательные поля, ничего лишнего. */
export function workspaceBody(input: {
  readonly id?: string;
  readonly kind?: 'PERSONAL' | 'SHARED';
  readonly lifecycle?: 'READY' | 'DELETING' | 'TOMBSTONED';
  readonly name?: string;
  readonly role?: 'OWNER' | 'MEMBER';
  readonly ownerId?: string;
  readonly version?: number;
}): Record<string, unknown> {
  return {
    id: input.id ?? SHARED_WORKSPACE_ID,
    kind: input.kind ?? 'SHARED',
    lifecycle: input.lifecycle ?? 'READY',
    name: input.name ?? REJECTED_NAME,
    role: input.role ?? 'OWNER',
    ownerId: input.ownerId ?? USER_A,
    version: input.version ?? 1,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T10:00:00Z',
  };
}

/** `Invitation` контракта: поля токена в форме нет и быть не может (AD-13). */
export function invitationBody(input: {
  readonly id: string;
  readonly email: string;
  readonly status?: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';
}): Record<string, unknown> {
  return {
    id: input.id,
    workspaceId: SHARED_WORKSPACE_ID,
    email: input.email,
    status: input.status ?? 'PENDING',
    expiresAt: '2026-11-23T09:00:00Z',
    createdAt: '2026-11-16T09:10:00Z',
  };
}

/** Один записанный запрос: метод, URL, заголовки, тело и код ответа (AD-39). */
export interface RecordedCall {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
  /** Код ответа; `0` — транспорт отказал (сеть), ответа не было. */
  readonly status: number;
}

/**
 * Транспорт сценария: `FakeTransport` плюс журнал ответов.
 *
 * Журнал нужен не для отладки: «сколько запросов каждого метода», «какие коды»,
 * «какой заголовок ушёл» — это числа приёмки, и они берутся из факта, а не из
 * ожидания теста. Своей очереди ответов у обёртки нет: сценарий объявляет шаги
 * ровно в одном месте.
 */
export class ScenarioTransport implements HttpTransport {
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
        headers: { ...request.headers },
        body: request.body,
        status: response.status,
      });

      return response;
    } catch (error) {
      // Отказ транспорта не имеет кода ответа: считаем его нулём, чтобы «сеть
      // упала» было видно в числах отдельно от `4xx`/`5xx`.
      this.calls.push({
        method: request.method,
        url: request.url,
        headers: { ...request.headers },
        body: request.body,
        status: 0,
      });

      throw error;
    }
  }

  get remaining(): number {
    return this.inner.remaining;
  }
}

/** Доступ к сессии одного пользователя: токен, refresh и поколение (AD-36). */
export interface ScenarioActor {
  readonly userId: string;
  readonly epoch: number;
  readonly auth: WorkspaceSessionAuth;
  /** Клиент сценария: тот же, что у сессии синхронизации (push/pull). */
  readonly client: ApiClient;
  /** Сколько раз вызывался single-flight refresh. */
  readonly refreshCalls: () => number;
  readonly operations: ReturnType<typeof createWorkspaceOperations>;
  readonly lifecycle: ReturnType<typeof createWorkspaceLifecycleOperations>;
  readonly invitations: ReturnType<typeof createWorkspaceInvitationOperations>;
  readonly accept: ReturnType<typeof createInvitationAcceptOperations>;
}

/** Создаёт актора: свой `auth` на пользователя, общий транспорт сценария. */
export function createActor(input: {
  readonly userId: string;
  readonly epoch: number;
  readonly token: string;
  readonly transport: HttpTransport;
}): ScenarioActor {
  let refreshes = 0;

  const auth: WorkspaceSessionAuth = {
    getAccessToken: () => input.token,
    async refreshAccess() {
      refreshes += 1;
    },
    getEpoch: () => input.epoch,
  };

  const options = { auth, transport: input.transport, apiOrigin: API_ORIGIN };

  return {
    userId: input.userId,
    epoch: input.epoch,
    auth,
    client: createWorkspaceApiClient(options),
    refreshCalls: () => refreshes,
    operations: createWorkspaceOperations(options),
    lifecycle: createWorkspaceLifecycleOperations(options),
    invitations: createWorkspaceInvitationOperations(options),
    accept: createInvitationAcceptOperations(options),
  };
}

/** Снимок одной таблицы: число строк и дайджест значений, а не только `COUNT(*)`. */
export interface TableSnapshot {
  readonly table: string;
  readonly count: number;
  readonly digest: string;
}

/** Вызовы портов сессии по порядку (AD-30). */
export type ScenarioTraceEntry = 'push' | 'pull' | 'tickets' | 'yjs-exchange' | 'compaction';

/** Сценарий целиком: база, транспорт, два пользователя и сессия. */
export interface Epic8Scenario {
  readonly db: Db;
  readonly transport: FakeTransport;
  readonly recorder: ScenarioTransport;
  readonly a: ScenarioActor;
  readonly b: ScenarioActor;
  readonly session: SyncSession;
  /** Вызовы портов по порядку (AD-30). */
  readonly trace: ScenarioTraceEntry[];
  /** Чем закончилась каждая компакция прогона. */
  readonly compactions: CompactionResult[];
  /** Сколько строк вычистил барьер отзыва доступа (единственный путь чистки — `purge`). */
  readonly purges: () => number;
  /** Сколько изменений пришло `fenced` (барьер E6-S5). */
  readonly fenced: () => number;
  /** Номера засеянных строк хвоста: структуры и чистое удаление. */
  readonly seed: { readonly structuredSeq: number; readonly deleteSetSeq: number };
  /** Один прогон сессии. */
  run(reason?: SyncTriggerReason): Promise<SyncRunResult>;
  /** Поставить шаги транспорта перед шагом сценария. */
  script(...steps: readonly FakeStep[]): void;
  /** Курсор и watermark пользователя A. */
  readCursor(): Promise<{ cursor: string | null; watermark: string | null }>;
  /** Снимок всех таблиц сессии плюс версия схемы (девятая проверка). */
  snapshot(): Promise<readonly TableSnapshot[]>;
  /** Число строк `notes`, принадлежащих личной области. */
  countPersonalNotes(): Promise<number>;
  /** Дайджест строк `notes` личной области. */
  digestPersonalNotes(): Promise<string>;
  /** Число строк outbox: workspace-операции не кладут туда ничего (AD-48). */
  countOutbox(): Promise<number>;
  /** Число строк `access_revocations`: отзыв доступа в прогоне не случался. */
  countAccessRevocations(): Promise<number>;
  /** Область не в барьере: ни одна E8-операция его не поднимала (AD-32). */
  isFenced(): boolean;
  close(): Promise<void>;
}

/** Детерминированный генератор идентификаторов: список на намерение. */
export function idSequence(ids: readonly string[]): () => string {
  let index = 0;

  return () => {
    const value = ids[index] ?? ids[ids.length - 1] ?? '';
    index += 1;

    return value;
  };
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

/**
 * Засевает хвост `CHECKLIST`-заметки двумя строками: структуры и чистое удаление.
 *
 * Обе строки пишет `commitLocalUpdate` — боевой путь локальной правки (как E7-S8):
 * своя вставка в `yjs_updates` разошлась бы с тем, что читает компакция.
 * `send: () => false` — «сокета нет»: строка ждёт соединения, а не подтверждения.
 */
async function seedChecklistTail(
  db: Db,
  noteId: string,
): Promise<{ structuredSeq: number; deleteSetSeq: number; doc: Y.Doc }> {
  const doc = new Y.Doc();

  doc.getMap('meta').set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
  doc.getMap('meta').set('noteType', 'CHECKLIST');
  doc.getText('title').insert(0, 'T');

  const items = doc.getArray<Y.Map<unknown>>('items');
  for (const text of ['A', 'B']) {
    const item = new Y.Map<unknown>();
    item.set('id', `item-${text}`);
    item.set('text', text);
    item.set('checked', false);
    items.push([item]);
  }

  const openDatabase = async (): Promise<Pick<Db, 'driver'>> => db;
  const structures = Y.encodeStateAsUpdate(doc);
  const beforeDelete = Y.encodeStateVector(doc);

  const structured = await commitLocalUpdate(
    { noteId, generation: 1, update: structures, send: () => false },
    { openDatabase },
  );

  doc.getText('title').delete(0, 1);

  const deletion = Y.encodeStateAsUpdate(doc, beforeDelete);
  const deleteSet = await commitLocalUpdate(
    { noteId, generation: 1, update: deletion, send: () => false },
    { openDatabase },
  );

  return { structuredSeq: structured.seq, deleteSetSeq: deleteSet.seq, doc };
}

/**
 * Открывает сценарий: база, транспорт, два пользователя, сессия и засеянный хвост.
 *
 * Порядок важен: хвост `CHECKLIST` пишется до первого прогона, чтобы первый же
 * прогон мог доказать компакцию по DV этого прогона (AD-34 + Q1), а не
 * «когда-нибудь потом».
 */
export async function openEpic8Scenario(): Promise<Epic8Scenario> {
  const db = await openTestDatabase();
  const transport = new FakeTransport();
  const recorder = new ScenarioTransport(transport);
  const trace: ScenarioTraceEntry[] = [];
  const compactions: CompactionResult[] = [];

  const seeded = await seedChecklistTail(db, CHECKLIST_NOTE_ID);
  const durableStateVector = Y.encodeStateVector(seeded.doc);
  const openDatabase = async (): Promise<Pick<Db, 'driver'>> => db;

  const a = createActor({ userId: USER_A, epoch: 1, token: TOKEN_A, transport: recorder });
  const b = createActor({ userId: USER_B, epoch: 2, token: TOKEN_B, transport: recorder });

  const pushRunner = createPushRunner({
    driver: db.driver,
    client: a.client,
    getEpoch: () => 1,
    // E11-S5: schedule-команды в сценарии идут от активного редактора.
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
    driver: db.driver,
    client: a.client,
    getUserId: () => USER_A,
    getEpoch: () => 1,
    now: () => FIXED_NOW,
  });

  let purged = 0;
  let fencedChanges = 0;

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

        const result = await pullRunner.pull();

        if (result.outcome === 'complete') {
          purged += result.purges.length;
          fencedChanges += result.fenced;
        }

        return result;
      },
    },
    getSessionState: () => 'AUTHENTICATED',
    getUserId: () => USER_A,
    getEpoch: () => 1,
    readOpenNoteIds: () => [CHECKLIST_NOTE_ID],
    requestTickets: async (noteIds): Promise<SyncTicketStep> => {
      trace.push('tickets');

      return { requested: noteIds.length, failed: [] };
    },
    exchange: async (noteIds): Promise<SyncExchangeStep> => {
      trace.push('yjs-exchange');

      const notes: SyncDurableStateVector[] = noteIds.includes(CHECKLIST_NOTE_ID)
        ? [{ noteId: CHECKLIST_NOTE_ID, generation: 1, durableStateVector }]
        : [];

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
        { openDatabase },
      );

      compactions.push(result);
    },
    now: () => FIXED_NOW,
  });

  const scenario: Epic8Scenario = {
    db,
    transport,
    recorder,
    a,
    b,
    session,
    trace,
    compactions,
    seed: { structuredSeq: seeded.structuredSeq, deleteSetSeq: seeded.deleteSetSeq },
    purges: () => purged,
    fenced: () => fencedChanges,
    run: (reason = 'gesture') => session.runSync(reason),
    script: (...steps) => {
      transport.push(...steps);
    },
    async readCursor() {
      const rows = await db.driver.getAll<{ cursor: string | null; watermark: string | null }>(
        'SELECT cursor, watermark FROM sync_state WHERE user_id = ?',
        [USER_A],
      );
      const row = rows[0];

      return { cursor: row?.cursor ?? null, watermark: row?.watermark ?? null };
    },
    async snapshot() {
      const tables: TableSnapshot[] = [];

      for (const table of SESSION_SCOPED_TABLES) {
        const rows = await db.driver.getAll<Readonly<Record<string, unknown>>>(
          `SELECT * FROM ${table}`,
        );

        tables.push({ table, count: rows.length, digest: digestRows(rows) });
      }

      // Девятая проверка: версия схемы. Новых таблиц нет по инварианту эпика, и
      // «девять» в стори — это восемь таблиц плюс версия схемы, а не девятая
      // таблица: девятая была бы новой таблицей, что запрещено (AD-25).
      const version = await db.driver.getAll<{ user_version: number }>('PRAGMA user_version');
      const schemaVersion = version[0]?.user_version ?? -1;

      tables.push({
        table: 'schema_version',
        count: schemaVersion,
        digest: `v${schemaVersion}`,
      });

      return tables;
    },
    async countPersonalNotes() {
      const rows = await db.driver.getAll<{ total: number }>(
        'SELECT COUNT(*) AS total FROM notes WHERE workspace_id = ?',
        [PERSONAL_ID],
      );

      return rows[0]?.total ?? 0;
    },
    async digestPersonalNotes() {
      const rows = await db.driver.getAll<Readonly<Record<string, unknown>>>(
        'SELECT * FROM notes WHERE workspace_id = ? ORDER BY id ASC',
        [PERSONAL_ID],
      );

      return digestRows(rows);
    },
    async countOutbox() {
      const rows = await db.driver.getAll<{ total: number }>('SELECT COUNT(*) AS total FROM outbox');

      return rows[0]?.total ?? 0;
    },
    async countAccessRevocations() {
      const rows = await db.driver.getAll<{ total: number }>(
        'SELECT COUNT(*) AS total FROM access_revocations',
      );

      return rows[0]?.total ?? 0;
    },
    isFenced: () => isWorkspaceFenced(SHARED_WORKSPACE_ID),
    close: async () => {
      scenario.session.dispose();
      seeded.doc.destroy();
      await db.close();
    },
  };

  return scenario;
}

/**
 * Страница pull с объявленным списком изменений и курсором.
 *
 * `snapshot: true` — только у первой страницы initial snapshot: она же несёт
 * `watermark`, который обязан совпадать до конца прохода (AD-30, E6-S4).
 */
export function pageOf(input: {
  readonly cursor: string;
  readonly changes: readonly ReturnType<typeof workspaceUpsertChange>[];
  readonly snapshot?: boolean;
}): FakeStep {
  return pullResponse(
    pullPage({
      changes: input.changes,
      nextCursor: input.cursor,
      hasMore: false,
      snapshot: input.snapshot ?? false,
      watermark: 'watermark-e8-1',
      authorizationGeneration: 1,
    }),
  );
}

/** `NOTE_UPSERT` контракта: заметка приходит pull'ом, а не пишется тестом в SQL. */
export { noteUpsertChange, workspaceUpsertChange };

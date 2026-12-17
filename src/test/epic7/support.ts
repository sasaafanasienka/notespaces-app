/**
 * Фикстура сквозного сценария эпика E7 (E7-S8; AD-14, AD-24, AD-30, AD-34, AD-39,
 * AD-49).
 *
 * Здесь только то, что нужно одному сценарию и ни одному другому тесту:
 * настоящая SQLite, сценарный транспорт без сети, две заметки в проекции
 * (`TEXT` и `CHECKLIST`), настоящий хвост `CHECKLIST` с удалением, окно
 * `GET /notes/{id}/occurrences` и порты `createSyncSession`. Утверждений здесь
 * нет — они в `endToEnd.test.ts`.
 *
 * Границы, из которых фикстура не выходит:
 * - **даты и id occurrence — данные фикстуры.** `localDate`, `startDate` и
 *   `occ:v1:` собираются только здесь и только как строки контракта: продуктовый
 *   код их не вычисляет (AD-14), а сценарий сравнивает их побайтово;
 * - **сессия одна и настоящая.** `createPushRunner`/`createPullRunner`/
 *   `createSyncSession` — боевые движки S3/S4/S7; подменены только порты тикетов,
 *   обмена и компакции, как в композиции `entities/note`;
 * - **компакция — существующая функция контентного слоя** по DV этого прогона,
 *   без своего критерия (AD-34 + поправка Q1);
 * - **окно — транспорт.** Один `GET /notes/{id}/occurrences?from&to` контракта и
 *   общая транзакционная запись движка (`applyOccurrenceUpsertsInTransaction`) —
 *   ровно две половины, которые собирает `createAppOccurrenceWindow` (E7-S6); SQL
 *   окно не пишет (AR8);
 * - **ни контента в счётчиках.** Фикстура отдаёт строки, длины и состояния; текст
 *   пунктов в утверждения не попадает (AD-39).
 */

import * as Y from 'yjs';

import { createApiClient, type ApiClient, type Occurrence, type SyncChange } from '@/shared/api';
import { FakeTransport, type FakeStep } from '@/shared/api/__tests__/fakeTransport';
import {
  commitLocalUpdate,
  compactWithDurableStateVector,
  DOCUMENT_SCHEMA_VERSION,
  openNoteDocument,
  readChecklistItems,
  type CompactionResult,
} from '@/shared/lib/content';
import {
  createPullRunner,
  createPushRunner,
  createSyncSession,
  applyOccurrenceUpsertsInTransaction,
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
  scheduleUpsertChange,
  workspaceUpsertChange,
} from '@/shared/lib/sync/__tests__/pullSupport';
import { appliedResult, pushResponse, rejectedResult } from '@/shared/lib/sync/__tests__/pushSupport';
import { commandIds } from '@/shared/lib/sync/outbox/__tests__/support';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

/** База API сценария: сравнение URL целиком, без реального хоста. */
export const SCENARIO_API_ORIGIN = 'https://api.test/v1';

/** Access-токен сценария: проверяется, что он едет только заголовком. */
export const SCENARIO_ACCESS_TOKEN = 'access-e7-e2e';

/** Пользователь сценария: ключ `sync_state` (AD-37). */
export const SCENARIO_USER_ID = '01JUSER000000000000000000A';

/** Личный workspace сценария. */
export const SCENARIO_WORKSPACE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5ZW';

/** Заметка `TEXT`: на ней проверяются команды расписания. */
export const TEXT_NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5ZA';

/** Заметка `CHECKLIST`: на ней проверяется overlay `CHECKLIST` + `RECURRING`. */
export const CHECKLIST_NOTE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5ZB';

/** Серверный id расписания `TEXT`-заметки: ULID из контракта. */
export const TEXT_SCHEDULE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5ZC';

/** Серверный id расписания `CHECKLIST`-заметки. */
export const CHECKLIST_SCHEDULE_ID = '01K8E9J6DGNQ4X2ZH4T7W3C5ZD';

/** Первая дата серии: строка сервера, клиент её не считает (AD-14, AD-40). */
export const FIRST_LOCAL_DATE = '2026-11-14';

/** Вторая дата серии: вторая строка окна. */
export const SECOND_LOCAL_DATE = '2026-11-15';

/** Серверный id occurrence `TEXT`-заметки: формула живёт только в фикстуре. */
export const TEXT_OCCURRENCE_ID = `occ:v1:${TEXT_SCHEDULE_ID}:1:${FIRST_LOCAL_DATE}`;

/** Серверные id occurrence `CHECKLIST`-заметки: их присылает окно. */
export const CHECKLIST_OCCURRENCE_IDS = [
  `occ:v1:${CHECKLIST_SCHEDULE_ID}:1:${FIRST_LOCAL_DATE}`,
  `occ:v1:${CHECKLIST_SCHEDULE_ID}:1:${SECOND_LOCAL_DATE}`,
] as const;

/** Пункты чек-листа документа: ULID-подобные id, текст только в документе. */
export const CHECKLIST_ITEMS = [
  { id: '01K8E9J6DGNQ4X2ZH4T7W3C5YM', text: 'A' },
  { id: '01K8E9J6DGNQ4X2ZH4T7W3C5YN', text: 'B' },
  { id: '01K8E9J6DGNQ4X2ZH4T7W3C5YP', text: 'C' },
] as const;

/** Пункт, который отмечается первым: id, а не текст (AD-39). */
export const FIRST_ITEM_ID = CHECKLIST_ITEMS[0].id;

/** Второй пункт: вторая отметка в другой дате. */
export const SECOND_ITEM_ID = CHECKLIST_ITEMS[1].id;

/** Третий пункт: отметка в той же дате, что и первая. */
export const THIRD_ITEM_ID = CHECKLIST_ITEMS[2].id;

/** Значение расписания `TEXT`-заметки: `ONE_TIME` (`recurrence: null`). */
export const TEXT_SCHEDULE_VALUE = {
  id: TEXT_SCHEDULE_ID,
  startDate: FIRST_LOCAL_DATE,
  timezone: 'Europe/Warsaw',
  recurrence: null,
} as const;

/** Значение расписания `CHECKLIST`-заметки: `WEEKLY`, форма контракта как есть. */
export const CHECKLIST_SCHEDULE_VALUE = {
  id: CHECKLIST_SCHEDULE_ID,
  startDate: FIRST_LOCAL_DATE,
  timezone: 'Europe/Warsaw',
  recurrence: {
    frequency: 'WEEKLY' as const,
    interval: 1,
    weekdays: ['MO', 'WE', 'FR'] as const,
    end: { count: 10 },
  },
} as const;

/** Вызов порта сессии в порядке прогона: то, что доказывает AD-30. */
export type ScenarioTraceEntry = 'push' | 'pull' | 'tickets' | 'yjs-exchange' | 'compaction';

/** Сырая строка `occurrences`: всё, что проверяет сценарий. */
export interface OccurrenceRow {
  readonly id: string;
  readonly note_id: string;
  readonly schedule_id: string;
  readonly note_type: string;
  readonly schedule_kind: string;
  readonly local_date: string;
  readonly status: string;
  readonly checklist_state: string | null;
  readonly version: number;
}

/** Сырая строка `schedules`. */
export interface ScheduleRow {
  readonly id: string;
  readonly note_id: string;
  readonly generation: number;
  readonly start_date: string;
  readonly timezone: string;
  readonly recurrence: string | null;
}

/** Строка outbox без payload: для счётчиков по типам и состоянию. */
export interface OutboxRow {
  readonly type: string;
  readonly state: string;
  readonly bytes: number;
}

/** Строка хвоста без байтов: для утверждений нужны номер и `acked`. */
export interface TailRow {
  readonly seq: number;
  readonly acked: number;
  readonly bytes: number;
}

/** Сценарий целиком: база, транспорт, сессия и чтения. */
export interface EpicScenario {
  readonly db: Db;
  readonly transport: FakeTransport;
  readonly client: ApiClient;
  readonly session: SyncSession;
  /** Вызовы портов по порядку (AD-30). */
  readonly trace: ScenarioTraceEntry[];
  /** Чем закончилась каждая компакция прогона. */
  readonly compactions: CompactionResult[];
  /** `commandId` следующей команды: детерминированные байты (AD-29). */
  readonly nextCommandId: () => string;
  /** Номера засеянных строк хвоста: структуры и чистое удаление. */
  readonly seed: { readonly structuredSeq: number; readonly deleteSetSeq: number };
  /** Один прогон сессии. */
  run(reason?: SyncTriggerReason): Promise<SyncRunResult>;
  /** Поставить шаги транспорта перед прогоном. */
  script(...steps: readonly FakeStep[]): void;
  /** Курсор и watermark пользователя. */
  readSyncPosition(): Promise<{ cursor: string | null; watermark: string | null }>;
  /** Версия заметки в проекции. */
  readNoteVersion(noteId: string): Promise<number | undefined>;
  /** Строка `schedules` заметки; `undefined` — расписания нет. */
  readSchedule(noteId: string): Promise<ScheduleRow | undefined>;
  /** Все строки `occurrences` в порядке `local_date`, `id`. */
  readOccurrences(): Promise<readonly OccurrenceRow[]>;
  /** Одна строка `occurrences`. */
  readOccurrence(occurrenceId: string): Promise<OccurrenceRow | undefined>;
  /** Все строки outbox: тип, состояние, длина payload. */
  readOutbox(): Promise<readonly OutboxRow[]>;
  /** Число строк таблицы. */
  countRows(
    table: 'notes' | 'schedules' | 'occurrences' | 'yjs_updates' | 'yjs_snapshot' | 'outbox',
  ): Promise<number>;
  /** Хвост `CHECKLIST`-заметки без байтов. */
  readChecklistTail(): Promise<readonly TailRow[]>;
  /** Документ `CHECKLIST` из базы: байты состояния и id пунктов. */
  readChecklistDocument(): Promise<{ stateBase64: string; itemIds: readonly string[] }>;
  /** Окно `GET /notes/{id}/occurrences`: один запрос и та же транзакция движка. */
  loadOccurrencesWindow(
    noteId: string,
    from: string,
    to: string,
  ): Promise<{ applied: number; ignored: number; fenced: number }>;
  close(): Promise<void>;
}

/** Часы сценария: фиксированный шаг, чтобы окно не зависело от машины. */
const FIXED_NOW = 1_763_155_200_000;

/**
 * Собирает документ `CHECKLIST`: `meta`, `title` и три пункта.
 *
 * `title` нужен не для отображения, а как материал для чистого удаления: строка
 * хвоста, несущая только delete set, получается удалением символа после того,
 * как структуры уже сохранены (AD-34 + поправка Q1).
 */
export function buildChecklistDocument(): Y.Doc {
  const doc = new Y.Doc();

  const meta = doc.getMap('meta');
  meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
  meta.set('noteType', 'CHECKLIST');
  doc.getText('title').insert(0, 'T');

  const items = doc.getArray<Y.Map<unknown>>('items');

  for (const item of CHECKLIST_ITEMS) {
    const entry = new Y.Map<unknown>();
    const text = new Y.Text();

    // `text` — `Y.Text` по контракту (E9-S1, AC6): эту фикстуру читает
    // `readChecklistItems` в сквозном сценарии, а строковый `text` там теперь
    // типизированный отказ, а не пустая строка.
    text.insert(0, item.text);
    entry.set('id', item.id);
    entry.set('text', text);
    entry.set('checked', false);
    items.push([entry]);
  }

  return doc;
}

/**
 * Засевает хвост `CHECKLIST`-заметки двумя строками: структуры и чистое удаление.
 *
 * Обе строки пишет `commitLocalUpdate`, то есть боевой путь локальной правки:
 * своя вставка в `yjs_updates` разошлась бы с тем, что читает `openNoteDocument`.
 * `send: () => false` — «сокета нет»: строка ждёт соединения, а не подтверждения.
 */
export async function seedChecklistTail(
  db: Db,
  noteId: string,
  doc: Y.Doc,
): Promise<{ readonly structuredSeq: number; readonly deleteSetSeq: number }> {
  const structures = Y.encodeStateAsUpdate(doc);
  const beforeDelete = Y.encodeStateVector(doc);
  const openDatabase = async (): Promise<Pick<Db, 'driver'>> => db;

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

  return { structuredSeq: structured.seq, deleteSetSeq: deleteSet.seq };
}

/** Первая страница initial snapshot: workspace и две заметки. */
export function initialSnapshotChanges(): readonly SyncChange[] {
  return [
    workspaceUpsertChange({
      changeId: 'ch-e7-workspace-1',
      workspaceId: SCENARIO_WORKSPACE_ID,
    }),
    noteUpsertChange({ changeId: 'ch-e7-text-1', noteId: TEXT_NOTE_ID, version: 1 }),
    noteUpsertChange({
      changeId: 'ch-e7-checklist-1',
      noteId: CHECKLIST_NOTE_ID,
      version: 1,
      extra: { type: 'CHECKLIST' },
    }),
  ];
}

/**
 * `SCHEDULE_UPSERT` `TEXT`-заметки.
 *
 * `recurrence` — параметр доставки: сервер материализует серию, клиент значение
 * только применяет (AD-14). `null`/отсутствие — одноразовое расписание.
 */
/**
 * `Schedule` контракта для поля `schedule` заметки: те же значения плюс адрес.
 *
 * `Note.schedule` — единственное место, где расписание приходит вместе с
 * заметкой, и `noteId`/`generation` в нём обязательны (проверка движка E7-S2).
 */
export function noteScheduleField(
  value: typeof TEXT_SCHEDULE_VALUE | typeof CHECKLIST_SCHEDULE_VALUE,
  noteId: string,
  generation: number,
): Record<string, unknown> {
  return {
    id: value.id,
    noteId,
    generation,
    startDate: value.startDate,
    timezone: value.timezone,
    recurrence: value.recurrence,
  };
}

export function textScheduleChange(input: {
  readonly changeId: string;
  readonly generation: number;
  readonly startDate?: string;
  readonly timezone?: string;
  readonly recurrence?: { readonly frequency: 'DAILY'; readonly interval: number } | null;
}): SyncChange {
  return scheduleUpsertChange({
    changeId: input.changeId,
    noteId: TEXT_NOTE_ID,
    scheduleId: TEXT_SCHEDULE_ID,
    generation: input.generation,
    startDate: input.startDate ?? FIRST_LOCAL_DATE,
    timezone: input.timezone ?? TEXT_SCHEDULE_VALUE.timezone,
    recurrence: input.recurrence === undefined ? null : input.recurrence,
  });
}

/** `SCHEDULE_UPSERT` `CHECKLIST`-заметки: серия, по которой приходят даты. */
export function checklistScheduleChange(changeId: string): SyncChange {
  return scheduleUpsertChange({
    changeId,
    noteId: CHECKLIST_NOTE_ID,
    scheduleId: CHECKLIST_SCHEDULE_ID,
    generation: 1,
    startDate: FIRST_LOCAL_DATE,
    timezone: CHECKLIST_SCHEDULE_VALUE.timezone,
    recurrence: CHECKLIST_SCHEDULE_VALUE.recurrence,
  });
}

/** `OCCURRENCE_UPSERT` контракта для одной строки фикстуры. */
export function occurrenceChange(input: {
  readonly changeId: string;
  readonly occurrenceId: string;
  readonly noteId: string;
  readonly scheduleId: string;
  readonly localDate: string;
  readonly noteType: 'TEXT' | 'CHECKLIST';
  readonly scheduleKind: 'ONE_TIME' | 'RECURRING';
  readonly status?: 'ACTIVE' | 'SKIPPED';
  readonly version?: number;
  readonly checklistState?: Readonly<Record<string, boolean>>;
}): SyncChange {
  return occurrenceUpsertChange({
    changeId: input.changeId,
    occurrenceId: input.occurrenceId,
    noteId: input.noteId,
    scheduleId: input.scheduleId,
    localDate: input.localDate,
    noteType: input.noteType,
    scheduleKind: input.scheduleKind,
    status: input.status,
    version: input.version,
    checklistState: input.checklistState,
  });
}

/** Элемент окна: тот же `Occurrence`, что несёт `OCCURRENCE_UPSERT`. */
export function occurrenceWindowItem(input: {
  readonly occurrenceId: string;
  readonly localDate: string;
  readonly scheduleKind?: 'ONE_TIME' | 'RECURRING';
  readonly version?: number;
  readonly status?: 'ACTIVE' | 'SKIPPED';
  readonly checklistState?: Readonly<Record<string, boolean>>;
}): Occurrence {
  return {
    id: input.occurrenceId,
    noteId: CHECKLIST_NOTE_ID,
    scheduleId: CHECKLIST_SCHEDULE_ID,
    noteType: 'CHECKLIST',
    scheduleKind: input.scheduleKind ?? 'RECURRING',
    localDate: input.localDate,
    status: input.status ?? 'ACTIVE',
    version: input.version ?? 1,
    checklistState: input.checklistState ?? {},
  };
}

/** `200` окна: `{ items }` контракта. */
export function occurrenceWindowResponse(items: readonly Occurrence[]): FakeStep {
  return {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  };
}

/** Страница pull с одним курсором: `hasMore:false` — «дочитано». */
export function donePage(input: {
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
    }),
  );
}

/** Ответ push по одной команде: `APPLIED`/`duplicate` с версией сущности. */
export function appliedPush(
  commandId: string,
  entityId: string,
  version: number,
  duplicate = false,
): FakeStep {
  return pushResponse([appliedResult(commandId, entityId, version, duplicate)]);
}

/** Ответ push по двум командам: `APPLIED` и `REJECTED` контракта (AD-38). */
export function mixedPush(
  appliedCommandId: string,
  entityId: string,
  version: number,
  rejectedCommandId: string,
  code: string,
): FakeStep {
  return pushResponse([
    appliedResult(appliedCommandId, entityId, version),
    rejectedResult(rejectedCommandId, code),
  ]);
}

/**
 * Открывает сценарий: база, транспорт, клиент, сессия и засеянный хвост.
 *
 * Порядок инициализации важен: хвост `CHECKLIST` пишется до первого прогона, чтобы
 * первый же прогон мог доказать компакцию по DV этого прогона (AD-34), а не
 * «когда-нибудь потом».
 */
export async function openEpicScenario(): Promise<EpicScenario> {
  const db = await openTestDatabase();
  const transport = new FakeTransport();
  const trace: ScenarioTraceEntry[] = [];
  const compactions: CompactionResult[] = [];
  const nextCommandId = commandIds();

  const client = createApiClient({
    transport,
    apiOrigin: SCENARIO_API_ORIGIN,
    getAccessToken: () => SCENARIO_ACCESS_TOKEN,
    getEpoch: () => 1,
    random: () => 0.5,
    baseDelayMs: 500,
    sleep: async () => undefined,
  });

  const checklistDoc = buildChecklistDocument();
  const seed = await seedChecklistTail(db, CHECKLIST_NOTE_ID, checklistDoc);

  const durableStateVector = Y.encodeStateVector(checklistDoc);
  const openDatabase = async (): Promise<Pick<Db, 'driver'>> => db;

  const pushRunner = createPushRunner({
    driver: db.driver,
    client,
    getEpoch: () => 1,
    // E11-S5: сценарий E7 пишет расписание от подтверждённого редактора.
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
    client,
    getUserId: () => SCENARIO_USER_ID,
    getEpoch: () => 1,
    now: () => FIXED_NOW,
  });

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
    getUserId: () => SCENARIO_USER_ID,
    getEpoch: () => 1,
    readOpenNoteIds: () => [TEXT_NOTE_ID, CHECKLIST_NOTE_ID],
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

  const scenario: EpicScenario = {
    db,
    transport,
    client,
    session,
    trace,
    compactions,
    nextCommandId,
    seed,
    run: (reason = 'gesture') => session.runSync(reason),
    script: (...steps) => {
      transport.push(...steps);
    },
    async readSyncPosition() {
      const rows = await db.driver.getAll<{ cursor: string | null; watermark: string | null }>(
        'SELECT cursor, watermark FROM sync_state WHERE user_id = ?',
        [SCENARIO_USER_ID],
      );
      const row = rows[0];

      return { cursor: row?.cursor ?? null, watermark: row?.watermark ?? null };
    },
    async readNoteVersion(noteId) {
      const rows = await db.driver.getAll<{ version: number }>(
        'SELECT version FROM notes WHERE id = ?',
        [noteId],
      );

      return rows[0]?.version;
    },
    async readSchedule(noteId) {
      const rows = await db.driver.getAll<ScheduleRow>(
        `SELECT id, note_id, generation, start_date, timezone, recurrence
         FROM schedules WHERE note_id = ?`,
        [noteId],
      );

      return rows[0];
    },
    async readOccurrences() {
      return db.driver.getAll<OccurrenceRow>(
        `SELECT id, note_id, schedule_id, note_type, schedule_kind, local_date, status,
                checklist_state, version
         FROM occurrences ORDER BY local_date ASC, id ASC`,
      );
    },
    async readOccurrence(occurrenceId) {
      const rows = await db.driver.getAll<OccurrenceRow>(
        `SELECT id, note_id, schedule_id, note_type, schedule_kind, local_date, status,
                checklist_state, version
         FROM occurrences WHERE id = ?`,
        [occurrenceId],
      );

      return rows[0];
    },
    async readOutbox() {
      return db.driver.getAll<OutboxRow>(
        'SELECT type, state, length(payload_json) AS bytes FROM outbox ORDER BY rowid ASC',
      );
    },
    async countRows(table) {
      const rows = await db.driver.getAll<{ total: number }>(`SELECT COUNT(*) AS total FROM ${table}`);

      return rows[0]?.total ?? 0;
    },
    async readChecklistTail() {
      return db.driver.getAll<TailRow>(
        `SELECT seq, acked, length("update") AS bytes
         FROM yjs_updates WHERE note_id = ? ORDER BY seq ASC`,
        [CHECKLIST_NOTE_ID],
      );
    },
    async readChecklistDocument() {
      const opened = await openNoteDocument(
        { noteId: CHECKLIST_NOTE_ID, generation: 1, noteType: 'CHECKLIST' },
        { openDatabase },
      );

      try {
        return {
          stateBase64: Buffer.from(Y.encodeStateAsUpdate(opened.doc)).toString('base64'),
          itemIds: readChecklistItems(opened.doc).map((item) => item.id),
        };
      } finally {
        opened.doc.destroy();
      }
    },
    async loadOccurrencesWindow(noteId, from, to) {
      // Две половины окна ровно те, что собирает `createAppOccurrenceWindow`
      // (E7-S6): один `GET` контракта и общая транзакционная запись движка.
      // Контроллер окна здесь не зовётся: его публичный API идёт через баррель
      // среза, а баррель тянет UI и React Native, которого в node-тесте нет.
      const page = await client.listNoteOccurrences({ noteId, from, to });

      return applyOccurrenceUpsertsInTransaction(db.driver, {
        noteId,
        occurrences: page.items,
      });
    },
    close: async () => {
      scenario.session.dispose();
      checklistDoc.destroy();
      await db.close();
    },
  };

  return scenario;
}

/** Пустая страница pull: шаг прогона без изменений. */
export function emptyPage(cursor: string): FakeStep {
  return donePage({ cursor });
}

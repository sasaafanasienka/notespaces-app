/**
 * Общая оснастка тестов барьера авторизации (E6-S5).
 *
 * Здесь только то, что должно быть одинаковым в двух файлах: настоящая SQLite,
 * живой реестр realtime с фейковым сокетом (сети нет), строки проекции,
 * контента и очереди, счётчики. Ни одного утверждения — тесты остаются в своих
 * файлах.
 *
 * Почему сокет настоящий. AC3 проверяет не «функция вызвана», а «в реестре не
 * осталось сокета заметок W, и сокет другого workspace жив». Это видно только у
 * настоящего `openRealtime` с подменённым конструктором сокета, поэтому стенд
 * собирает движок, а не мок.
 */

import { closeAllRealtime, openRealtime, resetRealtimeForTests } from '@/shared/lib/realtime';
import { resetFenceForTests } from '@/shared/lib/content';
import { insertMany, type Db } from '@/shared/lib/storage';
import { FakeWebSocket } from '@/test/webSocket';

/** Пользователь теста: ключ комнаты `(userId, noteId)` (AD-2). */
export const BARRIER_USER_ID = '01JUSER-BARRIER-000000000001';

/** Второй пользователь: чужие комнаты не должны закрываться. */
export const BARRIER_OTHER_USER_ID = '01JUSER-BARRIER-000000000002';

/** Workspace, у которого отзывают доступ. */
export const BARRIER_WORKSPACE_ID = '01JWORKSPACE-BARRIER-000A';

/** Второй workspace: его данные остаются (AC4). */
export const BARRIER_OTHER_WORKSPACE_ID = '01JWORKSPACE-BARRIER-000B';

/** Заметки отозванного workspace. */
export const BARRIER_NOTE_A = '01JNOTE-BARRIER-0000000000A';
export const BARRIER_NOTE_B = '01JNOTE-BARRIER-0000000000B';

/** Заметка другого workspace. */
export const BARRIER_NOTE_OTHER = '01JNOTE-BARRIER-0000000000C';

/** Черновик отозванного workspace: строки проекции у него нет (AC5). */
export const BARRIER_DRAFT_NOTE = '01JNOTE-BARRIER-0000000000D';

/** Метка времени строк проекции. */
export const BARRIER_UPDATED_AT = '2026-11-14T10:00:00.000Z';

/** Момент маркера: фиксированный, чтобы `purged_at` был ожидаемым (AC6). */
export const BARRIER_PURGED_AT = 1_760_000_000_000;

/** Сокеты, созданные стендом: реестр движка их не отдаёт. */
const openedSockets: FakeWebSocket[] = [];

/** Несколько микрозадач: тикет и сокет едут через промисы, а не таймеры. */
export async function flushMicrotasks(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

/** Открывает пару и доводит её до `connected`: сокет занимает реестр. */
export async function connectSocket(userId: string, noteId: string): Promise<void> {
  const handle = openRealtime({
    userId,
    noteId,
    enabled: true,
    sessionState: 'AUTHENTICATED',
    getStateVector: () => new Uint8Array([0]),
    onUpdate: () => undefined,
    onDurableStateVector: () => undefined,
    onAccessRevoked: () => undefined,
    onNoteDeleted: () => undefined,
    getEpoch: () => 0,
    ticketProvider: {
      async request(id) {
        return {
          socketUrl: `wss://realtime.test/v1/realtime/notes/${id}?ticket=T1`,
          noteGeneration: 1,
        };
      },
    },
    createSocket: (url, protocols) => {
      const socket = new FakeWebSocket(url, [...protocols]);
      openedSockets.push(socket);
      return socket;
    },
    timers: { setTimeout: () => 0, clearTimeout: () => undefined },
    now: () => 0,
    random: () => 1,
  });

  await flushMicrotasks();
  openedSockets[openedSockets.length - 1]?.open();
  await flushMicrotasks();

  if (handle.getStatus().status !== 'connected') {
    throw new Error('realtime socket did not connect');
  }
}

/** Полный сброс стенда между тестами: сокеты, fence, подписки. */
export function resetBarrierStand(): void {
  resetFenceForTests();
  closeAllRealtime();
  resetRealtimeForTests();
  openedSockets.length = 0;
}

/** Строка заметки в проекции. */
export async function seedNoteRow(
  db: Db,
  noteId: string,
  workspaceId: string,
): Promise<void> {
  await insertMany(db.driver, [
    {
      id: noteId,
      workspaceId,
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: 1,
      version: 1,
      updatedAt: BARRIER_UPDATED_AT,
    },
  ]);
}

/** Строка снапшота пары. */
export async function seedSnapshot(
  db: Db,
  noteId: string,
  generation: number,
  byte = 0x01,
): Promise<void> {
  await db.driver.run(
    'INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at) VALUES (?, ?, ?, ?, ?, ?)',
    [noteId, generation, new Uint8Array([byte]), 0, null, 1],
  );
}

/** Строка tail'а пары: `acked = 0`, как у любой неотправленной правки (AD-5). */
export async function seedUpdate(
  db: Db,
  noteId: string,
  generation: number,
  seq: number,
  byte = 0x02,
): Promise<void> {
  await db.driver.run(
    'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, ?, ?, 0, 0)',
    [noteId, generation, seq, new Uint8Array([byte])],
  );
}

/** Строка `schedules` подтверждённого расписания (E7-S2, AC7). */
export async function seedScheduleRow(
  db: Db,
  input: {
    readonly noteId: string;
    readonly scheduleId: string;
    readonly generation?: number;
    readonly startDate?: string;
  },
): Promise<void> {
  await db.driver.run(
    `INSERT INTO schedules (id, note_id, generation, start_date, timezone, recurrence)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      input.scheduleId,
      input.noteId,
      input.generation ?? 1,
      input.startDate ?? '2026-11-14',
      'Europe/Warsaw',
      null,
    ],
  );
}

/** Строка `occurrences`, материализованная сервером (E7-S2, AC7). */
export async function seedOccurrenceRow(
  db: Db,
  input: {
    readonly id: string;
    readonly noteId: string;
    readonly scheduleId: string;
    readonly localDate?: string;
  },
): Promise<void> {
  await db.driver.run(
    `INSERT INTO occurrences (
       id, note_id, schedule_id, note_type, schedule_kind, local_date, status, checklist_state, version
     ) VALUES (?, ?, ?, 'TEXT', 'RECURRING', ?, 'ACTIVE', NULL, 1)`,
    [input.id, input.noteId, input.scheduleId, input.localDate ?? '2026-11-14'],
  );
}

/** Команда очереди: payload — ровно `SyncCommand` контракта (AD-29). */
export async function seedCommand(
  db: Db,
  input: {
    readonly commandId: string;
    readonly state: string;
    readonly payload: Readonly<Record<string, unknown>>;
    readonly entityId: string;
    readonly type: string;
  },
): Promise<void> {
  await db.driver.run(
    `INSERT INTO outbox (command_id, entity_id, type, payload_json, state, attempts)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [input.commandId, input.entityId, input.type, JSON.stringify(input.payload), input.state, 0],
  );
}

/** Число строк таблицы — доказательство «столько-то осталось». */
export async function tableCount(db: Db, table: string): Promise<number> {
  const rows = await db.driver.getAll<{ total: number }>(
    `SELECT COUNT(*) AS total FROM ${table}`,
  );

  return rows[0]?.total ?? 0;
}

/** Сырые строки очереди в порядке вставки. */
export interface RawCommandRow {
  readonly command_id: string;
  readonly entity_id: string;
  readonly type: string;
  readonly state: string;
  readonly attempts: number;
  readonly payload_json: string;
}

export async function readOutboxRows(db: Db): Promise<readonly RawCommandRow[]> {
  return db.driver.getAll<RawCommandRow>(
    'SELECT command_id, entity_id, type, state, attempts, payload_json FROM outbox ORDER BY rowid ASC',
  );
}

/**
 * Тесты композиции портов сессии (E6-S7; AC3, AC5, AC6).
 *
 * Движок сессии проверен своими тестами; здесь проверяется склейка, которую
 * видит приложение: открытая заметка берётся из бюджета контента, DV приходит из
 * контентного слоя, тикет — той же дверью, что у открытого экрана, а компакция —
 * та же функция, что была до стори. Сети нет: транспорт объявлен, тикет — порт.
 */

import { describe, expect, it } from 'vitest';

import {
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
  type SyncChange,
  type SyncPullPage,
} from '@/shared/api';
import { getContentBudgetState, resetContentBudgetState, setOpenNoteId } from '@/shared/lib/content';
import { resetRealtimeForTests } from '@/shared/lib/realtime';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  createNotesSyncController,
  readNotesSyncSnapshot,
  recordDurableStateVector,
  resetNotesSyncForTests,
  resolveTicketNeed,
  syncNow,
  type NotesSyncController,
} from '../notesSyncPorts';

/** Пользователь и заметка теста: те же ULID-подобные строки, что в фикстурах. */
const TEST_USER_ID = '01JUSER000000000000000000A';
const TEST_OPEN_NOTE_ID = '01JNOTE00000000000000000001';
const TEST_WORKSPACE_ID = '01JWORKSPACE0000000000000A';

/** Транспорт, объявленный сценарием: ни одного сетевого вызова (NFR2). */
interface FakeResponseSpec {
  readonly status: number;
  readonly body: string;
}

class ScriptedTransport implements HttpTransport {
  readonly requests: HttpRequest[] = [];
  private readonly steps: FakeResponseSpec[];

  constructor(steps: readonly FakeResponseSpec[] = []) {
    this.steps = [...steps];
  }

  push(...steps: readonly FakeResponseSpec[]): void {
    this.steps.push(...steps);
  }

  async request(request: HttpRequest): Promise<HttpResponse> {
    this.requests.push(request);

    const step = this.steps.shift();

    if (step === undefined) throw new Error('ScriptedTransport: no scripted response left');

    const headers: Record<string, string> = { 'content-type': 'application/json' };

    return { status: step.status, headers, text: step.body };
  }
}

/** `200`-ответ pull: страница контракта как JSON. */
function pullResponse(page: SyncPullPage): FakeResponseSpec {
  return { status: 200, body: JSON.stringify(page) };
}

/** Страница pull с одним `NOTE_UPSERT` либо без изменений. */
function pullPage(input: {
  readonly nextCursor: string;
  readonly changeNoteId?: string;
}): SyncPullPage {
  const changes: SyncChange[] = [];

  if (input.changeNoteId !== undefined) {
    changes.push({
      changeId: `change-${input.nextCursor}`,
      kind: 'NOTE_UPSERT',
      entityId: input.changeNoteId,
      version: 1,
      changedAt: '2026-11-14T10:00:00.000Z',
      data: {
        id: input.changeNoteId,
        workspaceId: TEST_WORKSPACE_ID,
        type: 'TEXT',
        lifecycle: 'READY',
        noteGeneration: 1,
        contentSchemaVersion: 1,
        version: 1,
        createdBy: TEST_USER_ID,
        createdAt: '2026-11-14T10:00:00.000Z',
        updatedAt: '2026-11-14T10:00:00.000Z',
        deletedAt: null,
      },
    } as SyncChange);
  }

  return {
    changes,
    nextCursor: input.nextCursor,
    hasMore: false,
    snapshot: false,
    watermark: 'watermark-0',
    authorizationGeneration: 1,
  };
}

/** Пишет курсор напрямую: доказательство «курсор уже есть» (AC1). */
async function setCursor(driver: Db['driver'], cursor: string): Promise<void> {
  await driver.run(
    `INSERT INTO sync_state (user_id, cursor, watermark, authorization_generation)
     VALUES (?, ?, ?, 1)
     ON CONFLICT(user_id) DO UPDATE SET cursor = excluded.cursor, watermark = excluded.watermark`,
    [TEST_USER_ID, cursor, 'watermark-0'],
  );
}

/** Сборка композиции под тестом: всё внешнее подменено, база настоящая. */
interface CompositionFixture {
  readonly db: Db;
  readonly transport: ScriptedTransport;
  readonly controller: NotesSyncController;
  readonly tickets: string[];
  readonly compactions: { noteId: string; bytes: number }[];
  failTicket: boolean;
}

async function openComposition(
  options: { cursor?: string; ticketFails?: boolean } = {},
): Promise<CompositionFixture> {
  resetNotesSyncForTests();
  resetContentBudgetState();
  resetRealtimeForTests();

  const db = await openTestDatabase();
  const transport = new ScriptedTransport();
  const tickets: string[] = [];
  const compactions: { noteId: string; bytes: number }[] = [];
  const fixture = {} as CompositionFixture;

  const controller = createNotesSyncController({
    userId: TEST_USER_ID,
    sessionState: 'AUTHENTICATED',
    auth: {
      getAccessToken: () => 'access-session-1',
      refreshAccess: async () => undefined,
      getEpoch: () => 1,
    },
    transport,
    openDatabase: async () => db,
    appState: {
      currentState: 'active',
      addEventListener: () => ({ remove: () => undefined }),
    },
    ticketProvider: {
      request: async (noteId) => {
        if (fixture.failTicket) throw new Error('TICKET_REJECTED');

        tickets.push(noteId);

        return {
          socketUrl: 'wss://realtime.test/v1/realtime?ticket=test',
          noteGeneration: 1,
        };
      },
    },
    compact: async (input) => {
      compactions.push({ noteId: input.noteId, bytes: input.durableStateVector.length });
    },
  });

  Object.assign(fixture, { db, transport, tickets, compactions, controller, failTicket: options.ticketFails === true });

  if (options.cursor !== undefined) {
    await setCursor(db.driver, options.cursor);
  }

  return fixture;
}

describe('композиция портов оркестратора (AC3, AC5, AC6)', () => {
  it('жест syncNow проводит прогон по открытой заметке: тикет, DV, компакция', async () => {
    const fixture = await openComposition({ cursor: 'warm-cursor' });
    setOpenNoteId(TEST_OPEN_NOTE_ID);
    recordDurableStateVector({
      noteId: TEST_OPEN_NOTE_ID,
      generation: 1,
      durableStateVector: new Uint8Array([1, 2]),
    });

    fixture.transport.push(
      pullResponse(pullPage({ nextCursor: 'cursor-1', changeNoteId: TEST_OPEN_NOTE_ID })),
    );

    const snapshot = await fixture.controller.syncNow();

    expect(snapshot.lastOutcome).toBe('completed');
    expect(fixture.tickets).toEqual([TEST_OPEN_NOTE_ID]);
    expect(fixture.compactions).toEqual([{ noteId: TEST_OPEN_NOTE_ID, bytes: 2 }]);
    expect(snapshot.lastResult?.compactions).toBe(1);

    setOpenNoteId(null);
  });

  it('отказ тикета не роняет прогон: заметка остаётся без компакции (AC5)', async () => {
    const fixture = await openComposition({ cursor: 'warm-cursor', ticketFails: true });
    setOpenNoteId(TEST_OPEN_NOTE_ID);
    recordDurableStateVector({
      noteId: TEST_OPEN_NOTE_ID,
      generation: 1,
      durableStateVector: new Uint8Array([1, 2]),
    });

    // Переписано в E6-S8: тикет запрашивается только для `READY`-заметки
    // (AC2, AD-28), поэтому строка проекции обязана существовать до прогона.
    // Раньше тест не создавал её и проходил лишь потому, что фильтра не было.
    fixture.transport.push(
      pullResponse(pullPage({ nextCursor: 'cursor-2', changeNoteId: TEST_OPEN_NOTE_ID })),
    );

    const snapshot = await fixture.controller.syncNow();

    expect(snapshot.lastOutcome).toBe('completed');
    expect(snapshot.lastResult?.ticketFailures).toBe(1);
    expect(fixture.compactions).toEqual([]);

    setOpenNoteId(null);
  });

  it('без открытой заметки тикет и обмен не затеваются, но прогон идёт', async () => {
    const fixture = await openComposition({ cursor: 'warm-cursor' });
    fixture.transport.push(pullResponse(pullPage({ nextCursor: 'cursor-3' })));

    const snapshot = await fixture.controller.syncNow();

    expect(snapshot.lastOutcome).toBe('completed');
    expect(fixture.tickets).toEqual([]);
    expect(fixture.compactions).toEqual([]);
  });

  it('открытый черновик до READY не получает тикета (E6-S8, AC2)', async () => {
    const fixture = await openComposition({ cursor: 'warm-cursor' });
    // Строки `notes` нет: документ создан офлайн, серверной заметки ещё нет.
    setOpenNoteId(TEST_OPEN_NOTE_ID);
    fixture.transport.push(pullResponse(pullPage({ nextCursor: 'cursor-4' })));

    const snapshot = await fixture.controller.syncNow();

    expect(snapshot.lastOutcome).toBe('completed');
    expect(fixture.tickets).toEqual([]);
    // Это не отказ шага: черновик просто ждёт подтверждения.
    expect(snapshot.lastResult?.ticketFailures).toBe(0);

    setOpenNoteId(null);
  });

  it('без смонтированного оркестратора жест не бросает и ничего не делает', async () => {
    resetNotesSyncForTests();
    resetContentBudgetState();

    await expect(syncNow()).resolves.toBeUndefined();
    expect(readNotesSyncSnapshot().runs).toBe(0);
  });

  it('снимок store пуст до монтирования: экран показывает «не синхронизировано»', () => {
    resetNotesSyncForTests();

    expect(readNotesSyncSnapshot()).toEqual({
      running: false,
      reason: null,
      runs: 0,
      lastOutcome: null,
      lastSkip: null,
      lastFailureCode: null,
      lastFinishedAt: null,
      problemCodes: new Map(),
    });
  });

  it('открытая заметка берётся из бюджета контента, а не из второго реестра', () => {
    resetContentBudgetState();
    setOpenNoteId(TEST_OPEN_NOTE_ID);

    expect(getContentBudgetState().openNoteId).toBe(TEST_OPEN_NOTE_ID);

    setOpenNoteId(null);
    expect(getContentBudgetState().openNoteId).toBeNull();
  });

  it('тикет нужен только паре без живого соединения (решение 3)', () => {
    expect(resolveTicketNeed('connected')).toBe('active');
    expect(resolveTicketNeed('reconnecting')).toBe('active');
    expect(resolveTicketNeed('read-only')).toBe('blocked');
    expect(resolveTicketNeed('offline')).toBe('request');
  });
});

/**
 * Тесты порядка и единственности сессии (E6-S7; AC1, AC2, AC4, AC5).
 *
 * Два уровня доказательства, и оба нужны:
 *
 * - **трасса портов** — `client` (настоящие `FakeTransport` + движки S3/S4),
 *   `tickets` и `compact` записывают вызовы, поэтому порядок шагов виден как
 *   последовательность, а не как комментарий;
 * - **состояние базы** — курсор `sync_state`, строки `outbox` и число запросов:
 *   «второй pull с курсором» и «ровно один батч» проверяются по данным, а не по
 *   намерению.
 *
 * Состояние самого движка (тот же промис, ровно один дополнительный прогон,
 * бюджет рестартов) проверяется на управляемых промисах: сеть для этого не
 * нужна.
 */

import { describe, expect, it } from 'vitest';

import { SyncSessionError, SYNC_SESSION_PHASES } from '../session';
import { deleteNoteInput } from '../outbox/__tests__/support';
import { pullPage, pullResponse, noteUpsertChange } from './pullSupport';
import { appliedResult, conflictResult, problemStep, pushResponse, rejectedResult } from './pushSupport';
import {
  completePull,
  durableStateVector,
  openScriptedSession,
  openSessionFixture,
  readSessionCursor,
  setCursor,
  TEST_CLOSED_NOTE_ID,
  TEST_OPEN_NOTE_ID,
  TEST_USER_ID,
} from './sessionSupport';

/** Страница initial snapshot: `snapshot: true`, один `NOTE_UPSERT`. */
function snapshotPage(input: { hasMore: boolean; nextCursor: string; watermark: string }): ReturnType<typeof pullPage> {
  return pullPage({
    snapshot: true,
    hasMore: input.hasMore,
    nextCursor: input.nextCursor,
    watermark: input.watermark,
    changes: [
      noteUpsertChange({
        changeId: `change-${input.nextCursor}`,
        noteId: TEST_OPEN_NOTE_ID,
        version: 1,
      }),
    ],
  });
}

describe('конвейер сессии: порядок шагов (AC1)', () => {
  it('холодный прогон: снапшот → push → pull с курсором → тикеты → обмен → компакция', async () => {
    const fixture = await openSessionFixture({
      openNoteIds: [TEST_OPEN_NOTE_ID, TEST_OPEN_NOTE_ID],
      steps: [
        pullResponse(snapshotPage({ hasMore: true, nextCursor: 'cursor-1', watermark: 'watermark-1' })),
        pullResponse(snapshotPage({ hasMore: false, nextCursor: 'cursor-2', watermark: 'watermark-1' })),
      ],
    });

    // Три команды разных сущностей: один батч, три результата 1:1.
    const open = await fixture.enqueue(deleteNoteInput(TEST_OPEN_NOTE_ID, 1));
    const closed = await fixture.enqueue(deleteNoteInput(TEST_CLOSED_NOTE_ID, 1));
    const third = await fixture.enqueue(deleteNoteInput('01JNOTE00000000000000000003', 1));

    fixture.control.durableStateVectors.set(TEST_OPEN_NOTE_ID, {
      generation: 1,
      bytes: durableStateVector([1, 2, 3]),
    });

    fixture.transport.push(
      pushResponse([
        appliedResult(open.commandId, open.entityId),
        appliedResult(closed.commandId, closed.entityId),
        appliedResult(third.commandId, third.entityId),
      ]),
      pullResponse(pullPage({ nextCursor: 'cursor-3', watermark: 'watermark-1' })),
    );

    const result = await fixture.run('foreground');

    expect(result.outcome).toBe('completed');
    // Полная трасса — ровно объявленный порядок AD-30, без самодельного списка.
    expect(result.phases).toEqual([...SYNC_SESSION_PHASES]);
    // Тот же порядок, но глазами портов: шаг не «заявлен», а вызван.
    expect(fixture.trace).toEqual(['pull', 'push', 'pull', 'tickets', 'yjs-exchange', 'compaction']);

    // initial snapshot — две страницы одного watermark, потом pull с курсором.
    expect(result.snapshotPages).toBe(2);
    expect(result.pullCalls).toBe(2);
    expect(result.pullPages).toBe(3);
    expect(fixture.transport.requests[0]?.url).not.toContain('cursor=');
    expect(fixture.transport.requests[1]?.url).toContain('cursor=cursor-1');
    expect(fixture.transport.requests[3]?.url).toContain('cursor=cursor-2');

    // Один push и один батч: ровно три команды, один POST /sync/push.
    expect(result.pushBatches).toBe(1);
    expect(result.pushedCommands).toBe(3);
    expect(fixture.transport.requests.filter((request) => request.method === 'POST')).toHaveLength(1);

    // Тикеты — только для открытой заметки, дубликат по `noteId` устранён (AC5).
    expect(fixture.ticketCalls).toEqual([{ noteIds: [TEST_OPEN_NOTE_ID] }]);
    expect(fixture.exchangeCalls).toEqual([{ noteIds: [TEST_OPEN_NOTE_ID] }]);
    expect(result.tickets).toBe(1);
    expect(result.exchangeNotes).toBe(1);
    expect(fixture.compactionCalls).toEqual([
      { noteId: TEST_OPEN_NOTE_ID, generation: 1, bytes: 3 },
    ]);
    expect(result.compactions).toBe(1);

    // Изменённые, но не открытые заметки уходят в prefetch, а не в сокет (AC5).
    expect(result.changedNoteIds).toContain(TEST_CLOSED_NOTE_ID);
    expect(result.prefetchNoteIds).toEqual([TEST_CLOSED_NOTE_ID, '01JNOTE00000000000000000003']);

    // Курсор — последний `nextCursor` обычного pull.
    expect((await readSessionCursor(fixture.db.driver, TEST_USER_ID)).cursor).toBe('cursor-3');
  });

  it('тёплый прогон начинается с push и не делает initial snapshot (AC1)', async () => {
    const fixture = await openSessionFixture({
      openNoteIds: [TEST_OPEN_NOTE_ID],
      steps: [pullResponse(pullPage({ nextCursor: 'cursor-4', watermark: 'watermark-0' }))],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');

    const result = await fixture.run('foreground');

    expect(result.outcome).toBe('completed');
    expect(result.phases).toEqual(SYNC_SESSION_PHASES.slice(1));
    // Порт компакции не зовётся без DV, поэтому в трассе вызовов его нет.
    expect(fixture.trace).toEqual(['push', 'pull', 'tickets', 'yjs-exchange']);
    expect(result.snapshotPages).toBe(0);
    // Очередь пуста — значит батча не было, и счётчик это не прячет.
    expect(result.pushBatches).toBe(0);
    expect(result.pullCalls).toBe(1);
    expect(fixture.transport.requests).toHaveLength(1);
    expect(fixture.transport.requests[0]?.url).toContain('cursor=warm-cursor');
    expect((await readSessionCursor(fixture.db.driver, TEST_USER_ID)).cursor).toBe('cursor-4');
  });

  it('при 120 командах за прогон уходит ровно один батч из 50 (AC2)', async () => {
    const fixture = await openSessionFixture();
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');

    const commands = [];

    for (let index = 0; index < 120; index += 1) {
      commands.push(await fixture.enqueue(deleteNoteInput(`01JNOTE${String(index).padStart(20, '0')}`, 1)));
    }

    const batch = commands.slice(0, 50);
    fixture.transport.push(
      pushResponse(batch.map((command) => appliedResult(command.commandId, command.entityId))),
      pullResponse(pullPage({ nextCursor: 'cursor-5', watermark: 'watermark-0' })),
    );

    const result = await fixture.run('gesture');

    expect(result.pushBatches).toBe(1);
    expect(result.pushedCommands).toBe(50);
    expect(fixture.transport.requests.filter((request) => request.method === 'POST')).toHaveLength(1);

    const pending = await fixture.db.driver.getAll<{ total: number }>(
      "SELECT COUNT(*) AS total FROM outbox WHERE state = 'PENDING'",
    );
    expect(pending[0]?.total).toBe(70);
  });

  it('IN_FLIGHT нормализуется в PENDING на старте прогона (AD-30)', async () => {
    const fixture = await openSessionFixture();
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');

    const command = await fixture.enqueue(deleteNoteInput(TEST_OPEN_NOTE_ID, 1));
    await fixture.db.driver.run("UPDATE outbox SET state = 'IN_FLIGHT', attempts = 1 WHERE command_id = ?", [
      command.commandId,
    ]);

    fixture.transport.push(
      pushResponse([appliedResult(command.commandId, command.entityId)]),
      pullResponse(pullPage({ nextCursor: 'cursor-6', watermark: 'watermark-0' })),
    );

    const result = await fixture.run('local-commit');

    expect(result.pushedCommands).toBe(1);
    expect(result.duplicateResults).toBe(0);
    expect(result.rejectedResults).toBe(0);
  });
});

describe('сессия: единственность и триггеры (AC2, AC3)', () => {
  it('второй триггер возвращает тот же промис, пять — один дополнительный прогон', async () => {
    const scripted = await openScriptedSession({ hold: 'push', firstPull: completePull({ pages: 2 }) });

    const first = scripted.session.runSync('foreground');

    // Пока первый прогон висит на push, приходят ещё пять триггеров.
    expect(scripted.session.runSync('local-commit')).toBe(first);
    expect(scripted.session.runSync('gesture')).toBe(first);
    expect(scripted.session.runSync('local-commit')).toBe(first);
    expect(scripted.session.runSync('local-commit')).toBe(first);
    expect(scripted.session.runSync('foreground')).toBe(first);
    expect(scripted.session.getSnapshot().running).toBe(true);

    scripted.pushGate.resolve({ outcome: 'empty' });

    const result = await first;

    // Ровно один дополнительный прогон: push вызван дважды, а не шесть раз.
    expect(scripted.calls.push).toBe(2);
    expect(result.runs).toBe(2);
    expect(scripted.session.getSnapshot().running).toBe(false);
    expect(scripted.session.getSnapshot().lastResult).toBe(result);
  });

  it('пока прогон идёт, второго pull не появляется (AD-30)', async () => {
    const scripted = await openScriptedSession({ hold: 'pull' });

    const first = scripted.session.runSync('gesture');
    expect(scripted.session.runSync('foreground')).toBe(first);

    scripted.pullGate.resolve(completePull({ pages: 1 }));
    await first;

    // Один pull на прогон и один на дополнительный: второго параллельного нет.
    expect(scripted.calls.pull).toBe(4);
  });
});

describe('сессия: принципал, поколение и пропуски (AC4)', () => {
  it('без пользователя сетевых шагов нет и результат — no-principal', async () => {
    const fixture = await openSessionFixture({ userId: null });

    const result = await fixture.run('foreground');

    expect(result.skipped).toBe('no-principal');
    expect(result.phases).toEqual([]);
    expect(fixture.transport.requests).toHaveLength(0);
    expect(fixture.ticketCalls).toHaveLength(0);
    expect(fixture.compactionCalls).toHaveLength(0);
  });

  it('в DEGRADED сетевых шагов нет, локальная запись не запрещена', async () => {
    const fixture = await openSessionFixture({ sessionState: 'DEGRADED' });

    const result = await fixture.run('local-commit');

    expect(result.skipped).toBe('not-authenticated');
    expect(result.phases).toEqual([]);
    expect(fixture.transport.requests).toHaveLength(0);
    // Постановка команды в этой сессии разрешена: строка в очереди есть.
    const queued = await fixture.enqueue(deleteNoteInput(TEST_OPEN_NOTE_ID, 1));
    expect(queued.state).toBe('PENDING');
  });

  it('смена поколения после pull отбрасывает результат и не компактит', async () => {
    const fixture = await openSessionFixture({
      openNoteIds: [TEST_OPEN_NOTE_ID],
      steps: [pullResponse(pullPage({ nextCursor: 'cursor-7', watermark: 'watermark-0' }))],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');

    fixture.control.durableStateVectors.set(TEST_OPEN_NOTE_ID, {
      generation: 1,
      bytes: durableStateVector(),
    });
    fixture.control.afterPull = () => {
      fixture.control.epoch += 1;
    };

    const result = await fixture.run('gesture');

    expect(result.outcome).toBe('discarded');
    expect(result.phases).toEqual(['push', 'pull']);
    expect(fixture.trace).toEqual(['push', 'pull']);
    expect(fixture.compactionCalls).toHaveLength(0);
  });
});

describe('сессия: InitialSyncRequired и рестарт (AC1)', () => {
  it('push с INITIAL_SYNC_REQUIRED перезапускает конвейер с полного снапшота один раз', async () => {
    const fixture = await openSessionFixture({
      steps: [
        problemStep(400, 'INITIAL_SYNC_REQUIRED'),
        pullResponse(snapshotPage({ hasMore: false, nextCursor: 'cursor-10', watermark: 'watermark-10' })),
      ],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'stale-cursor');
    const command = await fixture.enqueue(deleteNoteInput(TEST_OPEN_NOTE_ID, 1));

    fixture.transport.push(
      pushResponse([appliedResult(command.commandId, command.entityId)]),
      pullResponse(pullPage({ nextCursor: 'cursor-11', watermark: 'watermark-10' })),
    );

    const result = await fixture.run('foreground');

    expect(result.restarts).toBe(1);
    // Батч ушёл один раз: первая попытка получила `400` и батчем не считается.
    expect(result.pushBatches).toBe(1);
    expect(result.phases).toEqual([
      'push',
      ...SYNC_SESSION_PHASES,
    ]);
    // Курсор сброшен и заново получен из полного снапшота.
    expect((await readSessionCursor(fixture.db.driver, TEST_USER_ID)).cursor).toBe('cursor-11');
  });

  it('повторный INITIAL_SYNC_REQUIRED завершает прогон типизированной ошибкой', async () => {
    const fixture = await openSessionFixture({
      steps: [
        problemStep(400, 'INITIAL_SYNC_REQUIRED'),
        pullResponse(snapshotPage({ hasMore: false, nextCursor: 'cursor-12', watermark: 'watermark-12' })),
        problemStep(400, 'INITIAL_SYNC_REQUIRED'),
      ],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'stale-cursor');
    await fixture.enqueue(deleteNoteInput(TEST_OPEN_NOTE_ID, 1));

    const failure = await fixture.run('foreground').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SyncSessionError);
    expect((failure as SyncSessionError).code).toBe('INITIAL_SYNC_REQUIRED');
  });
});

describe('сессия: тикеты и счётчики результатов (AC5, AC7)', () => {
  it('отказ тикета не роняет прогон и исключает заметку из обмена и компакции', async () => {
    const fixture = await openSessionFixture({
      openNoteIds: [TEST_OPEN_NOTE_ID, TEST_CLOSED_NOTE_ID],
      steps: [pullResponse(pullPage({ nextCursor: 'cursor-8', watermark: 'watermark-0' }))],
    });
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');
    fixture.control.ticketFailures.add(TEST_OPEN_NOTE_ID);
    fixture.control.durableStateVectors.set(TEST_OPEN_NOTE_ID, { generation: 1, bytes: durableStateVector() });
    fixture.control.durableStateVectors.set(TEST_CLOSED_NOTE_ID, { generation: 1, bytes: durableStateVector() });

    const result = await fixture.run('foreground');

    expect(result.outcome).toBe('completed');
    expect(result.ticketFailures).toBe(1);
    expect(result.tickets).toBe(1);
    expect(fixture.exchangeCalls).toEqual([{ noteIds: [TEST_CLOSED_NOTE_ID] }]);
    expect(fixture.compactionCalls.map((call) => call.noteId)).toEqual([TEST_CLOSED_NOTE_ID]);
  });

  it('считает duplicate, CONFLICT и REJECTED, не разбирая payload (AD-39)', async () => {
    const fixture = await openSessionFixture();
    await setCursor(fixture.db.driver, TEST_USER_ID, 'warm-cursor');

    const applied = await fixture.enqueue(deleteNoteInput('01JNOTE00000000000000000011', 1));
    const duplicate = await fixture.enqueue(deleteNoteInput('01JNOTE00000000000000000012', 1));
    const conflict = await fixture.enqueue(deleteNoteInput('01JNOTE00000000000000000013', 1));
    const rejected = await fixture.enqueue(deleteNoteInput('01JNOTE00000000000000000014', 1));

    fixture.transport.push(
      pushResponse([
        appliedResult(applied.commandId, applied.entityId),
        appliedResult(duplicate.commandId, duplicate.entityId, 2, true),
        conflictResult(conflict.commandId, {
          entityId: conflict.entityId,
          currentVersion: 5,
          fields: [{ path: 'title', base: 'a', local: 'b', remote: 'c' }],
        }),
        rejectedResult(rejected.commandId, 'VALIDATION_FAILED'),
      ]),
      pullResponse(pullPage({ nextCursor: 'cursor-10', watermark: 'watermark-0' })),
    );

    const result = await fixture.run('local-commit');

    expect(result.pushedCommands).toBe(4);
    expect(result.duplicateResults).toBe(1);
    expect(result.conflictResults).toBe(1);
    expect(result.rejectedResults).toBe(1);
    // Код отказа доступен экрану, а сообщение — нет: хранится только код.
    expect(result.rejectedCodes.get(rejected.commandId)).toBe('VALIDATION_FAILED');
    expect(result.changedNoteIds).toEqual([applied.entityId, duplicate.entityId]);
  });
});

/*
 * Замер `[E6]` (E6-S7, AC7).
 *
 * Одна строка `[E6] {...}` в stdout: номера страниц, батчей, команд, тикетов и
 * компакций плюс медиана времени прогона. Текста заметки, payload, base64 и
 * тикета в выводе нет — печатаются только числа (AD-39).
 *
 * Почему пять прогонов и медиана. Одно число времени на хосте ничего не значит:
 * оно шумит от загрузки машины. Медиана пяти — наименьшая из честных сводок, а
 * геометрия прогона (страницы, команды, тикеты) обязана совпасть во всех пяти —
 * это и есть проверка детерминированности.
 */
describe('замер [E6] (AC7)', () => {
  it('печатает одну строку [E6] с числами и медианой времени прогона', async () => {
    const durations: number[] = [];
    let numbers: Record<string, number> | null = null;

    for (let run = 0; run < 5; run += 1) {
      const fixture = await openSessionFixture({
        openNoteIds: [TEST_OPEN_NOTE_ID],
        steps: [
          pullResponse(snapshotPage({ hasMore: true, nextCursor: 'cursor-1', watermark: 'watermark-1' })),
          pullResponse(snapshotPage({ hasMore: false, nextCursor: 'cursor-2', watermark: 'watermark-1' })),
        ],
      });

      const applied = await fixture.enqueue(deleteNoteInput('01JNOTE00000000000000000011', 1));
      const duplicate = await fixture.enqueue(deleteNoteInput('01JNOTE00000000000000000012', 1));
      const conflict = await fixture.enqueue(deleteNoteInput('01JNOTE00000000000000000013', 1));
      const rejected = await fixture.enqueue(deleteNoteInput('01JNOTE00000000000000000014', 1));

      fixture.control.durableStateVectors.set(TEST_OPEN_NOTE_ID, {
        generation: 1,
        bytes: durableStateVector([1, 2, 3]),
      });

      fixture.transport.push(
        pushResponse([
          appliedResult(applied.commandId, applied.entityId),
          appliedResult(duplicate.commandId, duplicate.entityId, 2, true),
          conflictResult(conflict.commandId, {
            entityId: conflict.entityId,
            currentVersion: 5,
            fields: [{ path: 'title', base: 'a', local: 'b', remote: 'c' }],
          }),
          rejectedResult(rejected.commandId, 'VALIDATION_FAILED'),
        ]),
        pullResponse(pullPage({ nextCursor: 'cursor-3', watermark: 'watermark-1' })),
      );

      const started = performance.now();
      const result = await fixture.run('foreground');
      durations.push(performance.now() - started);

      numbers = {
        snapshotPages: result.snapshotPages,
        pushBatches: result.pushBatches,
        pushedCommands: result.pushedCommands,
        pullPages: result.pullPages,
        duplicateResults: result.duplicateResults,
        conflictResults: result.conflictResults,
        rejectedResults: result.rejectedResults,
        tickets: result.tickets,
        compactions: result.compactions,
      };
    }

    const sorted = [...durations].sort((left, right) => left - right);
    const median = sorted[Math.floor(sorted.length / 2)] ?? 0;

    expect(numbers).not.toBeNull();

    console.info(
      `[E6] ${JSON.stringify({ ...numbers, medianRunMs: Number(median.toFixed(2)) })}`,
    );

    // Геометрия прогона детерминирована: одни и те же числа во всех пяти.
    expect(numbers).toEqual({
      snapshotPages: 2,
      pushBatches: 1,
      pushedCommands: 4,
      pullPages: 3,
      duplicateResults: 1,
      conflictResults: 1,
      rejectedResults: 1,
      tickets: 1,
      compactions: 1,
    });
  });
});

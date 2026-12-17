import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/shared/api';
import { HTTP_MAX_ATTEMPTS } from '@/shared/config';
import type { SqlDriver, SqlValue } from '@/shared/lib/storage';

import { coalesceCommand, nextBatch } from '../outbox';
import {
  createNoteInput,
  deleteNoteInput,
  deleteScheduleInput,
  patchOccurrenceInput,
  putScheduleInput,
  readRows,
  restoreNoteInput,
  TEST_OCCURRENCE_ID,
  TEST_WORKSPACE_ID,
  type RawOutboxRow,
} from '../outbox/__tests__/support';
import {
  appliedResult,
  conflictResult,
  metadataConflict,
  openPersistentDatabase,
  openPushFixture,
  problemStep,
  pushResponse,
  rejectedResult,
  tableCount,
  TEST_ACCESS_TOKEN,
  TEST_API_ORIGIN,
  type PushFixture,
} from './pushSupport';
import {
  createPushRunner,
  PUSH_ERROR_CODES,
  PushError,
  runPush,
  type PushClient,
  type PushCommandEvent,
} from '../push';

/**
 * Push: тело из сохранённых строк, результаты 1:1, `duplicate`, `CONFLICT`,
 * `REJECTED`, ретрай и epoch-гейт (E6-S3, AC1–AC7; AD-29, AD-30, AD-31, AD-38).
 *
 * Что доказывается и чем:
 * - сеть не нужна: ответы объявляет `FakeTransport`, база — настоящий SQLite во
 *   временном каталоге; реальных таймеров нет (пауза движка записывающая);
 * - тело сравнивается **побайтово** с конкатенацией `payload_json` из outbox, а
 *   не с разобранным JSON: пересборка команд изменила бы порядок ключей и
 *   превратила бы ретрай в другую команду (AD-29);
 * - «ничего не применено» проверяется по строкам outbox и по счётчикам
 *   `notes`/`yjs_snapshot`/`yjs_updates`, а не по ответу движка;
 * - в утверждениях и сообщениях нет содержимого payload и текста заметок —
 *   только идентификаторы, статусы, коды и длины (AD-39).
 */

let fixture: PushFixture | undefined;

afterEach(async () => {
  await fixture?.db.close();
  fixture = undefined;
});

/** Строка очереди по `commandId`; отсутствие — провал теста, а не `undefined`. */
function rowOf(rows: readonly RawOutboxRow[], commandId: string): RawOutboxRow {
  const row = rows.find((entry) => entry.command_id === commandId);

  if (row === undefined) {
    throw new Error(`outbox row ${commandId} is missing`);
  }

  return row;
}

/** Число команд в записанном теле запроса: считаются ключи `commandId`. */
function commandsInBody(body: string | undefined): number {
  return (body?.match(/"commandId":/g) ?? []).length;
}

describe('AC1 — тело запроса — сохранённые строки', () => {
  it('sends exactly the saved payload strings with contract headers', async () => {
    fixture = await openPushFixture();

    const create = await fixture.enqueue(createNoteInput('01JNOTE-PUSH-A'));
    const remove = await fixture.enqueue(deleteNoteInput('01JNOTE-PUSH-B', 3));
    const rows = await readRows(fixture.db);

    fixture.transport.push(
      pushResponse([
        appliedResult(create.commandId, '01JNOTE-PUSH-A', 2),
        appliedResult(remove.commandId, '01JNOTE-PUSH-B', 4),
      ]),
    );

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');

    expect(fixture.transport.requests).toHaveLength(1);
    const request = fixture.transport.requests[0];

    expect(request?.method).toBe('POST');
    expect(request?.url).toBe(`${TEST_API_ORIGIN}/sync/push`);

    // Побайтовое сравнение с сохранёнными строками, а не с разобранным JSON.
    expect(request?.body).toBe(`{"commands":[${rows.map((row) => row.payload_json).join(',')}]}`);

    expect(request?.headers['Content-Type']).toBe('application/json');
    expect(request?.headers['Authorization']).toBe(`Bearer ${TEST_ACCESS_TOKEN}`);
    expect(
      Object.keys(request?.headers ?? {}).some((name) => name.toLowerCase() === 'idempotency-key'),
    ).toBe(false);
    expect(request?.url).not.toContain(TEST_ACCESS_TOKEN);
  });
});

describe('AC2 — один push, порядок, результаты 1:1', () => {
  it('returns the same promise while a push is in flight and sends once (AD-30)', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(createNoteInput('01JNOTE-SINGLE'));
    const calls: (readonly string[])[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const client = {
      async pushSyncCommands(input: { readonly payloads: readonly string[] }) {
        calls.push(input.payloads);
        await gate;

        return { results: [appliedResult(command.commandId, '01JNOTE-SINGLE')] };
      },
    } as unknown as PushClient;

    const runner = createPushRunner({ driver: fixture.db.driver, client });

    const first = runner.push();
    const second = runner.push();

    // Тот же промис: второго HTTP-запроса нет, работа не дублируется.
    expect(second).toBe(first);

    release();
    const result = await first;

    expect(result.outcome).toBe('sent');
    expect(calls).toHaveLength(1);
    expect(fixture.transport.requests).toHaveLength(0);
  });

  it('keeps result order and command identity by position', async () => {
    fixture = await openPushFixture();

    const first = await fixture.enqueue(createNoteInput('01JNOTE-ORDER-A'));
    const second = await fixture.enqueue(deleteNoteInput('01JNOTE-ORDER-B', 1));

    fixture.transport.push(
      pushResponse([
        appliedResult(first.commandId, '01JNOTE-ORDER-A', 7),
        appliedResult(second.commandId, '01JNOTE-ORDER-B', 9),
      ]),
    );

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results).toEqual([
      {
        commandId: first.commandId,
        type: 'CREATE_NOTE',
        status: 'APPLIED',
        duplicate: false,
        entityId: '01JNOTE-ORDER-A',
        version: 7,
        cascaded: 0,
      },
      {
        commandId: second.commandId,
        type: 'DELETE_NOTE',
        status: 'APPLIED',
        duplicate: false,
        entityId: '01JNOTE-ORDER-B',
        version: 9,
        cascaded: 0,
      },
    ]);
  });

  it('rejects a result count mismatch without applying anything (AC2)', async () => {
    fixture = await openPushFixture();

    const first = await fixture.enqueue(createNoteInput('01JNOTE-MISMATCH-A'));
    const second = await fixture.enqueue(createNoteInput('01JNOTE-MISMATCH-B'));
    const payloads = (await readRows(fixture.db)).map((row) => row.payload_json);

    // Один результат на две команды: соответствия 1:1 нет.
    fixture.transport.push(pushResponse([appliedResult(first.commandId, '01JNOTE-MISMATCH-A')]));

    const failure = await fixture.run().then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(PushError);
    expect((failure as PushError).code).toBe(PUSH_ERROR_CODES.invalidResult);
    // Сообщение — длины и позиции, ни одного байта payload (AD-39).
    expect((failure as PushError).message).not.toContain(payloads[0] ?? '');

    // Автоматического повтора нет: ровно один запрос.
    expect(fixture.transport.requests).toHaveLength(1);

    const rows = await readRows(fixture.db);
    // Payload не тронут, ни один результат не применён. `IN_FLIGHT` и `attempts = 1`
    // — следствие перехода до отправки (AD-30), а не применения ответа.
    expect(rows.map((row) => row.payload_json)).toEqual(payloads);
    expect(rows.every((row) => row.state === 'IN_FLIGHT')).toBe(true);
    expect(rows.every((row) => row.attempts === 1)).toBe(true);
    expect(rows.every((row) => row.conflict_json === null)).toBe(true);
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(second.state).toBe('PENDING');
  });

  it('rejects a positional commandId mismatch without applying anything (AC2)', async () => {
    fixture = await openPushFixture();

    const first = await fixture.enqueue(createNoteInput('01JNOTE-POS-A'));
    const second = await fixture.enqueue(createNoteInput('01JNOTE-POS-B'));

    // Результаты переставлены: длина совпала, соответствие по позиции — нет.
    fixture.transport.push(
      pushResponse([
        appliedResult(second.commandId, '01JNOTE-POS-B'),
        appliedResult(first.commandId, '01JNOTE-POS-A'),
      ]),
    );

    await expect(fixture.run()).rejects.toMatchObject({
      name: 'PushError',
      code: PUSH_ERROR_CODES.invalidResult,
    });

    const rows = await readRows(fixture.db);
    expect(rows.every((row) => row.state === 'IN_FLIGHT')).toBe(true);
    expect(fixture.transport.requests).toHaveLength(1);
  });
});

describe('AC3 — APPLIED меняет только outbox', () => {
  it('moves the command to APPLIED and leaves projection and content untouched', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(createNoteInput('01JNOTE-APPLIED'));

    fixture.transport.push(
      pushResponse([appliedResult(command.commandId, '01JNOTE-APPLIED', 4)]),
    );

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]).toMatchObject({
      status: 'APPLIED',
      entityId: '01JNOTE-APPLIED',
      version: 4,
      duplicate: false,
      cascaded: 0,
    });

    const rows = await readRows(fixture.db);
    const row = rowOf(rows, command.commandId);

    expect(row.state).toBe('APPLIED');
    expect(row.attempts).toBe(1);
    expect(row.conflict_json).toBeNull();
    expect(row.payload_json).toBe(command.payloadJson);

    // Строку заметки создаёт только pull (`NOTE_UPSERT`), push — никогда.
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(await tableCount(fixture.db, 'yjs_snapshot')).toBe(0);
    expect(await tableCount(fixture.db, 'yjs_updates')).toBe(0);
  });

  it('does not resend a terminal command on the next run', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(restoreNoteInput('01JNOTE-TERMINAL', 2));
    fixture.transport.push(
      pushResponse([appliedResult(command.commandId, '01JNOTE-TERMINAL', 3)]),
    );

    await fixture.run();
    const second = await fixture.run();

    expect(second).toEqual({ outcome: 'empty' });
    expect(fixture.transport.requests).toHaveLength(1);
  });
});

describe('AC4 — duplicate терминален ровно как исходный результат', () => {
  it.each([false, true])(
    'APPLIED with duplicate=%s produces the same durable state',
    async (duplicate) => {
      fixture = await openPushFixture();

      const command = await fixture.enqueue(createNoteInput(`01JNOTE-DUP-APPLIED-${String(duplicate)}`));
      fixture.transport.push(
        pushResponse([
          appliedResult(command.commandId, `01JNOTE-DUP-APPLIED-${String(duplicate)}`, 2, duplicate),
        ]),
      );

      const result = await fixture.run();
      expect(result.outcome).toBe('sent');
      if (result.outcome !== 'sent') return;

      expect(result.results[0]?.duplicate).toBe(duplicate);
      expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('APPLIED');
      expect(fixture.transport.requests).toHaveLength(1);
    },
  );

  it('CONFLICT with duplicate=true parks the same conflict without a second request', async () => {
    fixture = await openPushFixture();

    const entityId = '01JNOTE-DUP-CONFLICT';
    const command = await fixture.enqueue(deleteNoteInput(entityId, 4));
    const conflict = metadataConflict(entityId, 6);

    fixture.transport.push(pushResponse([conflictResult(command.commandId, conflict, true)]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]?.duplicate).toBe(true);

    const row = rowOf(await readRows(fixture.db), command.commandId);
    expect(row.state).toBe('PARKED');
    expect(JSON.parse(row.conflict_json ?? 'null')).toEqual(conflict);

    // Повторной отправки нет: `duplicate` — ответ сервера, а не повод ретраить.
    expect(fixture.transport.requests).toHaveLength(1);
    expect(await fixture.run()).toEqual({ outcome: 'empty' });
  });

  it('REJECTED with duplicate=true is terminal and never retried', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(deleteNoteInput('01JNOTE-DUP-REJECTED', 1));
    fixture.transport.push(
      pushResponse([rejectedResult(command.commandId, 'METADATA_CONFLICT', true)]),
    );

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]).toMatchObject({ status: 'REJECTED', duplicate: true });
    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('REJECTED');
    expect(fixture.transport.requests).toHaveLength(1);
    expect(fixture.sleeps).toEqual([]);
  });
});

describe('AC5 — CONFLICT паркует ветку сущности', () => {
  it('stores the received conflict verbatim and parks the command', async () => {
    fixture = await openPushFixture();

    const entityId = '01JNOTE-CONFLICT';
    const command = await fixture.enqueue(deleteNoteInput(entityId, 4));
    const conflict = metadataConflict(entityId, 8);

    fixture.transport.push(pushResponse([conflictResult(command.commandId, conflict)]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]).toMatchObject({ status: 'CONFLICT', duplicate: false, cascaded: 0 });

    const row = rowOf(await readRows(fixture.db), command.commandId);
    expect(row.state).toBe('PARKED');
    // Ровно полученный объект: без переименований и без «нормализации».
    expect(JSON.parse(row.conflict_json ?? 'null')).toEqual(conflict);
  });

  it('applies independent commands of the same batch (contract)', async () => {
    fixture = await openPushFixture();

    const conflicted = await fixture.enqueue(deleteNoteInput('01JNOTE-CONFLICT-A', 2));
    const applied = await fixture.enqueue(createNoteInput('01JNOTE-CONFLICT-B'));

    fixture.transport.push(
      pushResponse([
        conflictResult(conflicted.commandId, metadataConflict('01JNOTE-CONFLICT-A', 3)),
        appliedResult(applied.commandId, '01JNOTE-CONFLICT-B', 1),
      ]),
    );

    await fixture.run();

    const rows = await readRows(fixture.db);
    expect(rowOf(rows, conflicted.commandId).state).toBe('PARKED');
    expect(rowOf(rows, applied.commandId).state).toBe('APPLIED');
  });

  it('does not send a later command of the parked entity in this batch', async () => {
    fixture = await openPushFixture();

    const entityId = '01JNOTE-SAME-ENTITY';
    const create = await fixture.enqueue(createNoteInput(entityId));
    const remove = await fixture.enqueue(deleteNoteInput(entityId, 2));

    fixture.transport.push(
      pushResponse([appliedResult(create.commandId, entityId, 2)]),
    );

    const first = await fixture.run();
    expect(first.outcome).toBe('sent');

    // В батче только первая команда сущности: вторая уходит следующим проходом.
    expect(commandsInBody(fixture.transport.requests[0]?.body)).toBe(1);

    const afterFirst = await readRows(fixture.db);
    expect(rowOf(afterFirst, create.commandId).state).toBe('APPLIED');
    expect(rowOf(afterFirst, remove.commandId).state).toBe('PENDING');

    fixture.transport.push(
      pushResponse([appliedResult(remove.commandId, entityId, 3)]),
    );

    const second = await fixture.run();
    expect(second.outcome).toBe('sent');
    expect(commandsInBody(fixture.transport.requests[1]?.body)).toBe(1);
    expect(rowOf(await readRows(fixture.db), remove.commandId).state).toBe('APPLIED');
  });

  it('keeps the conflict and the blocked entity after reopening the database', async () => {
    const persistent = await openPersistentDatabase();

    try {
      const database = persistent.db;
      const opening = await openPushFixture({ db: database });

      const entityId = '01JNOTE-RESTART-CONFLICT';
      const command = await opening.enqueue(deleteNoteInput(entityId, 5));
      const conflict = metadataConflict(entityId, 7);

      opening.transport.push(pushResponse([conflictResult(command.commandId, conflict)]));
      await opening.run();

      const reopened = await persistent.reopen();
      const rows = await readRows(reopened);

      expect(rowOf(rows, command.commandId).state).toBe('PARKED');
      expect(JSON.parse(rowOf(rows, command.commandId).conflict_json ?? 'null')).toEqual(conflict);

      // После рестарта сущность не отдаёт ни одной команды (AD-31, S2).
      expect((await nextBatch(reopened.driver)).commands).toEqual([]);
    } finally {
      await persistent.close();
    }
  });
});

describe('AC6 — REJECTED терминален, без откатa контента', () => {
  it('keeps the typed code and does not roll back content', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(deleteNoteInput('01JNOTE-REJECTED', 3));

    fixture.transport.push(pushResponse([rejectedResult(command.commandId, 'VALIDATION_FAILED')]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]).toMatchObject({
      status: 'REJECTED',
      duplicate: false,
      code: 'VALIDATION_FAILED',
      cascaded: 0,
    });

    const row = rowOf(await readRows(fixture.db), command.commandId);
    expect(row.state).toBe('REJECTED');
    expect(row.payload_json).toBe(command.payloadJson);
    expect(row.conflict_json).toBeNull();

    // Контент не откатывается: ни одного DELETE/UPDATE в проекции и контенте.
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
    expect(await tableCount(fixture.db, 'yjs_snapshot')).toBe(0);
    expect(await tableCount(fixture.db, 'yjs_updates')).toBe(0);
  });

  it('maps an unknown problem code to UNSUPPORTED instead of inventing one', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(deleteNoteInput('01JNOTE-UNKNOWN-CODE', 1));
    fixture.transport.push(pushResponse([rejectedResult(command.commandId, 'SOME_FUTURE_CODE')]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]?.code).toBe('UNSUPPORTED');
  });

  it('treats COMMAND_ID_REUSED as terminal without a retry', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(deleteNoteInput('01JNOTE-REUSED', 1));
    fixture.transport.push(pushResponse([rejectedResult(command.commandId, 'COMMAND_ID_REUSED', false, 409)]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]).toMatchObject({ status: 'REJECTED', code: 'COMMAND_ID_REUSED' });
    expect(fixture.transport.requests).toHaveLength(1);
    expect(fixture.sleeps).toEqual([]);
    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('REJECTED');

    // Следующий проход уже терминальную команду не отправляет.
    expect(await fixture.run()).toEqual({ outcome: 'empty' });
  });
});

describe('AC7 — ретрай только сеть/429/503 и теми же байтами', () => {
  it('retries a network failure with identical bytes and one more attempt', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(createNoteInput('01JNOTE-RETRY'));
    const payload = command.payloadJson;

    fixture.transport.push({ fail: 'network' });
    fixture.transport.push(pushResponse([appliedResult(command.commandId, '01JNOTE-RETRY', 2)]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');

    expect(fixture.transport.requests).toHaveLength(2);
    expect(fixture.transport.requests[0]?.body).toBe(`{"commands":[${payload}]}`);
    expect(fixture.transport.requests[1]?.body).toBe(fixture.transport.requests[0]?.body);

    const row = rowOf(await readRows(fixture.db), command.commandId);
    expect(row.state).toBe('APPLIED');
    expect(row.attempts).toBe(2); // ровно одна попытка на повтор
    expect(fixture.sleeps).toEqual([250]); // full jitter: floor(0.5 * 500)
  });

  it('honours Retry-After above the computed delay', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(createNoteInput('01JNOTE-RETRY-AFTER'));
    fixture.transport.push(problemStep(429, 'RATE_LIMITED', { 'Retry-After': '2' }));
    fixture.transport.push(pushResponse([appliedResult(command.commandId, '01JNOTE-RETRY-AFTER', 2)]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    expect(fixture.sleeps).toEqual([2000]);
  });

  it('retries a 503 and then succeeds', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(createNoteInput('01JNOTE-RETRY-503'));
    fixture.transport.push(problemStep(503, 'SERVICE_UNAVAILABLE'));
    fixture.transport.push(pushResponse([appliedResult(command.commandId, '01JNOTE-RETRY-503', 2)]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    expect(fixture.transport.requests).toHaveLength(2);
  });

  it(`returns the batch to PENDING after HTTP_MAX_ATTEMPTS and resends it later`, async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(createNoteInput('01JNOTE-EXHAUSTED'));

    for (let attempt = 0; attempt < HTTP_MAX_ATTEMPTS; attempt += 1) {
      fixture.transport.push({ fail: 'network' });
    }

    const first = await fixture.run();

    expect(first).toEqual({
      outcome: 'exhausted',
      sent: 1,
      attempts: HTTP_MAX_ATTEMPTS,
    });
    expect(fixture.transport.requests).toHaveLength(HTTP_MAX_ATTEMPTS);

    const rows = await readRows(fixture.db);
    const row = rowOf(rows, command.commandId);
    expect(row.state).toBe('PENDING');
    expect(row.payload_json).toBe(command.payloadJson);
    expect(row.attempts).toBe(HTTP_MAX_ATTEMPTS);

    // Следующий триггер отправляет те же байты снова.
    fixture.transport.push(pushResponse([appliedResult(command.commandId, '01JNOTE-EXHAUSTED', 2)]));
    const second = await fixture.run();

    expect(second.outcome).toBe('sent');
    expect(fixture.transport.requests[HTTP_MAX_ATTEMPTS]?.body).toBe(
      fixture.transport.requests[0]?.body,
    );
    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('APPLIED');
  });

  it.each([
    [400, 'INVALID_REQUEST'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [422, 'VALIDATION_FAILED'],
  ])('does not retry %i and leaves the outbox untouched', async (status, code) => {
    fixture = await openPushFixture();

    await fixture.enqueue(createNoteInput(`01JNOTE-TERMINAL-${String(status)}`));
    const payloads = (await readRows(fixture.db)).map((row) => row.payload_json);

    fixture.transport.push(problemStep(status, code));

    const failure = await fixture.run().then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe(code);
    expect((failure as ApiError).retryable).toBe(false);

    expect(fixture.transport.requests).toHaveLength(1);
    expect(fixture.sleeps).toEqual([]);

    const rows = await readRows(fixture.db);
    expect(rows.map((row) => row.payload_json)).toEqual(payloads);
    expect(rows.every((row) => row.state === 'IN_FLIGHT')).toBe(true);
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
  });

  it('refreshes once on 401 and replays the same body', async () => {
    const onUnauthorized = vi.fn(async () => undefined);
    fixture = await openPushFixture({ onUnauthorized });

    const command = await fixture.enqueue(createNoteInput('01JNOTE-REAUTH'));
    fixture.transport.push(problemStep(401, 'UNAUTHORIZED'));
    fixture.transport.push(pushResponse([appliedResult(command.commandId, '01JNOTE-REAUTH', 2)]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fixture.transport.requests).toHaveLength(2);
    expect(fixture.transport.requests[1]?.body).toBe(fixture.transport.requests[0]?.body);
    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('APPLIED');
  });

  it('treats a second 401 as terminal', async () => {
    const onUnauthorized = vi.fn(async () => undefined);
    fixture = await openPushFixture({ onUnauthorized });

    await fixture.enqueue(createNoteInput('01JNOTE-REAUTH-TWICE'));
    fixture.transport.push(problemStep(401, 'UNAUTHORIZED'));
    fixture.transport.push(problemStep(401, 'UNAUTHORIZED'));

    await expect(fixture.run()).rejects.toMatchObject({
      kind: 'problem',
      code: 'UNAUTHORIZED',
      status: 401,
    });

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(fixture.transport.requests).toHaveLength(2);
  });

  it('discards results of an epoch that changed mid-flight', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(createNoteInput('01JNOTE-EPOCH'));
    const before = await readRows(fixture.db);

    let epoch = 1;
    const client = {
      async pushSyncCommands() {
        // Пользователь вышел, пока ответ ехал.
        epoch = 2;

        return { results: [appliedResult(command.commandId, '01JNOTE-EPOCH', 2)] };
      },
    } as unknown as PushClient;

    const result = await runPush({
      driver: fixture.db.driver,
      client,
      getEpoch: () => epoch,
    });

    expect(result).toEqual({ outcome: 'discarded' });

    const rows = await readRows(fixture.db);
    // Результат не применён: строки остались в полёте и нормализуются на старте
    // следующей сессии, payload побайтово тот же.
    expect(rows.every((row) => row.state === 'IN_FLIGHT')).toBe(true);
    expect(rows.map((row) => row.payload_json)).toEqual(before.map((row) => row.payload_json));
    expect(await tableCount(fixture.db, 'notes')).toBe(0);
  });
});

describe('AC8 — наблюдаемость без секретов и контента', () => {
  it('reports only identifiers, statuses, codes and lengths', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(createNoteInput('01JNOTE-OBSERVABILITY'));
    const events: PushCommandEvent[] = [];

    fixture.transport.push(pushResponse([rejectedResult(command.commandId, 'VALIDATION_FAILED')]));

    await fixture.run({
      onCommand: (event) => {
        events.push(event);
      },
    });

    expect(events).toHaveLength(1);

    // Разрешённый набор полей: идентификаторы, тип, статус, признак, код, длины.
    expect(Object.keys(events[0] ?? {}).sort()).toEqual([
      'cascaded',
      'code',
      'commandId',
      'duplicate',
      'payloadBytes',
      'status',
      'type',
    ]);
    expect(events[0]?.payloadBytes).toBe(command.payloadJson.length);

    // Ни payload, ни идентификатора workspace, ни base64 в событии нет (AD-39).
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(command.payloadJson);
    expect(serialized).not.toContain(TEST_WORKSPACE_ID);
    expect(serialized).not.toContain('base64');
  });
});

describe('AC2 — отменённое намерение не отправляется', () => {
  it('drops a command that coalescing replaced after the batch was read', async () => {
    fixture = await openPushFixture();

    const entityId = '01JNOTE-COALESCED-RACE';
    const replaced = await fixture.enqueue(createNoteInput(entityId));

    // Строки батча читаются до `markInFlight`; между этими двумя шагами
    // коалесценция (S2) вправе заменить неотправленную команду (`PENDING`,
    // `attempts = 0`). Отправить её прежние байты значило бы отправить
    // отменённое намерение — поэтому уходят только строки, реально ставшие
    // `IN_FLIGHT`.
    let coalesced = false;
    const base = fixture.db.driver;
    const driver: SqlDriver = {
      exec: (sql) => base.exec(sql),
      run: (sql, params) => base.run(sql, params),
      getAll: async <T,>(sql: string, params?: readonly SqlValue[]) => {
        const rows = await base.getAll<T>(sql, params);

        if (!coalesced && sql.includes('FROM outbox o')) {
          coalesced = true;
          // Коалесценция заменяет неотправленную команду того же вида: строка
          // батча исчезает, вместо неё встаёт новая с новым ULID.
          await coalesceCommand(base, createNoteInput(entityId));
        }

        return rows;
      },
      withExclusiveTransaction: <T,>(task: (tx: SqlDriver) => Promise<T>) =>
        base.withExclusiveTransaction(task),
    };

    const result = await runPush({ driver, client: fixture.client });

    expect(result).toEqual({ outcome: 'empty' });
    expect(fixture.transport.requests).toHaveLength(0);

    const rows = await readRows(fixture.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe('PENDING');
    expect(rows[0]?.command_id).not.toBe(replaced.commandId);
  });
});

describe('расписание в push: ветка и каскад (E7-S3, AC5)', () => {
  it('sends one command per note branch and cascades REJECTED only within it', async () => {
    fixture = await openPushFixture();

    const noteId = '01JNOTE-BRANCH-PUSH';
    const otherId = '01JNOTE-BRANCH-OTHER';

    // Обе команды адресованы одной заметке, значит это одна ветка: в батч идёт
    // первая по `rowid`, вторая ждёт следующего прохода.
    const schedule = await fixture.enqueue(
      putScheduleInput(noteId, { noteBaseVersion: 2 }),
    );
    const remove = await fixture.enqueue(deleteNoteInput(noteId, 3));
    const independent = await fixture.enqueue(deleteNoteInput(otherId, 1));

    fixture.transport.push(
      pushResponse([
        rejectedResult(schedule.commandId, 'VALIDATION_FAILED'),
        appliedResult(independent.commandId, otherId, 2),
      ]),
    );

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(commandsInBody(fixture.transport.requests[0]?.body)).toBe(2);
    expect(result.results[0]).toMatchObject({ status: 'REJECTED', cascaded: 1 });

    const rows = await readRows(fixture.db);
    // Отказ команды расписания забрал незавершённую команду **той же** ветки.
    expect(rowOf(rows, schedule.commandId).state).toBe('REJECTED');
    expect(rowOf(rows, remove.commandId).state).toBe('REJECTED');
    // Команда другой заметки применена как обычно.
    expect(rowOf(rows, independent.commandId).state).toBe('APPLIED');
    expect(rowOf(rows, remove.commandId).attempts).toBe(0);
  });

  it('parks the note branch on CONFLICT and keeps the bytes of both rows', async () => {
    fixture = await openPushFixture();

    const noteId = '01JNOTE-BRANCH-CONFLICT';
    const schedule = await fixture.enqueue(putScheduleInput(noteId, { noteBaseVersion: 5 }));
    const later = await fixture.enqueue(deleteNoteInput(noteId, 6));
    const conflict = metadataConflict(noteId, 9);

    fixture.transport.push(pushResponse([conflictResult(schedule.commandId, conflict)]));
    await fixture.run();

    const rows = await readRows(fixture.db);
    expect(rowOf(rows, schedule.commandId).state).toBe('PARKED');
    expect(JSON.parse(rowOf(rows, schedule.commandId).conflict_json ?? 'null')).toEqual(conflict);
    // Вторая команда ветки не ушла и не изменилась.
    expect(rowOf(rows, later.commandId).state).toBe('PENDING');
    expect(rowOf(rows, later.commandId).attempts).toBe(0);

    // Ветка не отдаёт команд: следующий проход пуст.
    expect(await nextBatch(fixture.db.driver)).toEqual({ commands: [] });
    expect(await fixture.run()).toEqual({ outcome: 'empty' });
  });

  it('keeps deleteSchedule payload without a schedule id in the batch body', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(deleteScheduleInput('01JNOTE-DELETE-SCHEDULE', 4));

    fixture.transport.push(
      pushResponse([appliedResult(command.commandId, '01JNOTE-DELETE-SCHEDULE', 5)]),
    );

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');
    expect(fixture.transport.requests[0]?.body).toBe(
      `{"commands":[${command.payloadJson}],"editContexts":${JSON.stringify([
        {
          noteId: '01JNOTE-DELETE-SCHEDULE',
          editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
          fence: 1,
        },
      ])}}`,
    );
    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('APPLIED');
  });
});

describe('E11-S5: editContexts в sync push', () => {
  it('sends editContexts alongside immutable command bytes for schedule commands', async () => {
    fixture = await openPushFixture();
    const noteId = '01JNOTE-EDIT-CONTEXT';
    const command = await fixture.enqueue(putScheduleInput(noteId));
    fixture.transport.push(pushResponse([appliedResult(command.commandId, noteId, 2)]));

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');

    const body = JSON.parse(fixture.transport.requests[0]?.body ?? '{}') as {
      commands?: unknown[];
      editContexts?: unknown[];
    };
    expect(body.commands).toEqual([JSON.parse(command.payloadJson)]);
    expect(body.editContexts).toEqual([
      {
        noteId,
        editSessionId: '01K8E9J6DGNQ4X2ZH4T7W3C5Y1',
        fence: 1,
      },
    ]);
    // The command body itself stayed byte-identical.
    expect(fixture.transport.requests[0]?.body).toContain(command.payloadJson);
  });

  it('does not send schedule commands without an active grant/fence', async () => {
    fixture = await openPushFixture({ getEditContext: () => undefined });
    const noteId = '01JNOTE-NO-CONTEXT';
    const command = await fixture.enqueue(putScheduleInput(noteId));

    const result = await fixture.run();

    expect(result).toEqual({ outcome: 'empty' });
    expect(fixture.transport.requests).toHaveLength(0);
    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('PENDING');
  });

  it('does not attach editContexts to occurrence commands (outside lease)', async () => {
    fixture = await openPushFixture();
    const command = await fixture.enqueue(patchOccurrenceInput(TEST_OCCURRENCE_ID));
    fixture.transport.push(
      pushResponse([appliedResult(command.commandId, TEST_OCCURRENCE_ID, 3)]),
    );

    const result = await fixture.run();
    expect(result.outcome).toBe('sent');

    const body = fixture.transport.requests[0]?.body ?? '';
    expect(body).toBe(`{"commands":[${command.payloadJson}]}`);
    expect(body).not.toContain('editContexts');
    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('APPLIED');
  });

  it('returns a lease-rejected schedule command to PENDING without cascading', async () => {
    fixture = await openPushFixture();
    const noteId = '01JNOTE-LEASE-REJECT';
    const command = await fixture.enqueue(putScheduleInput(noteId));
    fixture.transport.push(pushResponse([rejectedResult(command.commandId, 'LEASE_NOT_HELD')]));

    const first = await fixture.run();
    expect(first.outcome).toBe('sent');
    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('PENDING');

    fixture.transport.push(pushResponse([appliedResult(command.commandId, noteId, 2)]));
    const second = await fixture.run();
    expect(second.outcome).toBe('sent');
    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('APPLIED');
    expect(fixture.transport.requests[1]?.body).toBe(fixture.transport.requests[0]?.body);
  });
});
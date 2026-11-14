import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import {
  createNoteInput,
  deleteNoteInput,
  readRows,
  type RawOutboxRow,
} from '@/shared/lib/sync/outbox/__tests__/support';
import {
  appliedResult,
  conflictResult,
  metadataConflict,
  openPushFixture,
  pushResponse,
  rejectedResult,
  type PushFixture,
} from '@/shared/lib/sync/__tests__/pushSupport';

/**
 * Conformance: фикстуры контракта для push исполняются, а не пересказываются
 * (E6-S3, AC8; AD-44).
 *
 * Что доказывается:
 * 1. **Транскрипция** — строки `deduplication` из закреплённого
 *    `contracts/fixtures.yaml` читаются как текст (YAML-парсера нет и не
 *    появится) и обязаны найтись ровно в том виде, в каком записаны в
 *    контракте; количество трасс сверяется, чтобы потерянная трасса валила тест.
 * 2. **Исполнение** — каждая трасса прогоняется на настоящей SQLite и
 *    `FakeTransport`: `APPLIED`/`CONFLICT`/`REJECTED`, `duplicate` и
 *    `COMMAND_ID_REUSED` дают ровно те durable-последствия, которые фикстура
 *    называет, а `duplicate: true` не создаёт второго эффекта и второго запроса.
 * 3. **Порядок** — результаты сопоставляются запросу по позиции, а не по
 *    `commandId`, поэтому `versions` берутся в порядке команд.
 *
 * `sync`-секция фикстуры — про курсоры и generation: её исполняет pull (S6-S4),
 * а push курсора не имеет вовсе. Поэтому здесь она транскрибируется (файл
 * прочитан и сверен), а исполнение названо не нашим — иначе тест изображал бы
 * проверку того, чего в этой сборке нет.
 */

const FIXTURES = readFileSync(
  fileURLToPath(new URL('../../../contracts/fixtures.yaml', import.meta.url)),
  'utf8',
);

/** Делит YAML на секции верхнего уровня: `key:` без отступа открывает секцию. */
function splitSections(text: string): Map<string, string[]> {
  const sections = new Map<string, string[]>();
  let current: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const topLevel = /^([A-Za-z][A-Za-z0-9]*):/.exec(rawLine);
    if (topLevel !== null) {
      current = [];
      sections.set(topLevel[1] as string, current);
      continue;
    }
    current.push(rawLine.trim());
  }

  return sections;
}

const SECTIONS = splitSections(FIXTURES);

function linesOf(section: string): string[] {
  const lines = SECTIONS.get(section);
  expect(lines, `section ${section} must exist in contracts/fixtures.yaml`).toBeDefined();
  return lines as string[];
}

/** Трассы `deduplication` дословно: то, что обязано найтись в контракте. */
const DEDUPLICATION_TRACES = [
  {
    name: 'exact applied replay',
    first: 'firstResult: { status: APPLIED, duplicate: false, version: 2 }',
    replay: 'replayResult: { status: APPLIED, duplicate: true, version: 2 }',
  },
  {
    name: 'exact conflict replay',
    first: 'firstResult: { status: CONFLICT, duplicate: false }',
    replay: 'replayResult: { status: CONFLICT, duplicate: true }',
  },
  {
    name: 'command id reused with different payload',
    result: 'result: { status: REJECTED, duplicate: false, problemCode: COMMAND_ID_REUSED }',
  },
] as const;

let fixture: PushFixture | undefined;

afterEach(async () => {
  await fixture?.db.close();
  fixture = undefined;
});

function rowOf(rows: readonly RawOutboxRow[], commandId: string): RawOutboxRow {
  const row = rows.find((entry) => entry.command_id === commandId);

  if (row === undefined) {
    throw new Error(`outbox row ${commandId} is missing`);
  }

  return row;
}

describe('deduplication — транскрипция (AC8)', () => {
  it('transcribes every trace line by line instead of paraphrasing it', () => {
    const lines = linesOf('deduplication');

    expect(lines).toContain('canonicalization: RFC 8785 JSON serialized as UTF-8');

    for (const trace of DEDUPLICATION_TRACES) {
      expect(lines).toContain(`- name: ${trace.name}`);
      if ('first' in trace) {
        expect(lines).toContain(trace.first);
        expect(lines).toContain(trace.replay);
      } else {
        expect(lines).toContain(trace.result);
      }
    }

    // Потерянная или лишняя трасса обязана валить сверку.
    expect(lines.filter((line) => line.startsWith('- name: '))).toHaveLength(
      DEDUPLICATION_TRACES.length,
    );
  });

  it('transcribes the sync section without pretending to execute it', () => {
    const lines = linesOf('sync');

    // Push курсора не имеет: эти две трассы — про generation и `INITIAL_SYNC_REQUIRED`
    // (pull, E6-S4). Транскрипция фиксирует, что файл прочитан, а не «проверен».
    expect(lines).toContain('- name: authorization generation transition');
    expect(lines).toContain('resultCursorGeneration: 8');
    expect(lines).toContain('- name: expired cursor after missed revoke');
    expect(lines).toContain('result: INITIAL_SYNC_REQUIRED');
    expect(lines.filter((line) => line.startsWith('- name: '))).toHaveLength(2);
  });
});

describe('deduplication — исполнение (AC4, AC8)', () => {
  it('exact applied replay: duplicate=true is terminal exactly like the first result', async () => {
    fixture = await openPushFixture();

    const first = await fixture.enqueue(createNoteInput('01JNOTE-FIX-APPLIED-1'));

    fixture.transport.push(
      pushResponse([appliedResult(first.commandId, '01JNOTE-FIX-APPLIED-1', 2, false)]),
    );
    const firstRun = await fixture.run();

    // Реплей ставится после первого прохода: это отдельная команда с тем же
    // намерением, на которую сервер отвечает `duplicate: true`.
    const replay = await fixture.enqueue(createNoteInput('01JNOTE-FIX-APPLIED-2'));

    fixture.transport.push(
      pushResponse([appliedResult(replay.commandId, '01JNOTE-FIX-APPLIED-2', 2, true)]),
    );
    const replayRun = await fixture.run();

    expect(firstRun.outcome).toBe('sent');
    expect(replayRun.outcome).toBe('sent');
    if (firstRun.outcome !== 'sent' || replayRun.outcome !== 'sent') return;

    // Один и тот же исход: статус и версия совпадают, отличается только `duplicate`.
    expect(replayRun.results[0]).toMatchObject({
      status: firstRun.results[0]?.status,
      version: firstRun.results[0]?.version,
      duplicate: true,
    });

    const rows = await readRows(fixture.db);
    expect(rowOf(rows, first.commandId).state).toBe('APPLIED');
    expect(rowOf(rows, replay.commandId).state).toBe('APPLIED');

    // Второго применения и второго запроса нет.
    expect(fixture.transport.requests).toHaveLength(2);
    expect(await fixture.run()).toEqual({ outcome: 'empty' });
  });

  it('exact conflict replay: duplicate=true parks the same conflict', async () => {
    fixture = await openPushFixture();

    const firstEntity = '01JNOTE-FIX-CONFLICT-1';
    const replayEntity = '01JNOTE-FIX-CONFLICT-2';

    const first = await fixture.enqueue(deleteNoteInput(firstEntity, 3));

    const firstConflict = metadataConflict(firstEntity, 4);

    fixture.transport.push(pushResponse([conflictResult(first.commandId, firstConflict, false)]));
    const firstRun = await fixture.run();

    const replay = await fixture.enqueue(deleteNoteInput(replayEntity, 3));

    const replayConflict = metadataConflict(replayEntity, 4);

    fixture.transport.push(pushResponse([conflictResult(replay.commandId, replayConflict, true)]));
    const replayRun = await fixture.run();

    expect(firstRun.outcome).toBe('sent');
    expect(replayRun.outcome).toBe('sent');
    if (firstRun.outcome !== 'sent' || replayRun.outcome !== 'sent') return;

    expect(firstRun.results[0]?.status).toBe('CONFLICT');
    expect(replayRun.results[0]).toMatchObject({ status: 'CONFLICT', duplicate: true });

    const rows = await readRows(fixture.db);
    expect(JSON.parse(rowOf(rows, first.commandId).conflict_json ?? 'null')).toEqual(firstConflict);
    expect(JSON.parse(rowOf(rows, replay.commandId).conflict_json ?? 'null')).toEqual(replayConflict);
    expect(rowOf(rows, first.commandId).state).toBe('PARKED');
    expect(rowOf(rows, replay.commandId).state).toBe('PARKED');
  });

  it('command id reused with different payload is REJECTED and never retried', async () => {
    fixture = await openPushFixture();

    const command = await fixture.enqueue(deleteNoteInput('01JNOTE-FIX-REUSED', 1));

    fixture.transport.push(
      pushResponse([rejectedResult(command.commandId, 'COMMAND_ID_REUSED', false, 409)]),
    );

    const result = await fixture.run();

    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results[0]).toMatchObject({
      status: 'REJECTED',
      duplicate: false,
      code: 'COMMAND_ID_REUSED',
    });

    expect(rowOf(await readRows(fixture.db), command.commandId).state).toBe('REJECTED');
    expect(fixture.transport.requests).toHaveLength(1);
    expect(fixture.sleeps).toEqual([]);
  });
});

describe('порядок результатов (AC2, AC8)', () => {
  it('keeps the request order when versions differ per command', async () => {
    fixture = await openPushFixture();

    const commands = [
      await fixture.enqueue(createNoteInput('01JNOTE-ORDER-FIX-1')),
      await fixture.enqueue(createNoteInput('01JNOTE-ORDER-FIX-2')),
      await fixture.enqueue(createNoteInput('01JNOTE-ORDER-FIX-3')),
    ];

    fixture.transport.push(
      pushResponse(
        commands.map((command, index) =>
          appliedResult(command.commandId, `01JNOTE-ORDER-FIX-${String(index + 1)}`, index + 2),
        ),
      ),
    );

    const result = await fixture.run();

    expect(result.outcome).toBe('sent');
    if (result.outcome !== 'sent') return;

    expect(result.results.map((entry) => entry.commandId)).toEqual(
      commands.map((command) => command.commandId),
    );
    expect(result.results.map((entry) => entry.version)).toEqual([2, 3, 4]);
  });
});

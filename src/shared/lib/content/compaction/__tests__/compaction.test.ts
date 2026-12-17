/**
 * Компакция по `DURABLE_STATE_VECTOR` (E3-S5, AC1–AC5).
 *
 * Проверяется то, что нельзя увидеть в форме вызова: какой generation принят DV,
 * что происходит со строками, пришедшими после DV, в каком порядке идут шаги
 * транзакции, что остаётся после инъектированной ошибки и почему «отправлено»
 * ничего не компактит.
 *
 * Все проверки — на настоящем SQLite: откат, `MAX(applied_seq, ?)` и удаление
 * «только покрытых и подтверждённых» — свойства транзакции, а не заглушки.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { openNoteDocument } from '../../document/open';
import * as contentApi from '../../index';
import { appendUpdate, quarantine } from '../../tail/tailRepository';
import { isCoveredByDurableStateVector } from '../durableStateVector';
import {
  appendIncrements,
  buildDeleteSetFixture,
  buildDocument,
  buildIncrementAfter,
  emptyStateVector,
  failingDriver,
  insertingAfterPendingDriver,
  openFrom,
  partialStateVector,
  readSnapshotRow,
  readTailRows,
  runCompaction,
  seedCompactionScenario,
  seedNote,
  seedSnapshot,
  tailBytesOf,
  tracingDriver,
  GENERATION,
  NOTE_ID,
  NOW,
} from './support';

let db: Db | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** «Снапшот теперь содержит весь документ» — через общую проверку покрытия. */
function snapshotHolds(snapshot: { readonly state: Uint8Array } | null, dv: Uint8Array): boolean {
  return snapshot !== null && isCoveredByDurableStateVector(snapshot.state, dv);
}

describe('AC4: покрытое переносится в снапшот, подтверждённое удаляется', () => {
  it('acks, merges into the snapshot, raises applied_seq and deletes covered rows', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    const result = await runCompaction(database, fixture.stateVector);

    expect(result).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      generation: GENERATION,
      maxSeq: 3,
      coveredUpdates: 3,
      uncoveredUpdates: 0,
      deletedRows: 3,
      appliedSeqBefore: 0,
      appliedSeqAfter: 3,
      tailBytesAfter: 0,
    });
    expect(result.snapshotBytesBefore).toBe(fixture.base.length);
    expect(result.snapshotBytesAfter).toBeGreaterThan(result.snapshotBytesBefore);
    expect(result.tailBytesBefore).toBeGreaterThan(0);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    // Tail пуст: все три строки были покрыты и подтверждены.
    expect(await readTailRows(database)).toEqual([]);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(3);
    // `etag` — валидатор последнего bootstrap-ответа, а не производная контента.
    expect(snapshot?.etag).toBe('"ncb1.seed"');
    expect(snapshot?.lastUsedAt).toBe(NOW);
    expect(snapshotHolds(snapshot, fixture.stateVector)).toBe(true);
  });

  it('writes merged bytes directly when there is no snapshot row yet', async () => {
    const database = await openDatabase();
    const fixture = buildDocument(['Из', 'tail']);

    await seedNote(database);
    await appendUpdateSequence(database, fixture.increments);

    const result = await runCompaction(database, fixture.stateVector);

    expect(result).toMatchObject({ compacted: true, appliedSeqBefore: 0, appliedSeqAfter: 2 });

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(2);
    // Валидатора у локально собранного снапшота нет — и выдумывать его нельзя.
    expect(snapshot?.etag).toBeNull();
    expect(snapshotHolds(snapshot, fixture.stateVector)).toBe(true);
  });
});

describe('AC1: DV принимается только для текущей generation', () => {
  it('refuses a DV that arrives with an older generation and writes nothing', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    const result = await runCompaction(database, fixture.stateVector, {
      generation: GENERATION - 1,
    });

    expect(result).toMatchObject({
      compacted: false,
      reason: 'GENERATION_MISMATCH',
      coveredUpdates: 0,
      deletedRows: 0,
    });

    // Ни одной изменённой строки: ни acked, ни снапшота, ни удалений.
    expect((await readTailRows(database)).map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 1, acked: 0 },
      { seq: 2, acked: 0 },
      { seq: 3, acked: 0 },
    ]);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(0);
    expect(snapshot?.state).toEqual(fixture.base);
  });

  it('refuses a DV for a note that has no projection row (nothing to compare)', async () => {
    const database = await openDatabase();
    const fixture = buildDocument(['Сирота']);

    // Строки `notes` нет: generation сравнивать не с чем (AD-35).
    await seedSnapshot(database, { state: fixture.base, appliedSeq: 0 });
    await appendUpdateSequence(database, fixture.increments);

    const result = await runCompaction(database, fixture.stateVector);

    expect(result).toMatchObject({ compacted: false, reason: 'GENERATION_MISMATCH' });
    expect(await readTailRows(database)).toHaveLength(1);
  });

  it('refuses unreadable DV bytes without touching the database', async () => {
    const database = await openDatabase();
    await seedCompactionScenario(database);

    const result = await runCompaction(database, new Uint8Array([0xff, 0xff, 0xff]));

    expect(result).toMatchObject({
      compacted: false,
      reason: 'INVALID_DURABLE_STATE_VECTOR',
      appliedSeqBefore: 0,
    });
    expect((await readTailRows(database)).map(({ acked }) => acked)).toEqual([0, 0, 0]);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(0);
  });
});

describe('AC6: нечего делать — ALREADY_COMPACTED, а не «запишем то же»', () => {
  it('reports ALREADY_COMPACTED when the tail is empty', async () => {
    const database = await openDatabase();
    const fixture = buildDocument([]);

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base, etag: '"ncb1.empty"' });

    const result = await runCompaction(database, fixture.stateVector);

    expect(result).toMatchObject({
      compacted: false,
      reason: 'ALREADY_COMPACTED',
      maxSeq: 0,
      appliedSeqBefore: 0,
    });

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.state).toEqual(fixture.base);
    expect(snapshot?.appliedSeq).toBe(0);
  });

  it('is a no-op when maxSeq is at or below applied_seq', async () => {
    const database = await openDatabase();
    const fixture = buildDocument(['Старое']);

    await seedNote(database);
    // Снапшот уже впитал апдейты до seq 5, а строка с seq 1 осталась от
    // прошлого состояния базы.
    await seedSnapshot(database, { state: fixture.base, appliedSeq: 5 });
    await database.driver.run(
      'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, 1, ?, 0, 0)',
      [NOTE_ID, GENERATION, fixture.increments[0] as Uint8Array],
    );

    const result = await runCompaction(database, fixture.stateVector);

    expect(result).toMatchObject({
      compacted: false,
      reason: 'ALREADY_COMPACTED',
      maxSeq: 1,
      appliedSeqBefore: 5,
      appliedSeqAfter: 5,
    });

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(5);
    expect(await readTailRows(database)).toHaveLength(1);
  });
});

describe('AC3: DV, который не покрывает — отказ без побочных эффектов', () => {
  it('refuses a holey DV, keeps every row and leaves the snapshot bytes intact', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);
    const snapshotBefore = await readSnapshotRow(database);

    // «Дырявый» DV: в нём есть не всё, что лежит в tail'е.
    const result = await runCompaction(
      database,
      partialStateVector(fixture.base, fixture.increments, 2),
    );

    expect(result).toMatchObject({
      compacted: false,
      reason: 'DV_DOES_NOT_COVER',
      coveredUpdates: 3,
      uncoveredUpdates: 1,
      deletedRows: 0,
      appliedSeqAfter: 0,
    });

    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 1, acked: 0 },
      { seq: 2, acked: 0 },
      { seq: 3, acked: 0 },
    ]);

    const snapshotAfter = await readSnapshotRow(database);

    expect(snapshotAfter?.state).toEqual(snapshotBefore?.state);
    expect(snapshotAfter?.appliedSeq).toBe(0);
    expect(snapshotAfter?.etag).toBe(snapshotBefore?.etag);
  });

  it('counts every row as uncovered for an empty server state vector', async () => {
    const database = await openDatabase();
    await seedCompactionScenario(database);

    const result = await runCompaction(database, emptyStateVector());

    expect(result).toMatchObject({
      compacted: false,
      reason: 'DV_DOES_NOT_COVER',
      coveredUpdates: 3,
      uncoveredUpdates: 3,
    });
    expect(await readTailRows(database)).toHaveLength(3);
  });

  it('leaves quarantined rows out of the coverage and out of the delete (AD-35)', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    // Третья строка — карантин: материал для решения пользователя, а не контент,
    // который сервер подтвердил.
    await quarantine(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      seqs: [3],
      reason: 'GENERATION_MISMATCH',
    });

    const result = await runCompaction(
      database,
      partialStateVector(fixture.base, fixture.increments, 2),
    );

    expect(result).toMatchObject({
      compacted: true,
      maxSeq: 2,
      coveredUpdates: 2,
      deletedRows: 2,
      appliedSeqAfter: 2,
    });

    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked, quarantined }) => ({ seq, acked, quarantined }))).toEqual([
      { seq: 3, acked: 0, quarantined: 1 },
    ]);
  });
});

describe('AC4: порядок шагов одной транзакции', () => {
  it('acks before the snapshot, raises applied_seq before the delete and counts after it', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);
    const trace: string[] = [];

    const result = await runCompaction(database, fixture.stateVector, {
      driver: tracingDriver(database.driver, trace),
    });

    expect(result.compacted).toBe(true);
    // Ровно одна эксклюзивная транзакция и строгий порядок шагов: acked → state
    // снапшота → applied_seq → удаление → учёт бюджета.
    expect(trace).toEqual([
      'tx:begin',
      'ack',
      'snapshot:state',
      'snapshot:applied',
      'delete',
      'budget',
    ]);
  });

  it('rolls back acked marks and the snapshot when step 3 throws', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    await expect(
      runCompaction(database, fixture.stateVector, {
        driver: failingDriver(database.driver, /SET applied_seq/),
      }),
    ).rejects.toThrow('injected compaction failure');

    // Откат: подтверждения нет, снапшот прежний, applied_seq прежний.
    expect((await readTailRows(database)).map(({ acked }) => acked)).toEqual([0, 0, 0]);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.state).toEqual(fixture.base);
    expect(snapshot?.appliedSeq).toBe(0);

    // Документ по-прежнему собирается из снапшота и tail'а без потерь.
    const opened = await openNoteDocument(
      { noteId: NOTE_ID, generation: GENERATION, noteType: 'TEXT' },
      { openDatabase: openFrom(database) },
    );

    expect(opened.doc.getText('title').toString()).toBe(fixture.title);
    expect(opened.appliedSeq).toBe(3);
    opened.doc.destroy();
  });

  it('rolls back the delete when step 4 throws', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    await expect(
      runCompaction(database, fixture.stateVector, {
        driver: failingDriver(database.driver, /DELETE FROM yjs_updates/),
      }),
    ).rejects.toThrow('injected compaction failure');

    expect((await readTailRows(database)).map(({ acked }) => acked)).toEqual([0, 0, 0]);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.state).toEqual(fixture.base);
    expect(snapshot?.appliedSeq).toBe(0);
  });

  it('writes the delete set row after applied_seq and before both deletes (E5-S1 AC2)', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();
    const trace: string[] = [];

    // seq 1 — структуры, seq 2 и 3 — чистые удаления: оба шага `delete` обязаны быть.
    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base, etag: '"ncb1.trace"' });
    await appendIncrements(database, [fixture.mixed, fixture.deletion, fixture.deletion2]);

    const result = await runCompaction(database, fixture.afterMixed, {
      driver: tracingDriver(database.driver, trace),
    });

    expect(result).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      maxSeq: 1,
      coveredUpdates: 1,
      deletedRows: 1,
      appliedSeqAfter: 1,
      deleteSetRowSeq: 3,
      absorbedDeleteSetRows: 1,
    });

    // Ровно одна эксклюзивная транзакция и строгий порядок: acked → state снапшота →
    // applied_seq → запись DS-строки → удаление поглощённых → удаление
    // подтверждённых → учёт бюджета.
    expect(trace).toEqual([
      'tx:begin',
      'ack',
      'snapshot:state',
      'snapshot:applied',
      'delete-set',
      'delete',
      'delete',
      'budget',
    ]);

    // Осталась одна строка — носитель, и в неё вошло delete set обеих поглощённых.
    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked, quarantined }) => ({ seq, acked, quarantined }))).toEqual([
      { seq: 3, acked: 0, quarantined: 0 },
    ]);
  });

  it('writes only one delete-set step and one delete when there is nothing to absorb', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();
    const trace: string[] = [];

    // Только структуры и одна DS-строка: поглощать некого, удаление одно.
    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base, etag: '"ncb1.trace"' });
    await appendIncrements(database, [fixture.mixed, fixture.deletion]);

    const result = await runCompaction(database, fixture.afterMixed, {
      driver: tracingDriver(database.driver, trace),
    });

    expect(result).toMatchObject({
      compacted: true,
      deleteSetRowSeq: 2,
      absorbedDeleteSetRows: 0,
    });
    expect(trace).toEqual([
      'tx:begin',
      'ack',
      'snapshot:state',
      'snapshot:applied',
      'delete-set',
      'delete',
      'budget',
    ]);
  });
});

describe('AC2: покрытие на момент получения DV, а не на момент транзакции', () => {
  it('leaves an update that arrived after the DV unacked and undeleted', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);
    let lateSeq = 0;

    const result = await runCompaction(database, fixture.stateVector, {
      driver: insertingAfterPendingDriver(database.driver, async () => {
        lateSeq = await appendUpdate(database.driver, {
          noteId: NOTE_ID,
          generation: GENERATION,
          update: buildIncrementAfter(fixture, 'Поздний'),
        });
      }),
    });

    // Поздняя строка получила maxSeq + 1 и в покрытие не попала.
    expect(lateSeq).toBe(4);
    expect(result).toMatchObject({
      compacted: true,
      maxSeq: 3,
      coveredUpdates: 3,
      deletedRows: 3,
      appliedSeqAfter: 3,
    });

    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked }) => ({ seq, acked }))).toEqual([{ seq: 4, acked: 0 }]);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(3);
    expect(snapshotHolds(snapshot, fixture.stateVector)).toBe(true);
    // Непокрытая строка осталась в tail'е и ждёт своего DV.
    expect(await tailBytesOf(database)).toBeGreaterThan(0);
  });
});

describe('AC5: «отправлено» не основание, таймера нет', () => {
  it('does not compact anything when ten virtual minutes pass without a DV', async () => {
    vi.useFakeTimers();

    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    vi.advanceTimersByTime(600_000);

    // Ни одного запланированного таймера: компакция не «по возрасту».
    expect(vi.getTimerCount()).toBe(0);
    expect((await readTailRows(database)).map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 1, acked: 0 },
      { seq: 2, acked: 0 },
      { seq: 3, acked: 0 },
    ]);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(0);
    expect(snapshot?.state).toEqual(fixture.base);
  });

  it('has no "sent" column and never acks rows without a DV', async () => {
    const database = await openDatabase();
    await seedCompactionScenario(database);

    const tailColumns = await database.driver.getAll<{ name: string }>(
      "PRAGMA table_info('yjs_updates')",
    );
    const noteColumns = await database.driver.getAll<{ name: string }>(
      "PRAGMA table_info('notes')",
    );

    expect(tailColumns.map(({ name }) => name)).toEqual([
      'note_id',
      'generation',
      'seq',
      'update',
      'acked',
      'quarantined',
      // E11-S4 adds publication state, not a `sent` proof: `acked` still moves
      // only by durable state vector / Q1 compaction.
      'published',
      // E11-S7 adds the explicit offline-draft flag (not a DS flag or sent proof).
      'draft',
    ]);
    expect(noteColumns.map(({ name }) => name)).not.toContain('sent');
    // Строки появились от правок, но подтверждения не было: все `acked = 0`.
    expect((await readTailRows(database)).every(({ acked }) => acked === 0)).toBe(true);
  });
});

describe('E3-S5 закрывает вопрос S4: seq монотонен через компакцию', () => {
  it('gives the next update seq = applied_seq + 1, not 1', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    await runCompaction(database, fixture.stateVector);
    expect(await readTailRows(database)).toEqual([]);

    const nextSeq = await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      update: buildIncrementAfter(fixture, 'Новое'),
    });

    expect(nextSeq).toBe(4);

    const opened = await openNoteDocument(
      { noteId: NOTE_ID, generation: GENERATION, noteType: 'TEXT' },
      { openDatabase: openFrom(database) },
    );

    // Граница применённого не откатывается: 4, а не 1.
    expect(opened.appliedSeq).toBe(4);
    expect(opened.tailCount).toBe(1);
    opened.doc.destroy();
  });
});

describe('AC6: публичный API контентного слоя', () => {
  it('exposes the compaction through content/index.ts, not only the module folder', () => {
    // Экраны и сущности не вызывают компакцию напрямую (grep-AC), но публичная
    // дверь обязана быть: её откроет композиция S6.
    expect(typeof contentApi.compactWithDurableStateVector).toBe('function');
  });
});

/** Пишет инкременты в tail по порядку через монотонный `appendUpdate`. */
async function appendUpdateSequence(
  database: Db,
  increments: readonly Uint8Array[],
): Promise<void> {
  for (const update of increments) {
    await appendUpdate(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      update,
    });
  }
}

/**
 * Идемпотентность компакции (E3-S5, AC6).
 *
 * DV может прийти повторно, с опозданием и дважды подряд — сервер не обязан
 * знать, что клиент уже скомпактил. Проверяется, что второй вызов ничего не
 * меняет: `applied_seq` не уменьшается, снапшот не перезаписывается теми же
 * байтами, удалять нечего, а на два DV без новых апдейтов приходится ровно одна
 * компакция.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  markSnapshotAppliedInTransaction,
  readSnapshot,
} from '../../snapshot/snapshotRepository';
import {
  buildIncrementAfter,
  partialStateVector,
  readSnapshotRow,
  readTailRows,
  runCompaction,
  seedCompactionScenario,
  tracingDriver,
  GENERATION,
  NOTE_ID,
  NOW,
} from './support';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

describe('AC6: повторный DV идемпотентен', () => {
  it('returns ALREADY_COMPACTED for a repeated DV and rewrites nothing', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    const first = await runCompaction(database, fixture.stateVector);

    expect(first).toMatchObject({ compacted: true, appliedSeqAfter: 3 });

    const snapshotAfterFirst = await readSnapshotRow(database);
    const second = await runCompaction(database, fixture.stateVector);

    expect(second).toMatchObject({
      compacted: false,
      reason: 'ALREADY_COMPACTED',
      maxSeq: 0,
      deletedRows: 0,
    });

    const snapshotAfterSecond = await readSnapshotRow(database);

    // Ни байтов, ни границы, ни валидатора: второй вызов ничего не записал.
    expect(snapshotAfterSecond?.state).toEqual(snapshotAfterFirst?.state);
    expect(snapshotAfterSecond?.appliedSeq).toBe(3);
    expect(snapshotAfterSecond?.etag).toBe(snapshotAfterFirst?.etag);
    expect(snapshotAfterSecond?.lastUsedAt).toBe(snapshotAfterFirst?.lastUsedAt);
    expect(await readTailRows(database)).toEqual([]);
  });

  it('compacts exactly once for two DVs in a row without new updates', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);
    const trace: string[] = [];
    const driver = tracingDriver(database.driver, trace);

    const results = [
      await runCompaction(database, fixture.stateVector, { driver }),
      await runCompaction(database, fixture.stateVector, { driver }),
      await runCompaction(database, fixture.stateVector, { driver }),
    ];

    expect(results.map(({ compacted }) => compacted)).toEqual([true, false, false]);
    expect(results.map(({ reason }) => reason)).toEqual([
      'COMPACTED',
      'ALREADY_COMPACTED',
      'ALREADY_COMPACTED',
    ]);
    // Одна транзакция, одна запись снапшота, одно удаление — на три DV.
    expect(trace.filter((tag) => tag === 'tx:begin')).toHaveLength(1);
    expect(trace.filter((tag) => tag === 'snapshot:state')).toHaveLength(1);
    expect(trace.filter((tag) => tag === 'delete')).toHaveLength(1);
  });

  it('does not decrease applied_seq for a stale DV that covers less', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    await runCompaction(database, fixture.stateVector);
    expect((await readSnapshotRow(database))?.appliedSeq).toBe(3);

    // Новый апдейт после компакции: seq продолжается с 4 (нижняя граница —
    // applied_seq), поэтому старый DV его не покрывает.
    const late = buildIncrementAfter(fixture, 'Позже');

    await database.driver.withExclusiveTransaction(async (tx) => {
      await tx.run(
        'INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined) VALUES (?, ?, 4, ?, 0, 0)',
        [NOTE_ID, GENERATION, late],
      );
    });

    const stale = await runCompaction(
      database,
      partialStateVector(fixture.base, fixture.increments, 3),
    );

    expect(stale).toMatchObject({ compacted: false, reason: 'DV_DOES_NOT_COVER' });
    expect((await readSnapshotRow(database))?.appliedSeq).toBe(3);
    expect((await readTailRows(database)).map(({ seq }) => seq)).toEqual([4]);
  });

  it('never lowers applied_seq even when asked directly (MAX, not assignment)', async () => {
    const database = await openDatabase();
    const fixture = await seedCompactionScenario(database);

    await runCompaction(database, fixture.stateVector);

    await database.driver.withExclusiveTransaction(async (tx) => {
      await markSnapshotAppliedInTransaction(tx, {
        noteId: NOTE_ID,
        generation: GENERATION,
        appliedSeq: 1,
        lastUsedAt: NOW + 5000,
      });
    });

    const snapshot = await readSnapshot(database.driver, NOTE_ID, GENERATION);

    expect(snapshot?.appliedSeq).toBe(3);
    // `last_used_at` — другое дело: он отражает факт обращения.
    expect(snapshot?.lastUsedAt).toBe(NOW + 5000);
  });
});

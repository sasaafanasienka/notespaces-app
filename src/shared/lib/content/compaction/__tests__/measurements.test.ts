/**
 * Замеры компакции (E3-S5, AC9; NFR6).
 *
 * Сценарий близок к реальному: сорок инкрементальных правок в tail'е поверх
 * снапшота-основы. Числа печатаются строкой `[S3.3] …` и переносятся в
 * `measurements.md` из прогона, а не из головы. Тест проверяет **инвариант**, а
 * не конкретное число: после компакции tail пуст, снапшот содержит весь документ,
 * `applied_seq` равен максимальному покрытому `seq`, а длительность — не
 * отрицательное число (её величина зависит от диска и планировщика).
 *
 * Команда прогона (она же в `measurements.md`):
 * `npx vitest run src/shared/lib/content/compaction --reporter=verbose`.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { isCoveredByDurableStateVector } from '../durableStateVector';
import {
  readSnapshotRow,
  readTailRows,
  runCompaction,
  seedCompactionScenario,
  tailBytesOf,
} from './support';

/** Сорок правок: достаточно, чтобы «до/после» были разными числами. */
const UPDATES = 40;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

describe('S3.3 — компакция по durable state vector: замеры (AC9)', () => {
  it('prints [S3.3] numbers of one compaction of 40 updates', async () => {
    const database = await openDatabase();
    const chunks = Array.from({ length: UPDATES }, (_, index) => `абзац-${String(index)}`);
    const fixture = await seedCompactionScenario(database, chunks);

    const updatesBefore = (await readTailRows(database)).length;
    const tailBytesBefore = await tailBytesOf(database);
    const snapshotBytesBefore = (await readSnapshotRow(database))?.bytes ?? 0;

    const result = await runCompaction(database, fixture.stateVector);

    const updatesAfter = (await readTailRows(database)).length;
    const tailBytesAfter = await tailBytesOf(database);
    const snapshotAfter = await readSnapshotRow(database);
    const snapshotBytesAfter = snapshotAfter?.bytes ?? 0;

    console.log(
      `[S3.3] ${JSON.stringify({
        updatesBefore,
        updatesAfter,
        tailBytesBefore,
        tailBytesAfter,
        snapshotBytesBefore,
        snapshotBytesAfter,
        appliedSeq: snapshotAfter?.appliedSeq ?? 0,
        deletedRows: result.deletedRows,
        coveredUpdates: result.coveredUpdates,
        durationMs: result.durationMs,
      })}`,
    );

    // Инварианты AC9, а не «числа из головы»: numbers печатаются, проверяется
    // то, что обязано быть верным при любом размере сценария.
    expect(updatesBefore).toBe(UPDATES);
    expect(result.compacted).toBe(true);
    expect(result.coveredUpdates).toBe(UPDATES);
    expect(result.deletedRows).toBe(UPDATES);
    expect(updatesAfter).toBe(0);
    expect(tailBytesBefore).toBeGreaterThan(0);
    expect(tailBytesAfter).toBe(0);
    expect(snapshotBytesAfter).toBeGreaterThan(snapshotBytesBefore);
    expect(snapshotAfter?.appliedSeq).toBe(UPDATES);
    expect(result.appliedSeqAfter).toBe(UPDATES);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    // Документ целиком в снапшоте: разница с полным state vector пуста.
    expect(
      snapshotAfter === null
        ? false
        : isCoveredByDurableStateVector(snapshotAfter.state, fixture.stateVector),
    ).toBe(true);
  }, 60_000);
});

/**
 * Покрытие tail'а на момент DV (E3-S5, AC2).
 *
 * Проверяется чистая функция: правило «покрыто ровно `seq ≤ maxSeq`, где
 * `maxSeq` — high-water среди pending» должно быть верным само по себе, а не
 * только в паре с транзакцией. Карантинные и подтверждённые строки исключены по
 * определению — и это проверяется на строках, где их `seq` выше всех остальных
 * (иначе они могли бы незаметно поднять high-water).
 */

import { describe, expect, it } from 'vitest';

import type { TailUpdate } from '../../tail/types';
import { computeCoverage, coveredSeqs } from '../coverage';

const NOTE_ID = 'note-1';
const GENERATION = 3;

/** Строка tail'а с явными флагами: байты для покрытия не важны. */
function row(
  seq: number,
  flags: { readonly acked?: boolean; readonly quarantined?: boolean } = {},
): TailUpdate {
  return {
    noteId: NOTE_ID,
    generation: GENERATION,
    seq,
    update: new Uint8Array([seq]),
    acked: flags.acked === true,
    quarantined: flags.quarantined === true,
  };
}

describe('computeCoverage: high-water и отбор по seq (AC2)', () => {
  it('reports no coverage for an empty tail', () => {
    expect(computeCoverage([])).toEqual({ maxSeq: 0, covered: [] });
  });

  it('covers every clean row and takes maxSeq from the highest of them', () => {
    const coverage = computeCoverage([row(1), row(2), row(3)]);

    expect(coverage.maxSeq).toBe(3);
    expect(coverage.covered.map(({ seq }) => seq)).toEqual([1, 2, 3]);
    expect(coveredSeqs(coverage)).toEqual([1, 2, 3]);
  });

  it('does not let an acked row raise the high-water mark', () => {
    // Подтверждённая строка уже вне pending: её номер не повод считать покрытой
    // более высокую живую строку.
    const coverage = computeCoverage([row(1), row(5, { acked: true }), row(2)]);

    expect(coverage.maxSeq).toBe(2);
    expect(coverage.covered.map(({ seq }) => seq)).toEqual([1, 2]);
  });

  it('does not let a quarantined row raise the high-water mark (AD-35)', () => {
    // Карантин — материал для решения пользователя, а не подтверждённый контент:
    // он не покрывается и не задаёт границу.
    const coverage = computeCoverage([row(1), row(9, { quarantined: true })]);

    expect(coverage.maxSeq).toBe(1);
    expect(coverage.covered.map(({ seq }) => seq)).toEqual([1]);
  });

  it('keeps only clean rows when acked and quarantined rows sit between them', () => {
    const coverage = computeCoverage([
      row(1),
      row(2, { acked: true }),
      row(3),
      row(4, { quarantined: true }),
      row(5),
    ]);

    expect(coverage.maxSeq).toBe(5);
    expect(coverage.covered.map(({ seq }) => seq)).toEqual([1, 3, 5]);
  });

  it('covers seq = maxSeq and nothing above it', () => {
    // Правило границы: high-water включается в покрытие, `maxSeq + 1` — нет.
    // Строки выше maxSeq в снимке быть не может по построению maxSeq, поэтому
    // проверяется сама формулировка отбора на строке, равной границе.
    const coverage = computeCoverage([row(1), row(2), row(3)]);
    const boundary = coverage.covered.filter(({ seq }) => seq === coverage.maxSeq);

    expect(boundary.map(({ seq }) => seq)).toEqual([3]);
    expect(coverage.covered.every(({ seq }) => seq <= coverage.maxSeq)).toBe(true);
  });

  it('does not depend on the order of rows', () => {
    const coverage = computeCoverage([row(3), row(1), row(2)]);

    expect(coverage.maxSeq).toBe(3);
    expect(coveredSeqs(coverage)).toEqual([1, 2, 3]);
  });

  it('returns covered seqs ascending from an unordered input', () => {
    expect(coveredSeqs(computeCoverage([row(4), row(2), row(7), row(1)]))).toEqual([
      1, 2, 4, 7,
    ]);
  });

  it('does not mutate the input rows', () => {
    const rows = [row(2, { acked: true }), row(1)];
    const snapshot = rows.map(({ seq, acked }) => ({ seq, acked }));

    computeCoverage(rows);

    expect(rows.map(({ seq, acked }) => ({ seq, acked }))).toEqual(snapshot);
  });
});

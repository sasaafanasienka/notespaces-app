/**
 * Покрытие tail'а на момент DV (E3-S5, AC2; E5-S1, AC4).
 *
 * Проверяется чистая функция: правило «покрыто ровно `seq ≤ maxSeq`, где
 * `maxSeq` — high-water среди pending **структурных** строк» должно быть верным
 * само по себе, а не только в паре с транзакцией. Карантинные и подтверждённые
 * строки исключены по определению — и это проверяется на строках, где их `seq`
 * выше всех остальных (иначе они могли бы незаметно поднять high-water).
 *
 * Второе правило (E5-S1, AC4): **DS-строка** — строка с 0 структур и непустым
 * delete set — не входит ни в `maxSeq`, ни в `covered` ни при каком `seq`, даже
 * ниже high-water. Поэтому строки здесь несут настоящие байты Yjs: тип строки
 * определяется содержимым, а не флагом, и поддельные байты проверяли бы не то.
 */

import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';

import type { TailUpdate } from '../../tail/types';
import { computeCoverage, coveredSeqs } from '../coverage';

const NOTE_ID = 'note-1';
const GENERATION = 3;

/**
 * Настоящие байты двух видов: вставка (структуры) и удаление (только delete set).
 *
 * Один раз на файл: содержимое строк не зависит от `seq`, а разбирать Yjs-апдейт
 * ради каждого номера значило бы проверять декодер, а не покрытие.
 */
function buildUpdates(): { readonly structural: Uint8Array; readonly deleteSet: Uint8Array } {
  const doc = new Y.Doc();
  const title = doc.getText('title');

  title.insert(0, 'abc');

  const vector = Y.encodeStateVector(doc);
  const structural = Y.encodeStateAsUpdate(doc);

  title.delete(0, 1);

  // От state vector, снятого до удаления: 0 структур и весь delete set.
  const deleteSet = Y.encodeStateAsUpdate(doc, vector);

  doc.destroy();

  return { structural, deleteSet };
}

const UPDATES = buildUpdates();

/** Строка tail'а с явными флагами и видом содержимого. */
function row(
  seq: number,
  flags: { readonly acked?: boolean; readonly quarantined?: boolean } = {},
  kind: 'structural' | 'delete-set' = 'structural',
): TailUpdate {
  return {
    noteId: NOTE_ID,
    generation: GENERATION,
    seq,
    update: kind === 'delete-set' ? UPDATES.deleteSet : UPDATES.structural,
    acked: flags.acked === true,
    quarantined: flags.quarantined === true,
  };
}

describe('computeCoverage: high-water и отбор по seq (AC2)', () => {
  it('reports no coverage for an empty tail', () => {
    expect(computeCoverage([])).toEqual({ maxSeq: 0, covered: [], deleteSetRows: [] });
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

describe('computeCoverage: DS-строка вне high-water и вне покрытия (AC4)', () => {
  it('reports a tail of delete set rows as no coverage at all', () => {
    // Хвост из одних удалений: структурной работы нет вовсе, и `applied_seq`
    // поднимать нечем.
    const coverage = computeCoverage([row(1, {}, 'delete-set'), row(2, {}, 'delete-set')]);

    expect(coverage.maxSeq).toBe(0);
    expect(coverage.covered).toEqual([]);
    expect(coverage.deleteSetRows.map(({ seq }) => seq)).toEqual([1, 2]);
  });

  it('does not let a delete set row raise the high-water mark', () => {
    // DS-строка с наибольшим номером не задаёт границу: снапшот её не впитывает.
    const coverage = computeCoverage([row(1), row(2), row(9, {}, 'delete-set')]);

    expect(coverage.maxSeq).toBe(2);
    expect(coverage.covered.map(({ seq }) => seq)).toEqual([1, 2]);
    expect(coverage.deleteSetRows.map(({ seq }) => seq)).toEqual([9]);
  });

  it('keeps a delete set row out of covered even below the high-water mark', () => {
    // Ключевой случай: DS-строка с `seq = 2` при структурных 3 и 4. Она не
    // покрыта ни при каком `seq`, иначе `acked` на ней выбросил бы удаление.
    const coverage = computeCoverage([row(2, {}, 'delete-set'), row(3), row(4)]);

    expect(coverage.maxSeq).toBe(4);
    expect(coverage.covered.map(({ seq }) => seq)).toEqual([3, 4]);
    expect(coveredSeqs(coverage)).toEqual([3, 4]);
    expect(coverage.deleteSetRows.map(({ seq }) => seq)).toEqual([2]);
  });

  it('keeps a quarantined delete set row out of the delete set rows (AD-35)', () => {
    // Карантинная DS-строка не сливается и не переписывается: это материал
    // решения пользователя, а не контент.
    const coverage = computeCoverage([row(1), row(5, { quarantined: true }, 'delete-set')]);

    expect(coverage.maxSeq).toBe(1);
    expect(coverage.deleteSetRows).toEqual([]);
  });

  it('keeps an acked delete set row out of the delete set rows', () => {
    // Подтверждённая DS-строка не бывает, но если такая строка появится в
    // полном `readTail`, покрытие не должно её отдавать на слияние.
    const coverage = computeCoverage([row(1), row(2, { acked: true }, 'delete-set')]);

    expect(coverage.maxSeq).toBe(1);
    expect(coverage.deleteSetRows).toEqual([]);
  });
});

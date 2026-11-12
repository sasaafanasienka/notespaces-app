/**
 * Публичный API модуля компакции (E3-S5; AD-34).
 *
 * Наружу из папки уходит три вещи:
 * - `compactWithDurableStateVector` и типы его результата — единственная дверь к
 *   переносу tail'а в снапшот;
 * - `computeCoverage`/`coveredSeqs` — правило «покрыто ровно `seq ≤ maxSeq`»,
 *   чистая функция, которую проверяют без базы и используют тесты;
 * - проверки DV (`decodeDurableStateVector`, `isCoveredByDurableStateVector`,
 *   `countUncoveredUpdates`, `mergeTailUpdates`, `isEmptyUpdate`) — чтобы
 *   диагностика и S7 могли говорить о покрытии теми же словами, что и компакция,
 *   не собирая второй `Y.diffUpdate`.
 *
 * Чего здесь нет: таймеров (компакция не по таймеру, AC5) и импорта движка
 * соединений (DV приходит байтами через порт, AD-27).
 */

export {
  compactWithDurableStateVector,
  type CompactWithDurableStateVectorInput,
  type CompactWithDurableStateVectorOptions,
  type CompactionReason,
  type CompactionResult,
} from './compaction';
export { computeCoverage, coveredSeqs, type TailCoverage } from './coverage';
export {
  countUncoveredUpdates,
  decodeDurableStateVector,
  isEmptyUpdate,
  isCoveredByDurableStateVector,
  mergeTailUpdates,
  type DurableStateVectorDecode,
} from './durableStateVector';

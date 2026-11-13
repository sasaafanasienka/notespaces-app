/**
 * Публичный API модуля компакции (E3-S5, E5-S1; AD-34).
 *
 * Наружу из папки уходит четыре вещи:
 * - `compactWithDurableStateVector` и типы его результата — единственная дверь к
 *   переносу tail'а в снапшот и к записи pending DS-строки;
 * - `computeCoverage`/`coveredSeqs` — правило «покрыто ровно `seq ≤ maxSeq` среди
 *   **структурных** строк», чистая функция, которую проверяют без базы и
 *   используют тесты; DS-строки она отдаёт отдельным списком, потому что они не
 *   покрываются ни при каком `seq`;
 * - две половины критерия (`readUpdateCoverage`) и проверки DV
 *   (`decodeDurableStateVector`, `isCoveredByDurableStateVector`,
 *   `countUncoveredUpdates`, `mergeTailUpdates`, `isEmptyUpdate`) — чтобы
 *   диагностика и тесты говорили о покрытии теми же словами, что и компакция, не
 *   собирая второй `Y.diffUpdate`;
 * - опознание DS-строки по содержимому (`carriesOnlyDeleteSet`), счётчик её
 *   элементов (`countDeleteSetItems`) и извлечение остатка
 *   (`extractDeleteSetRemainder`) — единственное место правила «0 структур,
 *   непустой delete set» (E5-S1, AC1, AC8).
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
  countDeleteSetItems,
  countUncoveredUpdates,
  decodeDurableStateVector,
  extractDeleteSetRemainder,
  isEmptyUpdate,
  isCoveredByDurableStateVector,
  carriesOnlyDeleteSet,
  mergeTailUpdates,
  readUpdateCoverage,
  type DurableStateVectorDecode,
  type UpdateCoverage,
} from './durableStateVector';

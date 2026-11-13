/**
 * Покрытие tail'а на момент получения `DURABLE_STATE_VECTOR` (E3-S5, AC2;
 * E5-S1, AC4; AD-34).
 *
 * Главное правило модуля: покрытие — это снимок, а не «всё, что есть в tail'е к
 * моменту компакции». DV пришёл в момент `t` и говорит только про то, что сервер
 * закоммитил к этому моменту. Апдейт, вставленный после `t` — даже с
 * `seq = maxSeq + 1`, даже «про тот же документ», — не покрыт: сервер его не
 * видел, и `acked = 1` на нём означал бы потерю правки (AD-5).
 *
 * Поэтому high-water `maxSeq` считается по строкам, прочитанным **до** начала
 * транзакции компакции, и дальше всё решается номером: покрыто ровно
 * `seq ≤ maxSeq`. Нумерация монотонна через компакцию (см. `sequence.ts`),
 * так что «поздняя» строка не может получить номер, который уже покрыт.
 *
 * **DS-строка не входит ни в high-water, ни в покрытие (E5-S1, AC4).** `applied_seq`
 * — это high-water **структур**: «до какого номера снапшот впитал tail». DS-строка
 * не впитывается в снапшот никогда, поэтому её номер не имеет права ни задавать
 * границу, ни попадать в `covered`. Иначе следующая структурная строка с меньшим
 * `seq` выглядела бы уже впитанной, а `Y.diffUpdate` снова дал бы delete set —
 * компакция заблокировала бы себя навсегда (`DV_DOES_NOT_COVER`). Исключение
 * работает при **любом** `seq`, в том числе ниже high-water: DS-строка остаётся
 * pending до смены generation (AD-35).
 *
 * Опознание — по содержимому, общим классификатором из `durableStateVector.ts`
 * (`carriesOnlyDeleteSet`): второго правила «это delete set» в коде нет, колонки
 * с таким признаком не существует. Отобранные DS-строки отдаются вызывающему
 * отдельным списком, потому что ему нужно их свести к одной (`compaction.ts`), а
 * не покрыть.
 *
 * Что не покрывается никогда, кроме DS-строк:
 * - `acked = 1` — уже подтверждённые строки вне `listPending` (их компакция
 *   либо удалит как покрытые, либо они остались от прошлого прохода);
 * - `quarantined = 1` — карантин исключён по определению: это материал для
 *   решения пользователя, а не контент, который сервер подтвердил (AD-35).
 *
 * Модуль чистый: ни базы, ни часов. Это позволяет проверить правило границы
 * (`seq = maxSeq` покрыт, `maxSeq + 1` — нет) на подготовленных строках, не
 * поднимая SQLite.
 */

import type { TailUpdate } from '../tail/types';
import { carriesOnlyDeleteSet } from './durableStateVector';

/** Снимок покрытия на момент получения DV (AC2). */
export interface TailCoverage {
  /**
   * High-water `max(seq)` среди pending **структурных** строк; `0` — их не было.
   *
   * Именно это число становится `yjs_snapshot.applied_seq` после компакции
   * (AC4): оно отвечает на вопрос «до какого номера снапшот впитал tail».
   * DS-строки его не поднимают ни при каком `seq` (E5-S1, AC4).
   */
  readonly maxSeq: number;
  /** Покрытые структурные строки: `seq ≤ maxSeq`, не подтверждённые и не карантинные. */
  readonly covered: readonly TailUpdate[];
  /**
   * Pending DS-строки пары — те, что сводятся к одной, но никогда не покрываются.
   *
   * Порядок — как во входе; носитель выбирает вызывающий (наибольший `seq`).
   */
  readonly deleteSetRows: readonly TailUpdate[];
}

/**
 * Считает покрытие по строкам, прочитанным на момент DV (AC2, AC4).
 *
 * Отбор явный, хотя `listPending` уже отфильтровал `acked`/`quarantined`:
 * функция обязана быть верной и для полного `readTail`, иначе «карантинные
 * строки исключены из покрытия» держалось бы на дисциплине вызывающего, а не на
 * коде. Порядок входа не важен — покрытие задаётся номерами, а не позицией.
 *
 * Классификация одна на строку: `Y.decodeUpdate` вызывается столько раз, сколько
 * строк, и ответ используется и для high-water, и для списка DS-строк — иначе
 * два прохода по содержимому могли бы разойтись.
 */
export function computeCoverage(pending: readonly TailUpdate[]): TailCoverage {
  const eligible = pending.filter((row) => !row.acked && !row.quarantined);
  const deleteSetRows: TailUpdate[] = [];
  const structural: TailUpdate[] = [];

  for (const row of eligible) {
    if (carriesOnlyDeleteSet(row.update)) {
      deleteSetRows.push(row);
    } else {
      structural.push(row);
    }
  }

  let maxSeq = 0;
  for (const row of structural) {
    if (row.seq > maxSeq) {
      maxSeq = row.seq;
    }
  }

  return {
    maxSeq,
    covered: structural.filter((row) => row.seq <= maxSeq),
    deleteSetRows,
  };
}

/** Номера покрытых строк по возрастанию — вход точечных `UPDATE`/`DELETE`. */
export function coveredSeqs(coverage: TailCoverage): readonly number[] {
  return coverage.covered.map((row) => row.seq).sort((left, right) => left - right);
}

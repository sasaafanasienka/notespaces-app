/**
 * Покрытие tail'а на момент получения `DURABLE_STATE_VECTOR` (E3-S5, AC2; AD-34).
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
 * Что не покрывается никогда:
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

/** Снимок покрытия на момент получения DV (AC2). */
export interface TailCoverage {
  /**
   * High-water `max(seq)` среди pending на момент DV; `0` — pending не было.
   *
   * Именно это число становится `yjs_snapshot.applied_seq` после компакции
   * (AC4): оно отвечает на вопрос «до какого номера снапшот впитал tail».
   */
  readonly maxSeq: number;
  /** Покрытые строки: `seq ≤ maxSeq`, не подтверждённые и не карантинные. */
  readonly covered: readonly TailUpdate[];
}

/**
 * Считает покрытие по строкам, прочитанным на момент DV (AC2).
 *
 * Отбор явный, хотя `listPending` уже отфильтровал `acked`/`quarantined`:
 * функция обязана быть верной и для полного `readTail`, иначе «карантинные
 * строки исключены из покрытия» держалось бы на дисциплине вызывающего, а не на
 * коде. Порядок входа не важен — покрытие задаётся номерами, а не позицией.
 */
export function computeCoverage(pending: readonly TailUpdate[]): TailCoverage {
  const eligible = pending.filter((row) => !row.acked && !row.quarantined);

  let maxSeq = 0;
  for (const row of eligible) {
    if (row.seq > maxSeq) {
      maxSeq = row.seq;
    }
  }

  return {
    maxSeq,
    covered: eligible.filter((row) => row.seq <= maxSeq),
  };
}

/** Номера покрытых строк по возрастанию — вход точечных `UPDATE`/`DELETE`. */
export function coveredSeqs(coverage: TailCoverage): readonly number[] {
  return coverage.covered.map((row) => row.seq).sort((left, right) => left - right);
}

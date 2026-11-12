/**
 * Разбор и проверка `DURABLE_STATE_VECTOR` (E3-S5, AC1, AC3; AD-27, AD-34).
 *
 * DV приходит от движка байтами (payload кадра `frameType 2`) — контентный слой
 * не знает ни про сокет, ни про кадры и не импортирует движок соединений: он
 * получает ровно `Uint8Array` и решает по нему. Generation в кадре не приходит
 * вовсе, поэтому пара «байты + generation» — аргументы вызова (AC1).
 *
 * Что здесь и почему именно так:
 * - `decodeDurableStateVector` — валидация в `try/catch` вокруг
 *   `Y.decodeStateVector`. Мусорные байты (обрезанный varUint, пустой буфер) — это
 *   не «пустой DV», а неприменимый кадр: `decodeStateVector` бросает
 *   `Unexpected end of array`, и превращать это в «сервер ничего не закоммитил»
 *   значило бы принять решение по испорченным данным. Наружу отдаётся
 *   типизированный результат, а не исключение: отказ — это состояние вызова, и
 *   вызывающий (S6) получит его в результате компакции;
 * - `isCoveredByDurableStateVector` — `Y.diffUpdate(update, dv)` и проверка, что
 *   в результате нет ни одной структуры и ни одного удаления. `diffUpdate`
 *   отбрасывает всё, что покрыто state vector'ом, и оставляет только непокрытое;
 * - `countUncoveredUpdates` — счётчик для отказа `DV_DOES_NOT_COVER` (AC3):
 *   сколько строк tail'а DV не покрывает, поштучно, а не «сколько байт»;
 * - `mergeTailUpdates` — `Y.mergeUpdates` покрытых строк: одна операция вместо
 *   N, и результат не зависит от порядка входа.
 *
 * **Пустота `diffUpdate` — не `byteLength === 0`.** На закреплённом `yjs 13.6.33`
 * `Y.diffUpdate` полностью покрытого апдейта возвращает канонический пустой
 * update (`00 00`, два байта), а не пустой массив: `byteLength` у него 2. Поэтому
 * «пусто» определяется по содержимому — `Y.decodeUpdate` даёт ноль структур и
 * ноль клиентов в delete set. Это ровно тот смысл, который AC3 записывает как
 * «`diffUpdate` пуст»: в результате нет ни новых операций, ни удалений.
 *
 * Почему удаления считаются непокрытыми. `diffUpdate` всегда переносит delete set
 * апдейта, даже когда state vector покрывает все его структуры: по state vector
 * нельзя доказать, что сервер видел удаление. В этом эпике локальных удалений нет
 * (редактора нет), а для будущих апдейтов «удаление без структуры» останется
 * непокрытым до следующего DV — это цена строгости в правильную сторону:
 * лишняя строка в tail'е дешевле потерянной правки (AD-5).
 */

import * as Y from 'yjs';

/** Результат валидации DV: либо разобранный state vector, либо причина отказа. */
export type DurableStateVectorDecode =
  | { readonly valid: true; readonly stateVector: Map<number, number> }
  | { readonly valid: false; readonly detail: string };

/**
 * Разбирает и проверяет байты DV (AC1).
 *
 * Возвращает именно `Map<number, number>` (client → clock), а не сами байты:
 * вызывающему нужен факт «кадр разобран», а решение о покрытии принимает
 * `isCoveredByDurableStateVector` по тем же байтам — Yjs сравнивает state vector с
 * апдейтом только в двоичной форме. Разобранное значение остаётся в результате
 * для диагностики: «DV от клиента X до clock N» объясняет отказ без чтения
 * контента.
 */
export function decodeDurableStateVector(durableStateVector: Uint8Array): DurableStateVectorDecode {
  try {
    return { valid: true, stateVector: Y.decodeStateVector(durableStateVector) };
  } catch (error) {
    return {
      valid: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/**
 * Пуст ли update: ни структур, ни удалений (AC3).
 *
 * Канонический «пустой» update Yjs — два байта (`00 00`); сравнивать с константой
 * было бы проверкой кодировки конкретной версии, а не содержимого, поэтому
 * update разбирается: пустой результат `diffUpdate` — это ноль структур и ноль
 * клиентов delete set'а.
 */
export function isEmptyUpdate(update: Uint8Array): boolean {
  const decoded = Y.decodeUpdate(update);

  return decoded.structs.length === 0 && decoded.ds.clients.size === 0;
}

/**
 * Покрывает ли DV этот апдейт (AC3).
 *
 * `true` — в `Y.diffUpdate(update, dv)` не осталось ни одной структуры и ни
 * одного удаления, то есть сервер закоммитил всё, что несёт апдейт.
 */
export function isCoveredByDurableStateVector(
  update: Uint8Array,
  durableStateVector: Uint8Array,
): boolean {
  return isEmptyUpdate(Y.diffUpdate(update, durableStateVector));
}

/**
 * Сколько переданных апдейтов DV не покрывает (AC3).
 *
 * Считается поштучно: для каждого апдейта — свой `diffUpdate`. Вызывается только
 * на пути отказа `DV_DOES_NOT_COVER`, поэтому стоимость N разборов не попадает в
 * обычный путь компакции, а ответ «непокрытых 3 из 40» объясняет, чего именно не
 * хватило: одной строки или всего tail'а.
 */
export function countUncoveredUpdates(
  updates: readonly Uint8Array[],
  durableStateVector: Uint8Array,
): number {
  let uncovered = 0;

  for (const update of updates) {
    if (!isCoveredByDurableStateVector(update, durableStateVector)) {
      uncovered += 1;
    }
  }

  return uncovered;
}

/**
 * Сливает апдейты tail'а в один (`Y.mergeUpdates`).
 *
 * Пустой список — ошибка вызывающего, а не «пустой апдейт»: компакция без
 * покрытых строк не начинается вовсе (`ALREADY_COMPACTED`), и молча вернуть
 * пустые байты значило бы записать их в снапшот вместо контента.
 */
export function mergeTailUpdates(updates: readonly Uint8Array[]): Uint8Array {
  if (updates.length === 0) {
    throw new Error('mergeTailUpdates requires at least one update');
  }

  return Y.mergeUpdates([...updates]);
}

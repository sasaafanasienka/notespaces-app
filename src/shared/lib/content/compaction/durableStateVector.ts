/**
 * Разбор и проверка `DURABLE_STATE_VECTOR` (E3-S5, AC1, AC3; E5-S1, AC1; AD-27,
 * AD-34).
 *
 * DV приходит от движка байтами (payload кадра `frameType 2`) — контентный слой
 * не знает ни про сокет, ни про кадры и не импортирует движок соединений: он
 * получает ровно `Uint8Array` и решает по нему. Generation в кадре не приходит
 * вовсе, поэтому пара «байты + generation» — аргументы вызова (AC1).
 *
 * **Критерий расщеплён (E5-S1, поправка AD-34).** Покрытие — это два независимых
 * вопроса, и оба считаются из **одного** `Y.diffUpdate(update, dv)`
 * (`readUpdateCoverage`):
 *
 * 1. «Структуры покрыты DV» — в разнице нет ни одной структуры. Это то, что
 *    проверялось и раньше, и то, что доказывает серверный state vector:
 *    state vector — `Map<client, clock>` по структурам.
 * 2. «Delete set подтверждён» — в разнице нет ни одного клиента delete set. Этот
 *    ответ **не выполняется никогда** для апдейта, несущего удаление, и это не
 *    недоделка: `Y.diffUpdate` фильтрует по state vector только структуры, а
 *    delete set пишет безусловно (`yjs/src/utils/updates.js:467–506`), поэтому по
 *    DV нельзя доказать, что сервер видел удаление. Второго критерия в коде нет:
 *    он живёт здесь, в `readUpdateCoverage`.
 *
 * Отсюда — правило, которое держит весь эпик: компакция выполняется по
 * **первой** половине (`structuresCovered`), а delete set не выбрасывается, а
 * сохраняется отдельной pending-строкой (`compaction.ts`). Второй предикат
 * остаётся, потому что он честно называет цену: удаление не подтверждено.
 *
 * `isCoveredByDurableStateVector` — конъюнкция половин, и это её прежний смысл
 * (диагностика, тесты, «апдейт пуст»). Критерием компакции она больше не
 * является: конъюнкция по определению ложна для любой строки с delete set, и
 * именно это делало компакцию мёртвой для заметки с удалением.
 *
 * **DS-строка опознаётся по содержимому** (`carriesOnlyDeleteSet`): 0 структур
 * и непустой delete set. Отдельной колонки-флага нет и миграции нет — правило
 * одно, и это оно; на него опираются `coverage.ts` (DS-строка вне покрытия) и
 * `document/open.ts` (DS-строка не поднимает `appliedSeq`).
 *
 * **Пустота `diffUpdate` — не `byteLength === 0`.** На закреплённом `yjs 13.6.33`
 * `Y.diffUpdate` полностью покрытого апдейта возвращает канонический пустой
 * update (`00 00`, два байта), а не пустой массив: `byteLength` у него 2. Поэтому
 * «пусто» определяется по содержимому — `Y.decodeUpdate` даёт ноль структур и
 * ноль клиентов в delete set.
 */

import * as Y from 'yjs';

/** Результат валидации DV: либо разобранный state vector, либо причина отказа. */
export type DurableStateVectorDecode =
  | { readonly valid: true; readonly stateVector: Map<number, number> }
  | { readonly valid: false; readonly detail: string };

/**
 * Две половины покрытия одного апдейта (E5-S1, AC1).
 *
 * Оба поля — из одного `Y.diffUpdate(update, dv)`: второй разбор того же
 * апдейта дал бы второй ответ на тот же вопрос и вторую возможность разойтись.
 */
export interface UpdateCoverage {
  /** В разнице нет структур: сервер закоммитил всё, что апдейт добавил. */
  readonly structuresCovered: boolean;
  /**
   * В разнице нет delete set: подтверждать нечего.
   *
   * `false` для любого апдейта с удалением — при любом DV, включая
   * `Y.encodeStateVector` документа, вобравшего все правки.
   */
  readonly deleteSetCovered: boolean;
}

/**
 * Разбирает и проверяет байты DV (AC1).
 *
 * Возвращает именно `Map<number, number>` (client → clock), а не сами байты:
 * вызывающему нужен факт «кадр разобран», а решение о покрытии принимает
 * `readUpdateCoverage` по тем же байтам — Yjs сравнивает state vector с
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
 * Что апдейт несёт: число структур и число клиентов delete set.
 *
 * Один разбор — одна форма, из которой считаются все предикаты модуля. Пока
 * «пусто» проверялось отдельной конъюнкцией, любая правка критерия (например,
 * расщепление на структуры и delete set) оставляла в файле два независимых
 * ответа на один вопрос — и разойтись они могли молча.
 */
interface UpdateShape {
  readonly structures: number;
  readonly deleteSetClients: number;
}

/** Разбирает апдейт в форму: структуры и клиенты delete set (одно чтение). */
function readUpdateShape(update: Uint8Array): UpdateShape {
  const decoded = Y.decodeUpdate(update);

  return { structures: decoded.structs.length, deleteSetClients: decoded.ds.clients.size };
}

/**
 * Пуст ли update: ни структур, ни удалений (AC3).
 *
 * Канонический «пустой» update Yjs — два байта (`00 00`); сравнивать с константой
 * было бы проверкой кодировки конкретной версии, а не содержимого, поэтому
 * update разбирается в форму и пустота читается из неё. Это диагностический
 * предикат, а не критерий компакции (E5-S1: критерий — «структуры покрыты»).
 */
export function isEmptyUpdate(update: Uint8Array): boolean {
  const shape = readUpdateShape(update);

  return shape.structures === 0 && shape.deleteSetClients === 0;
}

/**
 * Две половины покрытия из одного `Y.diffUpdate` (E5-S1, AC1).
 *
 * Ни структуры, ни delete set не «исправляются» и не сглаживаются: вопрос
 * «сервер это закоммитил?» задаётся ровно один раз, и ответ раскладывается на
 * две независимые половины.
 */
export function readUpdateCoverage(
  update: Uint8Array,
  durableStateVector: Uint8Array,
): UpdateCoverage {
  const shape = readUpdateShape(Y.diffUpdate(update, durableStateVector));

  return {
    structuresCovered: shape.structures === 0,
    deleteSetCovered: shape.deleteSetClients === 0,
  };
}

/**
 * Покрывает ли DV этот апдейт **целиком** (AC3, E3H-S5 AC1).
 *
 * Конъюнкция половин: `true` — в `Y.diffUpdate(update, dv)` не осталось ни одной
 * структуры и ни одного удаления. Для строки с удалением это `false` при любом
 * DV — и это правильный ответ на вопрос «подтверждено ли удаление», а не причина
 * отказаться от компакции (её решает `structuresCovered`).
 */
export function isCoveredByDurableStateVector(
  update: Uint8Array,
  durableStateVector: Uint8Array,
): boolean {
  const coverage = readUpdateCoverage(update, durableStateVector);

  return coverage.structuresCovered && coverage.deleteSetCovered;
}

/**
 * Апдейт состоит только из delete set: 0 структур, непустой delete set (AC8).
 *
 * Единственное правило опознания DS-строки в коде (E5-S1, FR3). Читается только
 * содержимое `update` — никаких колонок, флагов и видов строки: `yjs_updates`
 * остаётся таблицей из шести колонок.
 *
 * Имя намеренно начинается не с префикса `is`, а с глагола: скан AC8 ищет в
 * `tail/` и `compaction/` признаки вида «is…delete…set» (snake_case и camelCase,
 * включая `…_flag`) и обязан ничего не найти — иначе признак строки завели бы
 * колонкой.
 */
export function carriesOnlyDeleteSet(update: Uint8Array): boolean {
  const shape = readUpdateShape(update);

  return shape.structures === 0 && shape.deleteSetClients > 0;
}

/**
 * Сколько элементов delete set несёт апдейт — число для отчёта и диагностики.
 *
 * Считаются элементы (удалённые диапазоны), а не клиенты: «сколько удалений
 * лежит в DS-строке» — это ответ на вопрос о цене строки, а «сколько клиентов»
 * говорит только о том, сколько устройств удаляло.
 */
export function countDeleteSetItems(update: Uint8Array): number {
  const decoded = Y.decodeUpdate(update);
  let items = 0;

  for (const ranges of decoded.ds.clients.values()) {
    items += ranges.length;
  }

  return items;
}

/**
 * Остаток `Y.diffUpdate(update, dv)`, если он состоит только из delete set (AC2).
 *
 * `null` — остатка нет (в разнице ни структур, ни удалений) или он не является
 * delete set. Непустые **структуры** в остатке — ошибка вызывающего: он обязан
 * был отказать `DV_DOES_NOT_COVER` до этой функции, и молча вернуть апдейт со
 * структурами значило бы записать в DS-строку контент.
 */
export function extractDeleteSetRemainder(
  update: Uint8Array,
  durableStateVector: Uint8Array,
): Uint8Array | null {
  const diff = Y.diffUpdate(update, durableStateVector);
  const shape = readUpdateShape(diff);

  if (shape.structures > 0) {
    throw new Error('delete set remainder must not contain structs');
  }

  if (shape.deleteSetClients === 0) {
    return null;
  }

  return diff;
}

/**
 * Сколько переданных апдейтов DV не покрывает **по структурам** (AC3).
 *
 * Именно по структурам: delete set не покрывается никогда, и считать его здесь
 * значило бы отвечать «непокрытых 100 из 100» на вопрос, на который ответ уже
 * дан расщеплением критерия. Считается поштучно: для каждого апдейта — свой
 * `diffUpdate`. Вызывается только на пути отказа, поэтому стоимость N разборов
 * не попадает в обычный путь компакции.
 */
export function countUncoveredUpdates(
  updates: readonly Uint8Array[],
  durableStateVector: Uint8Array,
): number {
  let uncovered = 0;

  for (const update of updates) {
    if (!readUpdateCoverage(update, durableStateVector).structuresCovered) {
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

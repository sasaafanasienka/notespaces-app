/**
 * Батч отправки (AC6, AD-30, AD-31; E7-S3 — по ветке).
 *
 * Три правила, каждое из которых проверяется отдельно:
 * 1. **Не более 50.** Контракт 1.1.0 допускает 100 (`maxItems: 100`), спина
 *    называет 50 — берётся меньшее, потому что 50 команд в одном запросе на
 *    ограниченной эксплуатации (AD-23) дешевле по таймауту и повтору. Число
 *    живёт константой здесь, а не литералом у потребителя (NFR5).
 * 2. **Порядок — `rowid` вставки.** Команды одной сущности уходят в порядке
 *    постановки, а удаление середины очереди не переупорядочивает оставшиеся:
 *    rowid стабилен, в отличие от позиции в списке (AC4, AC6).
 * 3. **Не более одной команды на ветку и ни одной у ветки с `PARKED`**
 *    (AD-31, E7-S3 AC5). Ветка — пара «объявленный вид ветки» (AD-49) плюс
 *    `entity_id`, а не сырое совпадение идентификаторов: у заметки и occurrence
 *    разные ветки, и смешивать их по строке нельзя. Отправлять две команды одной
 *    ветки в одном батче значило бы решить за сервер, каким будет исход первой.
 *
 * Функция чистая по отношению к базе: здесь только `SELECT`. Перевод в
 * `IN_FLIGHT` — отдельный шаг `markInFlight`, который инкрементирует `attempts` в
 * одной транзакции (AC6). Разделение важно: выборка батча не должна оставлять
 * строки в полёте, если запрос не состоялся, — иначе после сетевой ошибки все
 * выбранные команды ждали бы рестарта.
 *
 * Почему две выборки, а не `CASE` в SQL. Ветка объявлена в `types.ts`
 * (`COMMAND_BRANCHES`) — единственном месте; SQL получает готовые списки типов
 * ветки, а не второй словарь «тип → ветка». Ветки всего две, поэтому запросов
 * тоже два: каждый отбирает первую `PENDING`-команду своей ветки по каждой
 * сущности и не отдаёт ничего, если у этой ветки есть `PARKED`.
 */

import type { SqlDriver } from '../../storage';
import { OUTBOX_COLUMNS, toOutboxCommand, type OutboxRow } from './repository';
import { placeholders } from './sql';
import {
  COMMAND_BRANCH_VALUES,
  commandTypesInBranch,
  OUTBOX_STATE,
  type OutboxBatch,
} from './types';

/**
 * Потолок батча push, команд (AD-30: «батч — не более 50»).
 *
 * Контракт разрешает 100; спина ограничивает 50, и клиент берёт меньшее.
 */
export const SYNC_PUSH_BATCH_LIMIT = 50;

/** Строка батча: колонки очереди плюс `rowid` — единственный порядок (AD-29). */
interface BatchRow extends OutboxRow {
  readonly rowid: number;
}

/**
 * Выборка одной ветки: первая `PENDING`-команда каждой сущности, без сущностей
 * с `PARKED` этой же ветки, по `rowid`.
 *
 * Вложенный `NOT EXISTS` — а не соединение: команда исключается по факту
 * существования паркованной строки её ветки, без дублей строк батча. Внутренний
 * `MIN(rowid)` выбирает первую команду ветки, а не «любую»: порядок отправки —
 * порядок постановки.
 */
function selectBatchSql(typeCount: number): string {
  const types = placeholders(typeCount);

  return `
SELECT rowid, ${OUTBOX_COLUMNS}
FROM outbox o
WHERE o.state = ?
  AND o.type IN (${types})
  AND o.rowid = (
    SELECT MIN(first.rowid) FROM outbox first
    WHERE first.state = ? AND first.entity_id = o.entity_id AND first.type IN (${types})
  )
  AND NOT EXISTS (
    SELECT 1 FROM outbox parked
    WHERE parked.state = ? AND parked.entity_id = o.entity_id AND parked.type IN (${types})
  )
ORDER BY o.rowid ASC
LIMIT ?
`;
}

/**
 * Отдаёт не более `limit` команд в порядке постановки (AC6).
 *
 * `limit` по умолчанию — `SYNC_PUSH_BATCH_LIMIT`, и больше него не отдаётся даже
 * при явно большем аргументе: «не более 50» — инвариант, а не пожелание
 * вызывающего. Пустая очередь даёт пустой батч, а не ошибку.
 */
export async function nextBatch(
  driver: SqlDriver,
  limit: number = SYNC_PUSH_BATCH_LIMIT,
): Promise<OutboxBatch> {
  const bounded = Math.min(Math.max(Math.trunc(limit), 0), SYNC_PUSH_BATCH_LIMIT);

  if (bounded === 0) {
    return { commands: [] };
  }

  const selected: BatchRow[] = [];

  for (const branch of COMMAND_BRANCH_VALUES) {
    const types = commandTypesInBranch(branch);
    const rows = await driver.getAll<BatchRow>(selectBatchSql(types.length), [
      OUTBOX_STATE.pending,
      ...types,
      OUTBOX_STATE.pending,
      ...types,
      OUTBOX_STATE.parked,
      ...types,
      bounded,
    ]);

    selected.push(...rows);
  }

  selected.sort((left, right) => left.rowid - right.rowid);

  return {
    commands: selected.slice(0, bounded).map((row) => toOutboxCommand(row)),
  };
}

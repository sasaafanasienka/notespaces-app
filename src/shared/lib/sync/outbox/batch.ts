/**
 * Батч отправки (AC6, AD-30, AD-31).
 *
 * Три правила, каждое из которых проверяется отдельно:
 * 1. **Не более 50.** Контракт 1.1.0 допускает 100 (`maxItems: 100`), спина
 *    называет 50 — берётся меньшее, потому что 50 команд в одном запросе на
 *    ограниченной эксплуатации (AD-23) дешевле по таймауту и повтору. Число
 *    живёт константой здесь, а не литералом у потребителя (NFR5).
 * 2. **Порядок — `rowid` вставки.** Команды одной сущности уходят в порядке
 *    постановки, а удаление середины очереди не переупорядочивает оставшиеся:
 *    rowid стабилен, в отличие от позиции в списке (AC4, AC6).
 * 3. **Сущность с `PARKED` не отдаёт ни одной команды** (AD-31). Не только
 *    паркованная строка: любая команда той же сущности ждёт резолюции, иначе
 *    следующая команда уехала бы с устаревшей `baseVersion` и перезаписала чужое
 *    решение.
 *
 * Функция чистая по отношению к базе: здесь только `SELECT`. Перевод в
 * `IN_FLIGHT` — отдельный шаг `markInFlight`, который инкрементирует `attempts` в
 * одной транзакции (AC6). Разделение важно: выборка батча не должна оставлять
 * строки в полёте, если запрос не состоялся, — иначе после сетевой ошибки все
 * выбранные команды ждали бы рестарта.
 */

import type { SqlDriver } from '../../storage';
import { OUTBOX_COLUMNS, toOutboxCommand, type OutboxRow } from './repository';
import { OUTBOX_STATE, type OutboxBatch } from './types';

/**
 * Потолок батча push, команд (AD-30: «батч — не более 50»).
 *
 * Контракт разрешает 100; спина ограничивает 50, и клиент берёт меньшее.
 */
export const SYNC_PUSH_BATCH_LIMIT = 50;

/**
 * Выборка батча: только `PENDING`, без сущностей с `PARKED`, по `rowid`.
 *
 * Вложенный `NOT EXISTS` — а не соединение: команда исключается по факту
 * существования паркованной строки у её сущности, без дублей строк батча.
 */
const SELECT_BATCH_SQL = `
SELECT ${OUTBOX_COLUMNS}
FROM outbox o
WHERE o.state = ?
  AND NOT EXISTS (
    SELECT 1 FROM outbox parked
    WHERE parked.entity_id = o.entity_id AND parked.state = ?
  )
ORDER BY o.rowid ASC
LIMIT ?
`;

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

  const rows = await driver.getAll<OutboxRow>(SELECT_BATCH_SQL, [
    OUTBOX_STATE.pending,
    OUTBOX_STATE.parked,
    bounded,
  ]);

  return { commands: rows.map((row) => toOutboxCommand(row)) };
}

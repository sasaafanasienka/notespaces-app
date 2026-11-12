/**
 * Репозиторий durable tail'а: `yjs_updates` (E3-S4, AC2; AD-5, AD-25, AD-34).
 *
 * Что здесь есть и почему именно это:
 * - `appendUpdate` — единственный способ получить `seq`. Максимум и вставка
 *   живут в одной эксклюзивной транзакции, поэтому `Promise.all` из двадцати
 *   вызовов даёт 1..20 без дублей и дыр: драйвер сериализует эксклюзивные
 *   транзакции своим `writerQueue` (AD-25), и второй `BEGIN IMMEDIATE` ждёт, а не
 *   влезает внутрь первого. `seq` монотонен через компакцию: нижняя граница —
 *   `yjs_snapshot.applied_seq` (E3-S5), поэтому удаление всех подтверждённых
 *   строк не возвращает нумерацию к 1;
 * - `readTail` — строки по возрастанию `seq` начиная с `afterSeq`. Порядок задаёт
 *   БД, а не порядок вставки: `seq = 3`, вставленный раньше `seq = 1`, всё равно
 *   читается последним;
 * - `listPending` — только `acked = 0 AND quarantined = 0`: это ровно то
 *   множество, которое S5 имеет право компактить и которое S6 может отправлять;
 * - `markAcked`/`deleteAcked` — подтверждение и удаление подтверждённого.
 *   `deleteAcked` не удалит строку, которую забыли подтвердить, и не удалит
 *   карантинную, даже если её `seq` попал в список: карантин — материал для
 *   решения пользователя (AD-35), а не мусор. `...InTransaction` — те же
 *   операции в уже открытой транзакции вызывающего: компакция (E3-S5) обязана
 *   выполнить подтверждение, снапшот, `applied_seq` и удаление атомарно, а не
 *   четырьмя независимыми коммитами (AD-25);
 * - `quarantine` — помечает строки `quarantined = 1` и возвращает причину.
 *   Причина не колонка: она нужна вызывающему и диагностике, но не меняет
 *   жизненный цикл строки (AC5);
 * - `readQuarantined` — строки карантина по `seq` для диагностики и решения.
 *
 * Чего здесь нет: вложенных транзакций и неэксклюзивной транзакции (AC2, AC8).
 * Каждая пишущая функция, открывающая транзакцию сама, — ровно одна
 * `withExclusiveTransaction`; читающие функции транзакций не открывают вовсе, а
 * `...InTransaction`-варианты живут внутри транзакции вызывающего и своей не
 * открывают (иначе получился бы вложенный `BEGIN`, запрещённый AD-25).
 */

import type { SqlDriver } from '../../storage';
import { NEXT_SEQ_SQL, nextSequence } from './sequence';
import type {
  AppendUpdateInput,
  QuarantineTailInput,
  ReadTailInput,
  TailQuarantineReason,
  TailScope,
  TailSeqScope,
  TailUpdate,
} from './types';

/** Колонки tail'а в порядке миграции v3. */
export const TAIL_COLUMNS =
  'note_id, generation, seq, "update", acked, quarantined' as const;

const SELECT_TAIL_SQL = `
SELECT ${TAIL_COLUMNS}
FROM yjs_updates
WHERE note_id = ? AND generation = ? AND seq > ?
ORDER BY seq ASC
`;

const SELECT_PENDING_SQL = `
SELECT ${TAIL_COLUMNS}
FROM yjs_updates
WHERE note_id = ? AND generation = ? AND acked = 0 AND quarantined = 0
ORDER BY seq ASC
`;

const SELECT_QUARANTINED_SQL = `
SELECT ${TAIL_COLUMNS}
FROM yjs_updates
WHERE note_id = ? AND generation = ? AND quarantined = 1
ORDER BY seq ASC
`;

const INSERT_UPDATE_SQL = `
INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined)
VALUES (?, ?, ?, ?, 0, ?)
`;

interface TailRow {
  readonly note_id: string;
  readonly generation: number;
  readonly seq: number;
  readonly update: unknown;
  readonly acked: number;
  readonly quarantined: number;
}

/**
 * Приводит значение колонки `update` к байтам.
 *
 * `node:sqlite` и `expo-sqlite` отдают `Uint8Array`, но драйвер обещает только
 * «BLOB». Строка в этой колонке — испорченная строка (base64/текст), а не «почти
 * байты»: контент обязан лежать BLOB'ом (AC1).
 */
export function toTailUpdateBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }

  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }

  throw new Error('yjs_updates.update is not a BLOB');
}

function toTailUpdate(row: TailRow): TailUpdate {
  return {
    noteId: row.note_id,
    generation: row.generation,
    seq: row.seq,
    update: toTailUpdateBytes(row.update),
    acked: row.acked !== 0,
    quarantined: row.quarantined !== 0,
  };
}

/**
 * Проверяет и дедуплицирует `seq` перед точечным запросом.
 *
 * Дедупликация не косметика: `IN (?, ?)` с одним и тем же номером — законный
 * SQL, но список из вызывающего кода с дублями означал бы, что `seq` собирали
 * дважды. Битое число (`NaN`, `0`, дробь) — ошибка вызывающего, а не «ничего не
 * нашлось».
 */
function normalizeSeqs(seqs: readonly number[]): readonly number[] {
  const unique = [...new Set(seqs)];

  for (const seq of unique) {
    if (!Number.isInteger(seq) || seq <= 0) {
      throw new Error(`Unexpected yjs_updates seq value: ${String(seq)}`);
    }
  }

  return unique;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ');
}

/**
 * Вставляет апдейт и возвращает его `seq` (AC2).
 *
 * Порядок внутри транзакции обязателен: `max(seq)` tail'а **и** `applied_seq`
 * снапшота читаются и INSERT выполняется между одним `BEGIN IMMEDIATE` и одним
 * `COMMIT`. Вынести чтение наружу значило бы разрешить двум параллельным вызовам
 * увидеть один и тот же максимум и получить дубль `seq` — то есть потерять правку
 * при `ON CONFLICT`. Оба числа нужны потому, что компакция S5 удаляет
 * подтверждённые строки: после удаления всех строк `max(seq)` пуст, а
 * `applied_seq` снапшота остаётся нижней границей нумерации (см. `sequence.ts`).
 */
export async function appendUpdate(
  driver: SqlDriver,
  input: AppendUpdateInput,
): Promise<number> {
  return driver.withExclusiveTransaction(async (tx) => {
    const rows = await tx.getAll<{ max_seq: number | null; applied_seq: number | null }>(
      NEXT_SEQ_SQL,
      [input.noteId, input.generation, input.noteId, input.generation],
    );
    const seq = nextSequence(
      Number(rows[0]?.max_seq ?? 0),
      Number(rows[0]?.applied_seq ?? 0),
    );

    await tx.run(INSERT_UPDATE_SQL, [
      input.noteId,
      input.generation,
      seq,
      input.update,
      input.quarantined === true ? 1 : 0,
    ]);

    return seq;
  });
}

/** Строки tail'а по возрастанию `seq`; `afterSeq` по умолчанию 0 (AC2). */
export async function readTail(
  driver: SqlDriver,
  input: ReadTailInput,
): Promise<readonly TailUpdate[]> {
  const rows = await driver.getAll<TailRow>(SELECT_TAIL_SQL, [
    input.noteId,
    input.generation,
    input.afterSeq ?? 0,
  ]);

  return rows.map(toTailUpdate);
}

/** Неотправленные и некарантинные строки — вход компакции S5 (AC2, AD-34). */
export async function listPending(
  driver: SqlDriver,
  scope: TailScope,
): Promise<readonly TailUpdate[]> {
  const rows = await driver.getAll<TailRow>(SELECT_PENDING_SQL, [
    scope.noteId,
    scope.generation,
  ]);

  return rows.map(toTailUpdate);
}

/** Карантинные строки пары — материал для решения пользователя (AC5, AD-35). */
export async function readQuarantinedUpdates(
  driver: SqlDriver,
  scope: TailScope,
): Promise<readonly TailUpdate[]> {
  const rows = await driver.getAll<TailRow>(SELECT_QUARANTINED_SQL, [
    scope.noteId,
    scope.generation,
  ]);

  return rows.map(toTailUpdate);
}

/**
 * Ставит `acked = 1` перечисленным строкам (AC2).
 *
 * Подтверждение приходит из DV/сервера (S5), поэтому функция не проверяет
 * `quarantined`: карантинная строка и так не попадёт в `listPending`, а
 * «подтвердить карантин» не значит «применить его».
 */
export async function markAcked(driver: SqlDriver, input: TailSeqScope): Promise<void> {
  await driver.withExclusiveTransaction(async (tx) => markAckedInTransaction(tx, input));
}

/**
 * Подтверждение в уже открытой транзакции вызывающего (E3-S5, AC4).
 *
 * Нужно компакции: `acked = 1` — первый шаг её единственной транзакции, и
 * открывать здесь свою значило бы либо вложенную транзакцию (запрещено, AD-25),
 * либо второй коммит, после которого падение оставило бы строки подтверждёнными
 * без снапшота — то есть потерянными.
 */
export async function markAckedInTransaction(
  tx: SqlDriver,
  input: TailSeqScope,
): Promise<void> {
  const seqs = normalizeSeqs(input.seqs);

  if (seqs.length === 0) {
    return;
  }

  await tx.run(
    `UPDATE yjs_updates SET acked = 1
     WHERE note_id = ? AND generation = ? AND seq IN (${placeholders(seqs.length)})`,
    [input.noteId, input.generation, ...seqs],
  );
}

/**
 * Помечает строки карантинными и возвращает причину (AC2, AC5).
 *
 * Причина — не колонка: у строки один флаг, а причин три, и хранить последнюю
 * значило бы обещать больше, чем таблица знает (AC1 фиксирует состав колонок).
 * Вызывающий получает её тем же вызовом и передаёт в диагностику.
 */
export async function quarantine(
  driver: SqlDriver,
  input: QuarantineTailInput,
): Promise<TailQuarantineReason> {
  const seqs = normalizeSeqs(input.seqs);

  if (seqs.length === 0) {
    return input.reason;
  }

  await driver.withExclusiveTransaction(async (tx) => {
    await tx.run(
      `UPDATE yjs_updates SET quarantined = 1
       WHERE note_id = ? AND generation = ? AND seq IN (${placeholders(seqs.length)})`,
      [input.noteId, input.generation, ...seqs],
    );
  });

  return input.reason;
}

/**
 * Удаляет только покрытые и подтверждённые строки (AC2).
 *
 * Условия `acked = 1 AND quarantined = 0` — часть запроса, а не проверка
 * вызывающего: удаление неотправленной правки было бы потерей данных (AD-5), а
 * удаление карантина — уничтожением материала для решения (AD-35). «Покрытые»
 * (`seq <= applied_seq` снапшота) вычисляет S5 и передаёт списком: репозиторий
 * не знает про снапшот.
 */
export async function deleteAcked(driver: SqlDriver, input: TailSeqScope): Promise<void> {
  await driver.withExclusiveTransaction(async (tx) => deleteAckedInTransaction(tx, input));
}

/**
 * Удаление подтверждённого в уже открытой транзакции вызывающего (E3-S5, AC4).
 *
 * Четвёртый шаг компакции: удаление идёт после снапшота и `applied_seq` и в той
 * же транзакции, поэтому «строки удалены» и «байты в снапшоте» коммитятся
 * вместе. Условия те же, что у `deleteAcked`: не удалить неотправленное и
 * карантинное даже при `seq` в списке.
 */
export async function deleteAckedInTransaction(
  tx: SqlDriver,
  input: TailSeqScope,
): Promise<void> {
  const seqs = normalizeSeqs(input.seqs);

  if (seqs.length === 0) {
    return;
  }

  await tx.run(
    `DELETE FROM yjs_updates
     WHERE note_id = ? AND generation = ? AND acked = 1 AND quarantined = 0
       AND seq IN (${placeholders(seqs.length)})`,
    [input.noteId, input.generation, ...seqs],
  );
}

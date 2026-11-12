/**
 * Компакция tail'а по `DURABLE_STATE_VECTOR` (E3-S5, AC1–AC8; AD-5, AD-25,
 * AD-27, AD-34, AD-35, AD-55).
 *
 * Смысл в одном предложении: «подтверждено сервером» становится «сохранено в
 * снапшоте» — и только здесь, и только тогда, когда сервер прислал DV.
 *
 * Порядок и границы, которые нельзя переставить местами:
 *
 * 1. **DV не принимается без generation.** В кадре `DURABLE_STATE_VECTOR`
 *    generation нет (AD-35), её передаёт вызывающий вместе с байтами, и она
 *    сравнивается с `notes.note_generation`. Несовпадение — типизированный отказ
 *    `GENERATION_MISMATCH` без единой записи: DV от старой generation покрывает не
 *    те апдейты, и «применить, если похоже» значило бы выбросить правку.
 * 2. **Покрытие — снимок на момент получения DV.** `listPending` читается до
 *    транзакции, high-water `maxSeq` фиксируется здесь же, и покрыто ровно
 *    `seq ≤ maxSeq` (AC2). Строка, вставленная после этого чтения, получает
 *    `maxSeq + 1` (нумерация монотонна, см. `sequence.ts`) и не попадает ни в
 *    `acked`, ни в удаление — даже если она «про тот же документ».
 * 3. **Полнота покрытия доказывается, а не предполагается.** `Y.mergeUpdates`
 *    покрытых строк и `Y.diffUpdate(merged, dv)`: если в разнице осталась хоть
 *    одна структура или удаление — `DV_DOES_NOT_COVER`, и тогда нет ни `acked`,
 *    ни снапшота, ни удаления (AC3). Счётчик непокрытых строк уходит в результат.
 * 4. **Всё остальное — одна эксклюзивная транзакция в строгом порядке** (AC4,
 *    AD-25): `acked = 1` → `state` снапшота → `applied_seq`/`last_used_at` →
 *    удаление покрытых и подтверждённых → учёт бюджета (AD-55). Падение на любом
 *    шаге откатывает всё: состояние «до» остаётся состоянием «до».
 *
 * Чего здесь нет и почему:
 * - **таймера**. Компакция не «по возрасту», не по расписанию и не по факту
 *   отправки (AC5): единственный вход — DV. Ни периодических, ни отложенных
 *   таймеров в модуле нет (grep-AC), и тест прокручивает виртуальные часы на
 *   10 минут, чтобы это доказать;
 * - **колонки `sent`**. «Отправлено» не основание: кадр мог уйти и потеряться,
 *   а `send` вернуть успех — сервер всё равно ничего не закоммитил (AD-5).
 *   Единственное доказательство — DV, поэтому в схеме нет `sent`, а в коде нет
 *   ветки «если отправлено — подтвердить»;
 * - **импорта движка соединений** (AD-27): движок отдаёт байты DV и не решает,
 *   что с ними делать. Контентный слой не открывает соединений и не знает, как
 *   называется кадр, из которого пришли байты.
 *
 * `applied_seq` никогда не уменьшается: он поднимается `MAX(applied_seq, ?)` в
 * SQL, а `maxSeq ≤ applied_seq` — это `ALREADY_COMPACTED`, а не «запишем меньше».
 * Иначе повторный или устаревший DV откатил бы границу покрытия и следующая
 * строка выглядела бы уже впитанной снапшотом.
 */

import * as Y from 'yjs';

import { openAppDatabase, type Db, type SqlDriver } from '../../storage';
import {
  enforceContentBudgetInTransaction,
  type ContentBudgetOptions,
  type EvictionOutcome,
} from '../budget/eviction';
import {
  markSnapshotAppliedInTransaction,
  readSnapshot,
  writeSnapshotStateInTransaction,
} from '../snapshot/snapshotRepository';
import {
  deleteAckedInTransaction,
  listPending,
  markAckedInTransaction,
} from '../tail/tailRepository';
import { computeCoverage, coveredSeqs } from './coverage';
import {
  countUncoveredUpdates,
  decodeDurableStateVector,
  isCoveredByDurableStateVector,
  mergeTailUpdates,
} from './durableStateVector';

/**
 * Текущая generation заметки из проекции (AC1).
 *
 * Запрос повторяет тот, что уже есть на пути входящего апдейта (S4): сравнение
 * generation — одно правило контентного слоя, и оба входа (апдейт и DV)
 * спрашивают одно и то же у одной таблицы.
 */
const SELECT_NOTE_GENERATION_SQL = 'SELECT note_generation FROM notes WHERE id = ?';

/** `applied_seq` снапшота: нижняя граница покрытия и «пол» нумерации (AC6). */
const SELECT_APPLIED_SEQ_SQL =
  'SELECT applied_seq FROM yjs_snapshot WHERE note_id = ? AND generation = ?';

/** Байты снапшота после бюджетного шага — то, что реально осталось (AC9). */
const SELECT_SNAPSHOT_BYTES_SQL = `
SELECT COALESCE(length(state), 0) AS bytes
FROM yjs_snapshot
WHERE note_id = ? AND generation = ?
`;

/** Байты tail'а пары до/после удаления покрытых строк (AC9). */
const SUM_TAIL_BYTES_SQL = `
SELECT COALESCE(SUM(length("update")), 0) AS bytes
FROM yjs_updates
WHERE note_id = ? AND generation = ?
`;

/**
 * Сколько строк действительно удалит шаг 4 (AC9).
 *
 * Считается запросом с теми же условиями, что у `DELETE`, а не как
 * `covered.length`: удаление защищено `acked = 1 AND quarantined = 0`, и отчёт
 * «удалено столько, сколько насчитали» врал бы, если строка успела уйти или
 * попасть в карантин между чтением и записью.
 */
const COUNT_DELETABLE_SQL = (seqCount: number): string => `
SELECT COUNT(*) AS total
FROM yjs_updates
WHERE note_id = ? AND generation = ? AND acked = 1 AND quarantined = 0
  AND seq IN (${Array.from({ length: seqCount }, () => '?').join(', ')})
`;

/** Почему компакция выполнилась или не выполнилась (AC1–AC6). */
export type CompactionReason =
  /** Покрытые апдейты перенесены в снапшот, `applied_seq` поднят (AC4). */
  | 'COMPACTED'
  /** DV пришёл с generation, отличной от `notes.note_generation` (AC1). */
  | 'GENERATION_MISMATCH'
  /** Делать нечего: нет pending или `maxSeq ≤ applied_seq` (AC6). */
  | 'ALREADY_COMPACTED'
  /** DV не покрывает покрытые строки: ни `acked`, ни снапшота, ни удаления (AC3). */
  | 'DV_DOES_NOT_COVER'
  /** Байты DV не разбираются: это отказ, а не «сервер ничего не закоммитил» (AC1). */
  | 'INVALID_DURABLE_STATE_VECTOR';

/**
 * Результат одного вызова компакции (AC1–AC9).
 *
 * Плоский объект, как `EvictionOutcome` (E2-S6): его читают диагностика,
 * замеры и тесты, и во всех трёх местах полезно видеть числа сразу — даже у
 * отказа, где числа нули, потому что база не читалась.
 *
 * `uncoveredUpdates` — не «сколько строк осталось» (это `coveredUpdates`),
 * а ответ на вопрос AC3: сколько строк tail'а DV не покрыл. На успешном пути
 * он 0 по построению.
 */
export interface CompactionResult {
  readonly compacted: boolean;
  readonly reason: CompactionReason;
  /** Generation, с которой пришёл DV (эхо аргумента, для трассы и логов). */
  readonly generation: number;
  /** High-water `max(seq)` покрытых строк; `0` — pending не было. */
  readonly maxSeq: number;
  /**
   * Сколько строк покрытие считает покрытыми: на пути `COMPACTED` — подтверждено
   * (и, если дошло до шага 4, удалено), на пути `ALREADY_COMPACTED` — сколько
   * было бы покрыто, если бы работу не остановила граница `applied_seq`.
   */
  readonly coveredUpdates: number;
  /** Сколько строк DV не покрывает (AC3); на успешном пути — 0. */
  readonly uncoveredUpdates: number;
  /** Сколько строк реально удалено на шаге 4 (AC9). */
  readonly deletedRows: number;
  /** `applied_seq` до шага 3 — чтобы видеть, поднимался ли он (AC6). */
  readonly appliedSeqBefore: number;
  /** `applied_seq` после шага 3; никогда не меньше `appliedSeqBefore`. */
  readonly appliedSeqAfter: number;
  /** Байты `yjs_updates` пары до удаления покрытых строк (AC9). */
  readonly tailBytesBefore: number;
  /** Байты `yjs_updates` пары после удаления покрытых строк (AC9). */
  readonly tailBytesAfter: number;
  /** `length(state)` до слияния (AC9). */
  readonly snapshotBytesBefore: number;
  /** `length(state)` после слияния и бюджетного шага (AC9). */
  readonly snapshotBytesAfter: number;
  /** Длительность вызова, мс (AC9). */
  readonly durationMs: number;
  /** Итог бюджетного шага (AC8); `null` — компакция не выполнялась. */
  readonly eviction: EvictionOutcome | null;
}

/** Вход компакции (AC1, AC2). */
export interface CompactWithDurableStateVectorInput {
  readonly noteId: string;
  /**
   * Generation, переданная вместе с байтами DV (в кадре её нет, AD-35). Сравнивается
   * с `notes.note_generation`; при несовпадении компакция не выполняется.
   */
  readonly generation: number;
  /** Payload кадра `DURABLE_STATE_VECTOR`: байты `Y.encodeStateVector(serverDoc)`. */
  readonly durableStateVector: Uint8Array;
  /** «Сейчас» для `last_used_at` и порога LRU; по умолчанию `Date.now()`. */
  readonly now?: number;
}

/** Зависимости компакции: всё, что тесту нужно подменить. */
export interface CompactWithDurableStateVectorOptions {
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
  /**
   * Настройки бюджетного шага (E2-S6, AD-55): предел, guard'ы, часы.
   *
   * Передаются в `enforceContentBudgetInTransaction` как есть; `now` вызова
   * используется по умолчанию. Отдельный вход, а не «свой бюджет у компакции»:
   * бюджет устройства — одно значение из конфига, и второй политики вытеснения
   * быть не должно (AD-55).
   */
  readonly budget?: ContentBudgetOptions;
}

/** Отказ: компакция не выполнялась, чисел нет, база не менялась. */
function refusal(
  reason: CompactionReason,
  generation: number,
  patch: Partial<CompactionResult> = {},
): CompactionResult {
  return {
    compacted: false,
    reason,
    generation,
    maxSeq: 0,
    coveredUpdates: 0,
    uncoveredUpdates: 0,
    deletedRows: 0,
    appliedSeqBefore: 0,
    appliedSeqAfter: 0,
    tailBytesBefore: 0,
    tailBytesAfter: 0,
    snapshotBytesBefore: 0,
    snapshotBytesAfter: 0,
    durationMs: 0,
    eviction: null,
    ...patch,
  };
}

/**
 * Вливает покрытые апдейты в сохранённый снапшот (AC4, шаг 2).
 *
 * `Y.applyUpdate` к документу, собранному из `snapshot.state`, а затем
 * `Y.encodeStateAsUpdate` — это и есть «снапшот = старый снапшот + покрытые
 * апдейты»: Yjs сам разрешает порядок и дубликаты, а результат не зависит от
 * того, в каком порядке строки лежали в tail'е. `clientID` документа случайный
 * (AD-43): клиент не вправе притворяться, что снапшот собран сервером.
 *
 * Документ уничтожается в `finally`: это байты на диске, а не состояние экрана.
 */
function mergeIntoSnapshotState(snapshotState: Uint8Array, mergedUpdates: Uint8Array): Uint8Array {
  const doc = new Y.Doc();

  try {
    Y.applyUpdate(doc, snapshotState);
    Y.applyUpdate(doc, mergedUpdates);

    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/** `COALESCE(SUM(length(update)), 0)` пары: 0 для пустого tail'а (AC9). */
async function tailBytes(
  driver: SqlDriver,
  noteId: string,
  generation: number,
): Promise<number> {
  const rows = await driver.getAll<{ bytes: number | null }>(SUM_TAIL_BYTES_SQL, [
    noteId,
    generation,
  ]);

  return Number(rows[0]?.bytes ?? 0);
}

/** `length(state)` строки снапшота; 0 — строки нет (AC9). */
async function snapshotBytes(
  driver: SqlDriver,
  noteId: string,
  generation: number,
): Promise<number> {
  const rows = await driver.getAll<{ bytes: number | null }>(SELECT_SNAPSHOT_BYTES_SQL, [
    noteId,
    generation,
  ]);

  return Number(rows[0]?.bytes ?? 0);
}

/** `applied_seq` строки снапшота; 0 — строки нет (AC6). */
async function appliedSeqOf(
  driver: SqlDriver,
  noteId: string,
  generation: number,
): Promise<number> {
  const rows = await driver.getAll<{ applied_seq: number }>(SELECT_APPLIED_SEQ_SQL, [
    noteId,
    generation,
  ]);

  return Number(rows[0]?.applied_seq ?? 0);
}

/** Сколько строк удалит шаг 4 при текущем состоянии базы (AC9). */
async function countDeletable(
  tx: SqlDriver,
  scope: { readonly noteId: string; readonly generation: number },
  seqs: readonly number[],
): Promise<number> {
  if (seqs.length === 0) {
    return 0;
  }

  const rows = await tx.getAll<{ total: number }>(COUNT_DELETABLE_SQL(seqs.length), [
    scope.noteId,
    scope.generation,
    ...seqs,
  ]);

  return Number(rows[0]?.total ?? 0);
}

/**
 * Компакция по durable state vector (E3-S5).
 *
 * Возвращает результат, а не бросает на «нормальных» отказах: несовпадение
 * generation, отсутствие работы, неполное покрытие и нечитаемый DV — это
 * состояния вызова, а не сбои. Исключение остаётся для настоящих поломок (база,
 * нечитаемый снапшот), и в этом случае транзакция откатывается целиком.
 */
export async function compactWithDurableStateVector(
  input: CompactWithDurableStateVectorInput,
  options: CompactWithDurableStateVectorOptions = {},
): Promise<CompactionResult> {
  const startedAt = Date.now();
  const now = input.now ?? startedAt;

  // AC1: сначала валидация байтов, до любого чтения базы. Испорченный кадр —
  // отказ, а не «пустой DV»: решение по нему было бы решением по мусору.
  const decoded = decodeDurableStateVector(input.durableStateVector);
  if (!decoded.valid) {
    return refusal('INVALID_DURABLE_STATE_VECTOR', input.generation, {
      durationMs: Date.now() - startedAt,
    });
  }

  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  const scope = { noteId: input.noteId, generation: input.generation };

  // AC1: DV принимается только для текущей generation заметки. Нет строки
  // проекции — сравнивать не с чем, и это тоже несовпадение (AD-35): «применить
  // вслепую» запрещено.
  const generationRows = await db.driver.getAll<{ note_generation: number }>(
    SELECT_NOTE_GENERATION_SQL,
    [input.noteId],
  );

  if (generationRows[0]?.note_generation !== input.generation) {
    return refusal('GENERATION_MISMATCH', input.generation, {
      durationMs: Date.now() - startedAt,
    });
  }

  // AC2: момент получения DV. Ниже покрытие определяется только этим снимком,
  // поэтому всё, что вставится позже, останется непокрытым.
  const coverage = computeCoverage(await listPending(db.driver, scope));

  if (coverage.maxSeq === 0) {
    // AC6: pending нет — либо всё уже скомпактировано, либо tail пуст.
    return refusal('ALREADY_COMPACTED', input.generation, {
      appliedSeqBefore: await appliedSeqOf(db.driver, scope.noteId, scope.generation),
      durationMs: Date.now() - startedAt,
    });
  }

  // Быстрый путь для повторного/устаревшего DV: граница уже не ниже покрытия.
  // Проверка до транзакции — не ради экономии чтения, а ради блокировки: каждый
  // DV приходит на каждый апдейт, и открывать пишущую транзакцию ради ответа
  // «делать нечего» значило бы ставить в очередь писателя чужую работу. Внутри
  // транзакции та же проверка повторяется — уже по актуальному состоянию.
  const appliedSeqBeforeFastPath = await appliedSeqOf(db.driver, scope.noteId, scope.generation);

  if (coverage.maxSeq <= appliedSeqBeforeFastPath) {
    return refusal('ALREADY_COMPACTED', input.generation, {
      maxSeq: coverage.maxSeq,
      coveredUpdates: coverage.covered.length,
      appliedSeqBefore: appliedSeqBeforeFastPath,
      appliedSeqAfter: appliedSeqBeforeFastPath,
      durationMs: Date.now() - startedAt,
    });
  }

  const covered = coveredSeqs(coverage);
  const merged = mergeTailUpdates(coverage.covered.map((row) => row.update));

  // AC3: полнота покрытия — доказательство, а не надежда. Неполный DV не
  // оставляет побочных эффектов: до транзакции ничего не писалось.
  if (!isCoveredByDurableStateVector(merged, input.durableStateVector)) {
    return refusal('DV_DOES_NOT_COVER', input.generation, {
      maxSeq: coverage.maxSeq,
      coveredUpdates: coverage.covered.length,
      uncoveredUpdates: countUncoveredUpdates(
        coverage.covered.map((row) => row.update),
        input.durableStateVector,
      ),
      appliedSeqBefore: await appliedSeqOf(db.driver, scope.noteId, scope.generation),
      durationMs: Date.now() - startedAt,
    });
  }

  return db.driver.withExclusiveTransaction(async (tx) => {
    // Сначала дешёвое чтение границы, и только потом байты: повторный DV —
    // обычное дело (сервер присылает его на каждый апдейт), и читать полмегабайта
    // снапшота ради ответа «делать нечего» незачем.
    const appliedSeqBefore = await appliedSeqOf(tx, scope.noteId, scope.generation);

    // AC6: устаревший или повторный DV. `applied_seq` не уменьшаем и снапшот не
    // перезаписываем теми же байтами — возвращаем «делать нечего».
    if (coverage.maxSeq <= appliedSeqBefore) {
      return refusal('ALREADY_COMPACTED', input.generation, {
        maxSeq: coverage.maxSeq,
        coveredUpdates: coverage.covered.length,
        appliedSeqBefore,
        appliedSeqAfter: appliedSeqBefore,
        durationMs: Date.now() - startedAt,
      });
    }

    const snapshot = await readSnapshot(tx, scope.noteId, scope.generation);
    const tailBytesBefore = await tailBytes(tx, scope.noteId, scope.generation);
    const snapshotBytesBefore = snapshot?.state.length ?? 0;

    // Шаг 1 (AC4): подтверждение покрытых. Строка, пришедшая после DV, сюда не
    // попадает: её `seq` больше `maxSeq` и в списке отсутствует.
    await markAckedInTransaction(tx, { ...scope, seqs: covered });

    // Шаг 2 (AC4): слияние в снапшот. `etag` этим запросом не трогается —
    // валидатор последнего bootstrap-ответа сохраняется (AD-54).
    const nextState =
      snapshot === null
        ? merged
        : mergeIntoSnapshotState(snapshot.state, merged);

    await writeSnapshotStateInTransaction(tx, { ...scope, state: nextState, lastUsedAt: now });

    // Шаг 3 (AC4): граница покрытия и «использованность» — до удаления. Падение
    // здесь оставляет и строки, и старый снапшот (откат), а не «снапшот без
    // материала».
    await markSnapshotAppliedInTransaction(tx, {
      ...scope,
      appliedSeq: coverage.maxSeq,
      lastUsedAt: now,
    });

    // Шаг 4 (AC4): только покрытые и подтверждённые. Условия `acked = 1 AND
    // quarantined = 0` продублированы в SQL репозитория, поэтому даже ошибка в
    // списке не удалит неотправленное.
    const deletedRows = await countDeletable(tx, scope, covered);
    await deleteAckedInTransaction(tx, { ...scope, seqs: covered });

    const tailBytesAfter = await tailBytes(tx, scope.noteId, scope.generation);
    // Читается до бюджетного шага: `applied_seq` — результат компакции, а не
    // вытеснения. Если бюджет всё же вытеснит эту строку, число останется честным
    // ответом на «до какого seq снапшот впитал tail» на момент компакции.
    const appliedSeqAfter = await appliedSeqOf(tx, scope.noteId, scope.generation);

    // Шаг 5 (AC8): учёт объёма в той же транзакции. Заметка, которую только что
    // скомпактили, добавляется в защищённые на этот проход: вытеснять её сейчас
    // значило бы сразу после подтверждения убрать единственную локальную копию
    // контента — «заметка пропала» (AD-55). `last_used_at = now` делает её самой
    // свежей и без этого, но защита не должна зависеть от порядка LRU. Открытая
    // заметка и строки `acked = 0` защищены guard'ами E2-S6.
    const eviction = await enforceContentBudgetInTransaction(tx, {
      now,
      ...options.budget,
      protectedNoteIds: [
        scope.noteId,
        ...(options.budget?.protectedNoteIds ?? []),
      ],
    });

    return {
      compacted: true,
      reason: 'COMPACTED' as const,
      generation: input.generation,
      maxSeq: coverage.maxSeq,
      coveredUpdates: coverage.covered.length,
      uncoveredUpdates: 0,
      deletedRows,
      appliedSeqBefore,
      appliedSeqAfter,
      tailBytesBefore,
      tailBytesAfter,
      snapshotBytesBefore,
      snapshotBytesAfter: await snapshotBytes(tx, scope.noteId, scope.generation),
      durationMs: Date.now() - startedAt,
      eviction,
    };
  });
}

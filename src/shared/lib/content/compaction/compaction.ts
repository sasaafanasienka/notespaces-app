/**
 * Компакция tail'а по `DURABLE_STATE_VECTOR` (E3-S5, AC1–AC8; E5-S1, AC1–AC5;
 * AD-5, AD-25, AD-27, AD-34, AD-35, AD-55).
 *
 * Смысл в одном предложении: «подтверждено сервером» становится «сохранено в
 * снапшоте» — и только здесь, и только тогда, когда сервер прислал DV.
 *
 * **Критерий расщеплён (поправка AD-34, E5-S1).** Полнота покрытия проверяется по
 * **структурам**: `readUpdateCoverage(merged, dv).structuresCovered`. Второй
 * предикат — «delete set подтверждён» — существует, но не выполняется никогда
 * (state vector не несёт delete set ни одним полем), поэтому он не может быть
 * условием переноса. Иначе строка с любым удалением не проходила бы критерий ни
 * при каком DV — это и был измеренный дефект § `E4` (100 строк из 100,
 * `DV_DOES_NOT_COVER`, снапшот не обновлялся никогда).
 *
 * Отсюда — **удаление не выбрасывается**: остаток `Y.diffUpdate(merged, dv)` (0
 * структур + весь delete set) сохраняется одной pending-строкой `(note_id,
 * generation)` с `acked = 0` в той же транзакции, а прежние pending DS-строки
 * сводятся к ней же (носитель — наибольший `seq`). Ни один байт delete set не
 * получает `acked = 1` (AD-5): удаление остаётся неподтверждённым до появления
 * носителя доказательства (вариант B, контракт 1.2.0), и это названная цена, а не
 * недоделка.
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
 *    `acked`, ни в удаление — даже если она «про тот же документ». DS-строка в
 *    `maxSeq` не входит вовсе (E5-S1, AC4).
 * 3. **Полнота покрытия по структурам доказывается, а не предполагается.**
 *    `Y.mergeUpdates` покрытых строк и `Y.diffUpdate(merged, dv)`: если в разнице
 *    осталась хоть одна структура — `DV_DOES_NOT_COVER`, и тогда нет ни `acked`,
 *    ни снапшота, ни удаления, ни DS-строки (AC3). Счётчик непокрытых строк
 *    уходит в результат.
 * 4. **Всё остальное — одна эксклюзивная транзакция в строгом порядке** (AC4,
 *    E5-S1 AC2; AD-25): `acked = 1` → `state` снапшота → `applied_seq`/
 *    `last_used_at` → запись DS-строки (`delete-set`) → удаление поглощённых
 *    DS-строк → удаление подтверждённого → учёт бюджета (AD-55). Шагов удаления
 *    может быть два, и оба идут после `delete-set`: сначала снимаются строки, чьи
 *    байты уже в носителе, потом — подтверждённые структурные. Падение на любом
 *    шаге откатывает всё: состояние «до» остаётся состоянием «до».
 *
 * `applied_seq` — high-water **структурных** строк, а не «максимальный seq пары»:
 * DS-строка не впитывается в снапшот, поэтому её номер не имеет права задавать
 * границу. Иначе следующая структурная строка с меньшим `seq` выглядела бы уже
 * впитанной, а `diffUpdate` снова дал бы delete set — компакция заблокировала бы
 * себя навсегда. Следствие честно названо: `applied_seq` больше не значит «всё до
 * N впитано», он значит «структуры до N впитаны» (E5-S1 AC4).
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
 * - **второго вида строки**. DS-строка — обычная строка `yjs_updates`, опознаваемая
 *   по содержимому (0 структур, непустой delete set): ни колонки-флага, ни
 *   миграции (AC8);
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
  deleteAbsorbedInTransaction,
  deleteAckedInTransaction,
  listPending,
  listPublishedPending,
  markAckedInTransaction,
  writeDeleteSetRowInTransaction,
} from '../tail/tailRepository';
import type { TailUpdate } from '../tail/types';
import { computeCoverage, coveredSeqs } from './coverage';
import {
  countDeleteSetItems,
  countUncoveredUpdates,
  decodeDurableStateVector,
  extractDeleteSetRemainder,
  mergeTailUpdates,
  readUpdateCoverage,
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
  /** Покрытые по структурам апдейты перенесены в снапшот, `applied_seq` поднят (AC4). */
  | 'COMPACTED'
  /** DV пришёл с generation, отличной от `notes.note_generation` (AC1). */
  | 'GENERATION_MISMATCH'
  /** Делать нечего: нет pending, `maxSeq ≤ applied_seq` и сводить DS-строки нечего (AC6). */
  | 'ALREADY_COMPACTED'
  /** DV не покрывает структуры покрытых строк: ни `acked`, ни снапшота, ни записи (AC3). */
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
 * а ответ на вопрос AC3: сколько строк tail'а DV не покрыл **по структурам**. На
 * успешном пути он 0 по построению.
 */
export interface CompactionResult {
  readonly compacted: boolean;
  readonly reason: CompactionReason;
  /** Generation, с которой пришёл DV (эхо аргумента, для трассы и логов). */
  readonly generation: number;
  /** High-water `max(seq)` покрытых **структурных** строк; `0` — их не было. */
  readonly maxSeq: number;
  /**
   * Сколько строк покрытие считает покрытыми: на пути `COMPACTED` — подтверждено
   * (и, если дошло до шага 4, удалено), на пути `ALREADY_COMPACTED` — сколько
   * было бы покрыто, если бы работу не остановила граница `applied_seq`.
   */
  readonly coveredUpdates: number;
  /** Сколько строк DV не покрывает **по структурам** (AC3); на успешном пути — 0. */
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
  /**
   * `seq` носителя DS-строки (E5-S1, AC2); `null` — DS-строк нет и остатка нет.
   *
   * Носитель — либо прежняя pending DS-строка с наибольшим `seq`, либо (если их
   * не было и остаток непуст) вновь вставленная строка.
   */
  readonly deleteSetRowSeq: number | null;
  /** `length(update)` носителя после слияния — цена строки (AC2). */
  readonly deleteSetBytes: number;
  /** Сколько элементов delete set лежит в носителе (AC2). */
  readonly deleteSetElements: number;
  /** Сколько pending DS-строк поглощено носителем в этом проходе (AC2). */
  readonly absorbedDeleteSetRows: number;
  /** `true` — носителя не было и он вставлен; `false` — байты перезаписаны (AC2). */
  readonly deleteSetCreated: boolean;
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
  /**
   * `true` — покрытие считается только по опубликованным строкам
   * (`published = 1`). Нужно `SAVE_RESULT`: durable state vector подтверждает
   * сохранённый префикс, а более поздний локальный хвост в него не входит.
   * По умолчанию `false` — прежнее поведение по всему pending tail.
   */
  readonly publishedOnly?: boolean;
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

/** Номер, байты и элементы носителя DS-строки без записи (AC2). */
interface DeleteSetNumbers {
  readonly seq: number;
  readonly bytes: number;
  readonly elements: number;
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
    deleteSetRowSeq: null,
    deleteSetBytes: 0,
    deleteSetElements: 0,
    absorbedDeleteSetRows: 0,
    deleteSetCreated: false,
    durationMs: 0,
    eviction: null,
    ...patch,
  };
}

/**
 * Носитель среди прочитанных pending DS-строк: наибольший `seq` (AC2).
 *
 * Правило выбора — номер, а не порядок чтения: иначе результат зависел бы от того,
 * как драйвер вернул строки, и «одна строка» означала бы «какая-то одна».
 */
function carrierOf(rows: readonly TailUpdate[]): TailUpdate | null {
  let carrier: TailUpdate | null = null;

  for (const row of rows) {
    if (carrier === null || row.seq > carrier.seq) {
      carrier = row;
    }
  }

  return carrier;
}

/** Числа носителя без записи: их отдаёт путь «делать нечего» (AC2, AC3). */
function deleteSetNumbersOf(rows: readonly TailUpdate[]): DeleteSetNumbers | null {
  const carrier = carrierOf(rows);

  if (carrier === null) {
    return null;
  }

  return {
    seq: carrier.seq,
    bytes: carrier.update.length,
    elements: countDeleteSetItems(carrier.update),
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
 * Компакция по durable state vector (E3-S5, E5-S1).
 *
 * Возвращает результат, а не бросает на «нормальных» отказах: несовпадение
 * generation, отсутствие работы, неполное покрытие по структурам и нечитаемый
 * DV — это состояния вызова, а не сбои. Исключение остаётся для настоящих поломок
 * (база, нечитаемый снапшот), и в этом случае транзакция откатывается целиком.
 *
 * Хвост, состоящий только из DS-строк, тоже сводится (E5-S1, AC2 edge): это
 * единственный путь, где запись есть, а `compacted` остаётся `false` —
 * структурной работы не было, снапшот и `applied_seq` не менялись.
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
  // поэтому всё, что вставится позже, останется непокрытым. Для SAVE_RESULT
  // доказательство относится только к уже опубликованному префиксу.
  const pendingRows = input.publishedOnly === true
    ? await listPublishedPending(db.driver, scope)
    : await listPending(db.driver, scope);
  const coverage = computeCoverage(pendingRows);

  // Быстрый путь для повторного/устаревшего DV: граница уже не ниже покрытия.
  // Проверка до транзакции — не ради экономии чтения, а ради блокировки: каждый
  // DV приходит на каждый апдейт, и открывать пишущую транзакцию ради ответа
  // «делать нечего» значило бы ставить в очередь писателя чужую работу. Внутри
  // транзакции та же проверка повторяется — уже по актуальному состоянию.
  const appliedSeqBeforeFastPath = await appliedSeqOf(db.driver, scope.noteId, scope.generation);
  const structuralWork = coverage.maxSeq > appliedSeqBeforeFastPath;
  // Сводить есть что, если pending DS-строк больше одной. Остаток структурных
  // строк — часть структурной работы, и он тоже потребует записи.
  const deleteSetCollapse = coverage.deleteSetRows.length > 1;

  if (!structuralWork && !deleteSetCollapse) {
    // AC6/E5-S1 AC3: ни структурной работы, ни повода свести DS-строки. Одна
    // DS-строка уже содержит весь delete set пары — это истинный no-op без единой
    // записи, и именно его проверяет «повторный DV без изменений».
    const numbers = deleteSetNumbersOf(coverage.deleteSetRows);

    return refusal('ALREADY_COMPACTED', input.generation, {
      maxSeq: coverage.maxSeq,
      coveredUpdates: coverage.covered.length,
      appliedSeqBefore: appliedSeqBeforeFastPath,
      appliedSeqAfter: appliedSeqBeforeFastPath,
      deleteSetRowSeq: numbers?.seq ?? null,
      deleteSetBytes: numbers?.bytes ?? 0,
      deleteSetElements: numbers?.elements ?? 0,
      durationMs: Date.now() - startedAt,
    });
  }

  const covered = coveredSeqs(coverage);
  let merged: Uint8Array | null = null;
  let remainder: Uint8Array | null = null;

  if (structuralWork) {
    merged = mergeTailUpdates(coverage.covered.map((row) => row.update));

    // AC3: полнота покрытия **по структурам** — доказательство, а не надежда.
    // Неполный DV не оставляет побочных эффектов: до транзакции ничего не
    // писалось. Delete set в остатке — законный результат, а не причина отказа.
    if (!readUpdateCoverage(merged, input.durableStateVector).structuresCovered) {
      const numbers = deleteSetNumbersOf(coverage.deleteSetRows);

      return refusal('DV_DOES_NOT_COVER', input.generation, {
        maxSeq: coverage.maxSeq,
        coveredUpdates: coverage.covered.length,
        uncoveredUpdates: countUncoveredUpdates(
          coverage.covered.map((row) => row.update),
          input.durableStateVector,
        ),
        appliedSeqBefore: appliedSeqBeforeFastPath,
        appliedSeqAfter: appliedSeqBeforeFastPath,
        deleteSetRowSeq: numbers?.seq ?? null,
        deleteSetBytes: numbers?.bytes ?? 0,
        deleteSetElements: numbers?.elements ?? 0,
        durationMs: Date.now() - startedAt,
      });
    }

    // AC2: остаток «0 структур + весь delete set». `null` — удалений не было
    // вовсе, и тогда DS-строке взяться не из чего.
    remainder = extractDeleteSetRemainder(merged, input.durableStateVector);
  }

  return db.driver.withExclusiveTransaction(async (tx) => {
    // Сначала дешёвое чтение границы, и только потом байты: повторный DV —
    // обычное дело (сервер присылает его на каждый апдейт), и читать полмегабайта
    // снапшота ради ответа «делать нечего» незачем.
    const appliedSeqBefore = await appliedSeqOf(tx, scope.noteId, scope.generation);
    const structural = coverage.maxSeq > appliedSeqBefore;
    const needsDeleteSetWrite = coverage.deleteSetRows.length > 1 || remainder !== null;

    // AC6: устаревший или повторный DV. `applied_seq` не уменьшаем и снапшот не
    // перезаписываем теми же байтами — возвращаем «делать нечего».
    if (!structural && !needsDeleteSetWrite) {
      const numbers = deleteSetNumbersOf(coverage.deleteSetRows);

      return refusal('ALREADY_COMPACTED', input.generation, {
        maxSeq: coverage.maxSeq,
        coveredUpdates: coverage.covered.length,
        appliedSeqBefore,
        appliedSeqAfter: appliedSeqBefore,
        deleteSetRowSeq: numbers?.seq ?? null,
        deleteSetBytes: numbers?.bytes ?? 0,
        deleteSetElements: numbers?.elements ?? 0,
        durationMs: Date.now() - startedAt,
      });
    }

    const snapshot = await readSnapshot(tx, scope.noteId, scope.generation);
    const tailBytesBefore = await tailBytes(tx, scope.noteId, scope.generation);
    const snapshotBytesBefore = snapshot?.state.length ?? 0;

    if (structural) {
      if (merged === null) {
        // Покрытие прочитано до транзакции; сюда попасть можно только если
        // `merged` не собрали, а граница успела подрасти. Это ошибка вызывающего
        // кода, а не состояние базы, и молча продолжать нельзя.
        throw new Error('compaction: covered rows were not merged');
      }

      // Шаг 1 (AC4): подтверждение покрытых структур. Строка, пришедшая после DV,
      // сюда не попадает: её `seq` больше `maxSeq` и в списке отсутствует.
      await markAckedInTransaction(tx, { ...scope, seqs: covered });

      // Шаг 2 (AC4): слияние в снапшот. `etag` этим запросом не трогается —
      // валидатор последнего bootstrap-ответа сохраняется (AD-54).
      const nextState =
        snapshot === null
          ? merged
          : mergeIntoSnapshotState(snapshot.state, merged);

      await writeSnapshotStateInTransaction(tx, { ...scope, state: nextState, lastUsedAt: now });

      // Шаг 3 (AC4): граница покрытия и «использованность» — до записи DS-строки и
      // до удаления. Падение здесь оставляет и строки, и старый снапшот (откат), а
      // не «снапшот без материала». `appliedSeq` — high-water **структур**:
      // DS-строки в `coverage.maxSeq` не входят (E5-S1, AC4).
      await markSnapshotAppliedInTransaction(tx, {
        ...scope,
        appliedSeq: coverage.maxSeq,
        lastUsedAt: now,
      });
    }

    // Шаг 4 (E5-S1, AC2): delete set не выбрасывается. Остаток и прежние pending
    // DS-строки сливаются в одну строку — в той же транзакции, между снапшотом и
    // удалением: `Y.diffUpdate` уже отработал на шаге проверки структур, поэтому
    // здесь только запись. Носитель — наибольший `seq`, его номер не
    // пересчитывается; если носителя не было, строка вставляется с
    // `nextSequence(max(seq) пары, applied_seq)`.
    const deleteSetWrite = needsDeleteSetWrite
      ? await writeDeleteSetRowInTransaction(tx, {
          ...scope,
          remainder,
          deleteSetRows: coverage.deleteSetRows,
        })
      : null;

    // Шаг 5 (E5-S1, AC2): удаление поглощённых. Строго после записи носителя —
    // иначе падение между шагами потеряло бы delete set, который уже «в носителе»
    // только по мнению вызывающего (AD-5).
    if (deleteSetWrite !== null) {
      await deleteAbsorbedInTransaction(tx, { ...scope, seqs: deleteSetWrite.absorbedSeqs });
    }

    // Шаг 6 (AC4): только покрытые и подтверждённые. Условия `acked = 1 AND
    // quarantined = 0` продублированы в SQL репозитория, поэтому даже ошибка в
    // списке не удалит неотправленное. DS-строка сюда попасть не может: она не
    // получает `acked` (AD-5), и `coverage.covered` её не содержит.
    let deletedRows = 0;

    if (structural) {
      deletedRows = await countDeletable(tx, scope, covered);
      await deleteAckedInTransaction(tx, { ...scope, seqs: covered });
    }

    const tailBytesAfter = await tailBytes(tx, scope.noteId, scope.generation);
    // Читается до бюджетного шага: `applied_seq` — результат компакции, а не
    // вытеснения. Если бюджет всё же вытеснит эту строку, число останется честным
    // ответом на «до какого seq снапшот впитал tail» на момент компакции.
    const appliedSeqAfter = await appliedSeqOf(tx, scope.noteId, scope.generation);

    // Шаг 7 (AC8): учёт объёма в той же транзакции. Заметка, которую только что
    // скомпактили, добавляется в защищённые на этот проход: вытеснять её сейчас
    // значило бы сразу после подтверждения убрать единственную локальную копию
    // контента — «заметка пропала» (AD-55). `last_used_at = now` делает её самой
    // свежей и без этого, но защита не должна зависеть от порядка LRU. Открытая
    // заметка и строки `acked = 0` защищены guard'ами E2-S6 — и DS-строка тоже:
    // она `acked = 0`, второго guard'а не заводится (E5-S1, AC5).
    const eviction = await enforceContentBudgetInTransaction(tx, {
      now,
      ...options.budget,
      protectedNoteIds: [
        scope.noteId,
        ...(options.budget?.protectedNoteIds ?? []),
      ],
    });

    const deleteSetNumbers = deleteSetWrite === null
      ? deleteSetNumbersOf(coverage.deleteSetRows)
      : {
          seq: deleteSetWrite.carrierSeq,
          bytes: deleteSetWrite.bytes,
          elements: countDeleteSetItems(deleteSetWrite.update),
        };

    return {
      // `compacted` — про структурную работу: свод DS-строк без структурной
      // работы честно отвечает `false` и `ALREADY_COMPACTED` (E5-S1, AC2 edge).
      compacted: structural,
      reason: structural ? ('COMPACTED' as const) : ('ALREADY_COMPACTED' as const),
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
      deleteSetRowSeq: deleteSetNumbers?.seq ?? null,
      deleteSetBytes: deleteSetNumbers?.bytes ?? 0,
      deleteSetElements: deleteSetNumbers?.elements ?? 0,
      absorbedDeleteSetRows: deleteSetWrite?.absorbedSeqs.length ?? 0,
      deleteSetCreated: deleteSetWrite?.created === true,
      durationMs: Date.now() - startedAt,
      eviction,
    };
  });
}

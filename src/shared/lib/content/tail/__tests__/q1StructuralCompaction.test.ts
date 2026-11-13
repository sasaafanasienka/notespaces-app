/**
 * Приёмочный замер `[Q1]`: хвост с локальными удалениями после структурной компакции
 * (E5-S2, AC1; AD-34, AD-44, AD-39).
 *
 * Зачем. В § `E4` (`measurements.md`) записано первое число Q1 — 100 строк и 7 124 Б,
 * которые компакция не могла покрыть ни при каком DV. E5-S1 переписала критерий по
 * поправке AD-34: структуры впитываются в снапшот, delete set остаётся одной
 * pending-строкой. Но приёмочного числа у Q1 после этого нет: тест S1 проверяет
 * поведение, а не «сколько строк и байт остаётся пользователю». Этот файл снимает
 * такое число на **той же** фикстуре, что § `E4`, — иначе сравнивать было бы нечего.
 *
 * Что важно в постановке. Фикстура та же: `buildBodyBudgetBlocks` (seed `20261113`),
 * 100 КиБ = 102 400 Б текста, `createBodyBudgetDocument` с закреплённым `clientID`
 * `0x7fffffff`, зеркало с `clientID` 9001, 100 правок по одной транзакции, каждая
 * третья — удаление символа (`index % DELETE_EVERY === 0`, 34 удаления), настоящая
 * SQLite (`openTestDatabase`), фейковый сокет (`send: () => true`). Поэтому числа «до»
 * — это § `E4` побайтово, и тест их утверждает: 100 строк, 7 124 Б, delete set в
 * каждой строке, первая строка с ним — 1-я, из 100 строк 34 — чистые удаления
 * (0 структур) и 66 — структурные.
 *
 * Что печатается. Одна строка `[Q1] {…}` с числами до и после компакции: строки и
 * байты хвоста, исход компакции, `coveredUpdates`, `deletedRows`,
 * `absorbedDeleteSetRows`, `appliedSeqBefore`/`appliedSeqAfter`, носитель DS-строки
 * (номер, структуры, клиенты delete set, `acked`), время открытия (медиана 5 прогонов)
 * и контроль без удалений. Текста заметки, байтов апдейтов и base64 в выводе нет —
 * только длины, счётчики и время (AD-39).
 *
 * `applied_seq = 99`, а не 100. Он означает high-water **структурных** строк, а не
 * последний `seq` пары: сотая правка сессии — удаление (`index 99 % 3 === 0`), и её
 * `seq = 100` принадлежит DS-строке, которая не поднимает границу. «Ожидание 100» из
 * записки Q1 (`decision-q1-tail-compaction.md` § 5) было бы неверным.
 *
 * Чего тест не делает: не поднимает сеть, WebView и устройство, не меряет входящие
 * строки второго клиента и не проверяет, что удаление доехало до сервера (носителя
 * доказательства в контракте 1.1.0 нет — это вариант B). Времена открытия — хостовые
 * числа без порога; размеры детерминированы.
 */

import { performance } from 'node:perf_hooks';

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { compactWithDurableStateVector } from '@/shared/lib/content/compaction';
import { insertMany, type Db } from '@/shared/lib/storage';
import {
  BODY_BUDGET_SEED,
  buildBodyBudgetBlocks,
  createBodyBudgetDocument,
} from '@/test/fixtures/bodyBudget';
import { openTestDatabase } from '@/test/database';

import { openNoteDocument } from '../../document/open';
import { commitLocalUpdate } from '../outgoing';
import { readTail } from '../tailRepository';

/** Заметка замера и её поколение: строка проекции обязательна для компакции. */
const NOTE_ID = 'note-e5-s2-q1';
const GENERATION = 1;

/** Объём текста как у § `G.1`/§ `E4`: 100 КиБ исходного тела. */
const BODY_KIB = 100;

/** Правок в сессии столько же, сколько строк должно появиться в хвосте. */
const EDITS = 100;

/** Каждая третья правка — удаление: так в хвосте появляется delete set. */
const DELETE_EVERY = 3;

/** Открытие меряется пятью прогонами, как § `E4-S5`/§ `E4`; берётся медиана. */
const OPEN_RUNS = 5;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Строка проекции заметки: без неё `compactWithDurableStateVector` откажет. */
async function seedNote(database: Db): Promise<void> {
  await insertMany(database.driver, [
    {
      id: NOTE_ID,
      workspaceId: 'ws-e5-s2-q1',
      type: 'TEXT',
      lifecycle: 'READY',
      noteGeneration: GENERATION,
      version: 1,
      updatedAt: '2026-11-13T00:00:00.000Z',
      title: null,
    },
  ]);
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;

  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;

  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** Сколько байт апдейта несёт delete set. */
function hasDeleteSet(update: Uint8Array): boolean {
  return Y.decodeUpdate(update).ds.clients.size > 0;
}

/** Строка-носитель только delete set: 0 структур и непустой delete set (AD-34). */
function isDeleteSetOnly(update: Uint8Array): boolean {
  const decoded = Y.decodeUpdate(update);

  return decoded.structs.length === 0 && decoded.ds.clients.size > 0;
}

/** Зеркало с собственным `clientID`: как у страницы редактора (AD-43). */
function createMirror(native: Y.Doc): Y.Doc {
  const mirror = new Y.Doc();
  mirror.clientID = 9_001;
  Y.applyUpdate(mirror, Y.encodeStateAsUpdate(native));

  return mirror;
}

/**
 * Сессия правок «как в редакторе»: одна транзакция — один апдейт — одна строка.
 *
 * `withDeletions = false` — контроль без delete set: та же длина сессии, только
 * вставки. `true` — реалистичная сессия с удалением каждой третьей правки.
 */
async function runSession(
  database: Db,
  native: Y.Doc,
  mirror: Y.Doc,
  withDeletions: boolean,
): Promise<void> {
  let vector = Y.encodeStateVector(mirror);
  const blockCount = mirror.getXmlFragment('body').length;

  for (let index = 0; index < EDITS; index += 1) {
    const block = mirror.getXmlFragment('body').get(index % blockCount) as Y.XmlElement;
    const text = block.get(0) as Y.XmlText;
    const shouldDelete = withDeletions && index % DELETE_EVERY === 0 && text.length > 1;

    if (shouldDelete) {
      text.delete(text.length - 1, 1);
    } else {
      text.insert(text.length, 'a');
    }

    const update = Y.encodeStateAsUpdate(mirror, vector);
    vector = Y.encodeStateVector(mirror);

    // Порядок как в S3: документ уже содержит правку, затем персист и отправка.
    // `send` возвращает `true`, но «отправлено» не подтверждение (AD-5).
    Y.applyUpdate(native, update);
    await commitLocalUpdate(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        update,
        doc: native,
        send: () => true,
      },
      {
        openDatabase: async () => ({ driver: database.driver }),
        titleWriter: {
          schedule() {
            // Окно дебаунса — предмет E4-S3; здесь важен хвост.
          },
          async flush() {
            // Отложенной записи нет.
          },
          dispose() {
            // Убирать нечего.
          },
        },
      },
    );
  }
}

/** Сколько строк tail'а применяет открытие и сколько это стоит (медиана 5 прогонов). */
async function measureOpen(
  database: Db,
): Promise<{ tailCount: number; appliedSeq: number; msMedian: number }> {
  const durations: number[] = [];
  let tailCount = 0;
  let appliedSeq = 0;

  for (let run = 0; run < OPEN_RUNS; run += 1) {
    const started = performance.now();
    const opened = await openNoteDocument(
      { noteId: NOTE_ID, generation: GENERATION, noteType: 'TEXT' },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    durations.push(performance.now() - started);
    tailCount = opened.tailCount;
    appliedSeq = opened.appliedSeq;
    opened.doc.destroy();
  }

  return { tailCount, appliedSeq, msMedian: Number(median(durations).toFixed(3)) };
}

describe('E5-S2 — замер [Q1]: структурная компакция хвоста с удалениями', () => {
  it('prints [Q1] numbers before and after compaction on the § E4 fixture', async () => {
    const database = await openDatabase();
    await seedNote(database);

    const blocks = buildBodyBudgetBlocks(BODY_KIB * 1024, BODY_BUDGET_SEED);
    const native = createBodyBudgetDocument(blocks);
    const mirror = createMirror(native);

    await runSession(database, native, mirror, true);

    const rows = await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION });
    const rowsWithDeleteSet = rows.filter((row) => hasDeleteSet(row.update)).length;
    const firstDeleteSetRow = rows.findIndex((row) => hasDeleteSet(row.update));
    const rowsDeleteSetOnly = rows.filter((row) => isDeleteSetOnly(row.update)).length;
    const tailBytes = rows.reduce((total, row) => total + row.update.length, 0);
    const documentBytes = Y.encodeStateAsUpdate(native).length;

    // Открытие «до»: 100 строк tail'а применяются поверх пустого снапшота.
    const openBefore = await measureOpen(database);

    // DV, который покрывает все структуры: так выглядит серверный DURABLE_STATE_VECTOR
    // после приёма всех апдейтов. Удаления в нём выразить нечем — это и есть AD-34.
    const durableStateVector = Y.encodeStateVector(native);
    const compaction = await compactWithDurableStateVector(
      { noteId: NOTE_ID, generation: GENERATION, durableStateVector },
      {
        openDatabase: async () => ({ driver: database.driver }),
        budget: { budgetBytes: 64 * 1024 * 1024, openNoteId: NOTE_ID },
      },
    );

    const rowsAfter = await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION });
    const tailBytesAfter = rowsAfter.reduce((total, row) => total + row.update.length, 0);
    const carrierRow = rowsAfter[0];
    const carrierUpdate = carrierRow?.update ?? new Uint8Array();
    const carrierDecoded = Y.decodeUpdate(carrierUpdate);

    // Открытие «после»: снапшот и одна DS-строка.
    const openAfter = await measureOpen(database);

    // Контроль: та же сессия без удалений — компакция обязана пройти полностью.
    await database.close();
    db = undefined;

    const controlDatabase = await openDatabase();
    await seedNote(controlDatabase);

    const controlNative = createBodyBudgetDocument(blocks);
    const controlMirror = createMirror(controlNative);

    await runSession(controlDatabase, controlNative, controlMirror, false);

    const controlCompaction = await compactWithDurableStateVector(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        durableStateVector: Y.encodeStateVector(controlNative),
      },
      {
        openDatabase: async () => ({ driver: controlDatabase.driver }),
        budget: { budgetBytes: 64 * 1024 * 1024, openNoteId: NOTE_ID },
      },
    );
    const controlRowsAfter = await readTail(controlDatabase.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
    });

    console.log(
      `[Q1] ${JSON.stringify({
        bodyKib: BODY_KIB,
        blocks: blocks.length,
        documentBytes,
        edits: EDITS,
        deleteEvery: DELETE_EVERY,
        deleteEdits: Math.ceil(EDITS / DELETE_EVERY),
        firstDeleteSetRowBefore: firstDeleteSetRow === -1 ? 'none' : firstDeleteSetRow + 1,
        rowsBefore: rows.length,
        rowsWithDeleteSetBefore: rowsWithDeleteSet,
        rowsStructsBefore: rows.length - rowsDeleteSetOnly,
        rowsDeleteSetOnlyBefore: rowsDeleteSetOnly,
        tailBytesBefore: tailBytes,
        compactionReason: compaction.reason,
        coveredUpdates: compaction.coveredUpdates,
        deletedRows: compaction.deletedRows,
        absorbedDeleteSetRows: compaction.absorbedDeleteSetRows,
        appliedSeqBefore: compaction.appliedSeqBefore,
        appliedSeqAfter: compaction.appliedSeqAfter,
        rowsAfter: rowsAfter.length,
        rowsWithDeleteSetAfter: rowsAfter.filter((row) => hasDeleteSet(row.update)).length,
        dsStructs: carrierDecoded.structs.length,
        dsDeleteSetClients: carrierDecoded.ds.clients.size,
        dsAcked: carrierRow?.acked === true ? 1 : 0,
        dsSeq: carrierRow?.seq ?? null,
        dsBytes: carrierRow?.update.length ?? 0,
        dsElements: compaction.deleteSetElements,
        deleteSetCreated: compaction.deleteSetCreated,
        tailBytesAfter,
        openTailCountBefore: openBefore.tailCount,
        openTailCountAfter: openAfter.tailCount,
        openMsMedianBefore: openBefore.msMedian,
        openMsMedianAfter: openAfter.msMedian,
        controlRowsAfter: controlRowsAfter.length,
        controlDeletedRows: controlCompaction.deletedRows,
        controlReason: controlCompaction.reason,
        controlDeleteSetRowSeq: controlCompaction.deleteSetRowSeq,
      })}`,
    );

    // Числа «до» — это § E4, они не предмет переговоров: 100 строк / 7 124 Б,
    // delete set в каждой строке, первая — 1-я, 34 строки — чистые удаления.
    expect(rows).toHaveLength(EDITS);
    expect(rows.every((row) => !row.acked)).toBe(true);
    expect(tailBytes).toBe(7124);
    expect(rowsWithDeleteSet).toBe(EDITS);
    expect(firstDeleteSetRow).toBe(0);
    expect(rowsDeleteSetOnly).toBe(34);

    // После компакции: структуры в снапшоте, delete set — одной pending-строкой.
    expect(compaction.compacted).toBe(true);
    expect(compaction.reason).toBe('COMPACTED');
    expect(compaction.uncoveredUpdates).toBe(0);
    expect(compaction.coveredUpdates).toBe(66);
    expect(compaction.deletedRows).toBe(66);
    expect(compaction.absorbedDeleteSetRows).toBe(33);
    // `applied_seq` — high-water **структурных** строк: сотая правка — удаление.
    expect(compaction.appliedSeqBefore).toBe(0);
    expect(compaction.appliedSeqAfter).toBe(99);

    expect(rowsAfter).toHaveLength(1);
    expect(carrierRow?.seq).toBe(100);
    expect(carrierRow?.acked).toBe(false);
    expect(carrierRow?.quarantined).toBe(false);
    // Строка-носитель — ровно delete set: структур в ней нет.
    expect(carrierDecoded.structs).toHaveLength(0);
    expect(carrierDecoded.ds.clients.size).toBeGreaterThan(0);
    expect(tailBytesAfter).toBeGreaterThan(0);
    expect(tailBytesAfter).toBeLessThan(tailBytes);

    // Открытие: до — 100 строк tail'а, после — снапшот и одна DS-строка.
    expect(openBefore.tailCount).toBe(100);
    expect(openAfter.tailCount).toBe(1);
    expect(openBefore.msMedian).toBeGreaterThanOrEqual(0);
    expect(openAfter.msMedian).toBeGreaterThanOrEqual(0);

    // Контроль без удалений: компакция выполнена полностью, DS-строки нет.
    expect(controlCompaction.reason).toBe('COMPACTED');
    expect(controlCompaction.deletedRows).toBe(EDITS);
    expect(controlCompaction.deleteSetRowSeq).toBeNull();
    expect(controlRowsAfter).toHaveLength(0);

    native.destroy();
    mirror.destroy();
    controlNative.destroy();
    controlMirror.destroy();
  });
});

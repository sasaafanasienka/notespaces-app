/**
 * Замер хвоста с локальными удалениями и цены правки при реалистичном объёме
 * текста (E4-S6, AC7; риск R3, открытый вопрос Q1; NFR8, риск R4; E5-S1, AC9).
 *
 * Зачем. До редактора локальных удалений в продукте не было: входящие апдейты
 * писали только сервер и второй клиент, а критерий покрытия компакции не
 * сталкивался с delete set. С E4 каждая правка пользователя — своя строка
 * `yjs_updates`, и удаление символа несёт delete set, который `Y.diffUpdate`
 * переносит целиком. Первое число хвоста на реалистичной сессии — это не «сколько
 * строк накопится», а «сколько строк вообще способна покрыть компакция».
 *
 * Что изменилось в E5-S1 и почему ожидания переписаны. Критерий покрытия
 * расщеплён (поправка AD-34): компакция выполняется, когда покрыты **структуры**,
 * а delete set сохраняется одной pending-строкой. Поэтому тот же самый хвост
 * теперь компактится: 100 строк → **1** строка (DS), `applied_seq = 99`
 * (high-water структурных строк: сотая правка — удаление), `deletedRows = 66`,
 * поглощено 33 прежние DS-строки. Числа «до» не изменились и по-прежнему
 * воспроизводятся: 100 строк / 7 124 Б, 100 из 100 с delete set.
 * `measurements.md` § `E4` остаётся исторической записью замера «до» и этой
 * стори не правится (приёмочный замер `[Q1]` — S2).
 *
 * Что печатается. Одна строка `[E4] …` с числами: строк в хвосте, строк с
 * delete set, байт хвоста, исход компакции по полному DV, носитель DS-строки и
 * контроль без удалений. Второй тест — цена проверки предела
 * (`readLocalDocumentLimit`) и base64-моста на документе ~350 КиБ, то есть в
 * области бюджета § G.1, а не только на 100 КиБ.
 *
 * Чего тест не делает: не печатает текста заметки, байтов апдейтов и base64
 * (AD-39), не поднимает сеть и устройство. Числа времени зависят от машины;
 * размеры — нет: фикстура детерминирована.
 */

import { performance } from 'node:perf_hooks';

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { PROTOCOL_LIMITS } from '@/shared/config';
import { encodeBridgeSequence } from '@/shared/lib/content/bridge';
import { compactWithDurableStateVector } from '@/shared/lib/content/compaction';
import { insertMany, type Db } from '@/shared/lib/storage';
import {
  BODY_BUDGET_SEED,
  buildBodyBudgetBlocks,
  createBodyBudgetDocument,
} from '@/test/fixtures/bodyBudget';
import { openTestDatabase } from '@/test/database';

import { commitLocalUpdate, readLocalDocumentLimit } from '../outgoing';
import { readTail } from '../tailRepository';

/** Заметка замера и её поколение: строка проекции обязательна для компакции. */
const NOTE_ID = 'note-e4-s6';
const GENERATION = 1;

/** Объём текста как у § G.1: 100 КиБ исходного тела. */
const BODY_KIB = 100;

/** Правок в сессии столько же, сколько строк должно появиться в хвосте. */
const EDITS = 100;

/** Каждая третья правка — удаление: так в хвосте появляется delete set. */
const DELETE_EVERY = 3;

/** Реалистичный верх бюджета § G.1: 350 КиБ текста. */
const LARGE_KIB = 350;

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
      workspaceId: 'ws-e4-s6',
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

/** Сколько байт апдейта несёт delete set (критерий покрытия его не пропускает). */
function hasDeleteSet(update: Uint8Array): boolean {
  return Y.decodeUpdate(update).ds.clients.size > 0;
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
 * `withDeletions` включает удаления (реалистичная сессия), `false` — контроль
 * без delete set: та же длина сессии, только вставки.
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

    // Порядок приложения как в S3: документ уже содержит правку, затем персист
    // и отправка. `send` возвращает `true`, но «отправлено» не подтверждение.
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

describe('E4-S6 — хвост с локальными удалениями (R3, Q1)', () => {
  it('prints [E4] tail numbers for a realistic session with deletions', async () => {
    const database = await openDatabase();
    await seedNote(database);

    const blocks = buildBodyBudgetBlocks(BODY_KIB * 1024, BODY_BUDGET_SEED);
    const native = createBodyBudgetDocument(blocks);
    const mirror = createMirror(native);

    await runSession(database, native, mirror, true);

    const rows = await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION });
    const rowsWithDeleteSet = rows.filter((row) => hasDeleteSet(row.update)).length;
    const firstDeleteSetRow = rows.findIndex((row) => hasDeleteSet(row.update));
    const tailBytes = rows.reduce((total, row) => total + row.update.length, 0);
    const documentBytes = Y.encodeStateAsUpdate(native).length;

    // DV, который покрывает все структуры: так выглядит серверный DURABLE_STATE_VECTOR
    // после того, как он принял все наши апдейты. Удаления в нём выразить нечем.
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
    const bytesPerRow = rows.length === 0 ? 0 : tailBytes / rows.length;

    // Контроль: та же сессия без удалений — компакция обязана пройти.
    await database.close();
    db = undefined;

    const controlDatabase = await openDatabase();
    await seedNote(controlDatabase);

    const controlNative = createBodyBudgetDocument(blocks);
    const controlMirror = createMirror(controlNative);

    await runSession(controlDatabase, controlNative, controlMirror, false);

    const controlRows = await readTail(controlDatabase.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
    });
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
      `[E4] ${JSON.stringify({
        bodyKib: BODY_KIB,
        blocks: blocks.length,
        documentBytes,
        edits: EDITS,
        deleteEvery: DELETE_EVERY,
        deleteEdits: Math.ceil(EDITS / DELETE_EVERY),
        rows: rows.length,
        rowsWithDeleteSet,
        firstDeleteSetRow: firstDeleteSetRow === -1 ? 'none' : firstDeleteSetRow + 1,
        rowsBeforeFirstDeleteSet: firstDeleteSetRow === -1 ? rows.length : firstDeleteSetRow,
        tailBytes,
        bytesPerRow: Number(bytesPerRow.toFixed(2)),
        rowsFor100Kib: bytesPerRow === 0 ? 0 : Math.ceil((100 * 1024) / bytesPerRow),
        compactionCompacted: compaction.compacted,
        compactionReason: compaction.reason,
        compactionUncovered: compaction.uncoveredUpdates,
        compactionDeletedRows: compaction.deletedRows,
        appliedSeqAfter: compaction.appliedSeqAfter,
        deleteSetRowSeq: compaction.deleteSetRowSeq,
        deleteSetBytes: compaction.deleteSetBytes,
        deleteSetElements: compaction.deleteSetElements,
        absorbedDeleteSetRows: compaction.absorbedDeleteSetRows,
        deleteSetCreated: compaction.deleteSetCreated,
        tailBytesAfter,
        rowsAfter: rowsAfter.length,
        controlRows: controlRows.length,
        controlCompacted: controlCompaction.compacted,
        controlReason: controlCompaction.reason,
        controlDeletedRows: controlCompaction.deletedRows,
        controlRowsAfter: controlRowsAfter.length,
        documentLimitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
      })}`,
    );

    // Строк ровно по транзакциям, и каждая несёт свой update. Числа «до»
    // воспроизводят § E4 побайтово: 100 строк / 7 124 Б, delete set в каждой.
    expect(rows).toHaveLength(EDITS);
    expect(rows.every((row) => !row.acked)).toBe(true);
    expect(tailBytes).toBe(7124);
    // Реалистичная сессия действительно содержит delete set.
    expect(rowsWithDeleteSet).toBeGreaterThan(0);
    expect(rowsWithDeleteSet).toBe(EDITS);

    // Критерий расщеплён (AD-34): структуры покрыты, удаление сохраняется одной
    // строкой. Раньше здесь был отказ `DV_DOES_NOT_COVER` и 100 строк / 7 124 Б.
    expect(compaction.compacted).toBe(true);
    expect(compaction.reason).toBe('COMPACTED');
    expect(compaction.uncoveredUpdates).toBe(0);
    expect(compaction.deletedRows).toBe(66);
    // `applied_seq` — high-water **структурных** строк: сотая правка — удаление.
    expect(compaction.appliedSeqAfter).toBe(99);
    // Носитель — прежняя DS-строка с наибольшим `seq` (34 удаления: 1, 4, … 100).
    expect(compaction.deleteSetRowSeq).toBe(100);
    expect(compaction.deleteSetCreated).toBe(false);
    expect(compaction.absorbedDeleteSetRows).toBe(33);
    expect(compaction.deleteSetElements).toBeGreaterThan(0);

    // В хвосте осталась ровно одна строка — она и есть delete set.
    expect(rowsAfter).toHaveLength(1);
    const carrierRow = rowsAfter[0];

    expect(carrierRow?.seq).toBe(100);
    expect(carrierRow?.acked).toBe(false);
    expect(carrierRow?.quarantined).toBe(false);
    expect(Y.decodeUpdate(carrierRow?.update ?? new Uint8Array()).structs).toHaveLength(0);
    expect(hasDeleteSet(carrierRow?.update ?? new Uint8Array())).toBe(true);
    expect(tailBytesAfter).toBe(carrierRow?.update.length);
    expect(tailBytesAfter).toBeLessThan(tailBytes);

    // Контроль: без удалений тот же хвост компактится полностью и DS-строки не
    // создаёт — механизм не «делает строку всегда».
    expect(controlCompaction.compacted).toBe(true);
    expect(controlCompaction.deletedRows).toBe(EDITS);
    expect(controlCompaction.deleteSetRowSeq).toBeNull();
    expect(controlRowsAfter).toHaveLength(0);

    native.destroy();
    mirror.destroy();
    controlNative.destroy();
    controlMirror.destroy();
  });

  it('prints [E4] cost of the limit check and the base64 bridge at ~350 KiB', () => {
    const blocks = buildBodyBudgetBlocks(LARGE_KIB * 1024, BODY_BUDGET_SEED);
    const doc = createBodyBudgetDocument(blocks);
    const textBytes = blocks.reduce(
      (total, block) => total + block.runs.reduce((sum, run) => sum + Buffer.byteLength(run.text, 'utf8'), 0),
      0,
    );

    // Одна локальная правка: как печать в конце первого блока.
    const first = doc.getXmlFragment('body').get(0) as Y.XmlElement;
    const firstText = first.get(0) as Y.XmlText;
    const before = Y.encodeStateVector(doc);
    firstText.insert(firstText.length, 'a');
    const update = Y.encodeStateAsUpdate(doc, before);

    const limitCheck: number[] = [];
    const fullEncode: number[] = [];
    let documentBytes = 0;

    for (let run = 0; run < 5; run += 1) {
      let started = performance.now();
      documentBytes = readLocalDocumentLimit(doc, update).documentBytes ?? 0;
      limitCheck.push(performance.now() - started);

      started = performance.now();
      Y.encodeStateAsUpdate(doc);
      fullEncode.push(performance.now() - started);
    }

    const documentState = Y.encodeStateAsUpdate(doc);
    const bridge: number[] = [];
    let bridgeMessages = 0;
    let bridgeChars = 0;

    for (let run = 0; run < 5; run += 1) {
      const started = performance.now();
      const messages = encodeBridgeSequence('document', documentState);
      bridge.push(performance.now() - started);
      bridgeMessages = messages.length;
      bridgeChars = messages.reduce((total, message) => total + message.length, 0);
    }

    const updateBridge = encodeBridgeSequence('update', update);

    console.log(
      `[E4] ${JSON.stringify({
        largeKib: LARGE_KIB,
        textBytes,
        blocks: blocks.length,
        documentBytes,
        percentOfDocumentLimit: Number(
          ((documentBytes / PROTOCOL_LIMITS.maxEncodedDocumentBytes) * 100).toFixed(2),
        ),
        updateBytes: update.length,
        limitCheckMsMedian: Number(median(limitCheck).toFixed(3)),
        fullEncodeMsMedian: Number(median(fullEncode).toFixed(3)),
        bridgeDocumentMsMedian: Number(median(bridge).toFixed(3)),
        bridgeDocumentMessages: bridgeMessages,
        bridgeDocumentChars: bridgeChars,
        bridgeUpdateMessages: updateBridge.length,
        bridgeUpdateChars: updateBridge.reduce((total, message) => total + message.length, 0),
      })}`,
    );

    // Документ в бюджете: правка проходит, предел далеко.
    expect(documentBytes).toBeGreaterThan(0);
    expect(documentBytes).toBeLessThan(PROTOCOL_LIMITS.maxEncodedDocumentBytes);
    // Проверка предела кодирует документ дважды, мост режет на чанки по 262 144 Б.
    expect(limitCheck.every((ms) => ms >= 0)).toBe(true);
    expect(bridgeMessages).toBeGreaterThanOrEqual(2);
    expect(bridgeChars).toBeGreaterThan(0);
    expect(updateBridge.length).toBeGreaterThanOrEqual(2);

    doc.destroy();
  });
});

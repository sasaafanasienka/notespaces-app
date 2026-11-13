/**
 * Страж delete set в компакции (E3H-S5, AC1; E5-S1, AC1; AD-5, AD-34, AD-44).
 *
 * Что охраняется теперь. Прежняя формулировка стража («в `Y.diffUpdate` нет ни
 * одной структуры **и** ни одного удаления») стерегла текст критерия: она падала
 * на любом изменении формулировки и не проверяла, что delete set не выбрасывается.
 * Она упала в тот момент, когда критерий расщепили (красный прогон —
 * `evidence/E5-S1-red-guard.txt`), и это было доказательством, что страж стерёг
 * формулировку, а не инвариант.
 *
 * Новый инвариант — два утверждения, и оба проверяются поведением:
 *
 * 1. **Delete set никогда не выбрасывается.** Остаток `Y.diffUpdate(merged, dv)`
 *    сохраняется в `yjs_updates` одной pending-строкой: после компакции в паре
 *    остаётся строка с 0 структур и непустым delete set, и её delete set —
 *    объединение delete set'ов исходных строк (`Y.equalDeleteSets`, на байтах
 *    апдейтов, а не на документах: GC документа укорачивает delete set).
 * 2. **Ни один байт delete set не получает `acked = 1`.** Ни после одного прохода,
 *    ни после трёх; ни одна строка пары с непустым delete set и 0 структур не
 *    имеет `acked = 1`.
 *
 * Плюс страж **падает на ослаблении критерия** — три варианта, и ни один не
 * проходит:
 * - «игнорировать удаления» — тогда `deleteSetCovered` стал бы `true` для апдейта
 *   с удалением, а DS-строка получила бы `acked`;
 * - «порог» — опция `threshold`/`maxUncovered` в критерии;
 * - «покрыто по структурам = покрыто» — критерий компакции снова стал бы
 *   конъюнкцией половин, и строка с удалением опять не компактилась бы никогда
 *   (это ровно тот дефект, который чинит эпик).
 *
 * Почему нужна контрольная пара. Апдейт только с delete set обязан дать
 * «структуры покрыты» = `true` и «delete set подтверждён» = `false` **тем же** DV,
 * которым та же вставка без удаления даёт `true` у обоих. Без контроля тест
 * проходил бы и на «дырявом» DV, то есть доказывал бы не то.
 *
 * Ничего не подменяется: ни критерий в `durableStateVector.ts` (файл читается
 * только для проверки формы), ни порог, ни база. Сценарии идут на настоящем
 * SQLite: «строка не подтверждена, delete set на месте» — свойства транзакции, а
 * не заглушки.
 */

import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { TEXT_ROOT } from '../../document/schema';
import {
  isEmptyUpdate,
  isCoveredByDurableStateVector,
  carriesOnlyDeleteSet,
  readUpdateCoverage,
} from '../durableStateVector';
import {
  appendIncrements,
  GENERATION,
  readSnapshotRow,
  readTailRows,
  runCompaction,
  seedNote,
  seedSnapshot,
} from './support';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Сцена «удаление приходит, когда все структуры уже в state vector сервера». */
interface DeleteSetScene {
  /** `state` снапшота: документ до правок второго клиента. */
  readonly base: Uint8Array;
  /** Инкремент структур: новый абзац (покрыт DV). */
  readonly insertion: Uint8Array;
  /** Инкремент удаления: нуль структур, один клиент delete set. */
  readonly deletion: Uint8Array;
  /** DV сервера: покрывает `base` и `insertion`, про удаление не знает. */
  readonly durableStateVector: Uint8Array;
}

/**
 * Собирает сцену на настоящем Yjs: два клиента, вставка и удаление.
 *
 * Удаление делается **после** того, как state vector зафиксировал вставку:
 * `Y.encodeStateAsUpdate(doc, dv)` тогда даёт апдейт без структур — ровно то,
 * что присылает второй клиент, стерев уже известный серверу текст. `clientID`
 * у обоих документов случайный (AD-43): детерминированная фикстура с `clientID
 * = 1` здесь не нужна и запрещена.
 */
function buildDeleteSetScene(): DeleteSetScene {
  const origin = new Y.Doc();
  const firstBlock = new Y.XmlElement('paragraph');
  const firstRun = new Y.XmlText();
  firstRun.insert(0, 'Первый абзац');
  firstBlock.insert(0, [firstRun]);
  origin.getXmlFragment(TEXT_ROOT).insert(0, [firstBlock]);

  const base = Y.encodeStateAsUpdate(origin);
  origin.destroy();

  const client = new Y.Doc();
  Y.applyUpdate(client, base);

  const beforeInsert = Y.encodeStateVector(client);
  const secondBlock = new Y.XmlElement('paragraph');
  const secondRun = new Y.XmlText();
  secondRun.insert(0, 'Второй абзац');
  secondBlock.insert(0, [secondRun]);

  const body = client.getXmlFragment(TEXT_ROOT);
  body.insert(1, [secondBlock]);

  const insertion = Y.encodeStateAsUpdate(client, beforeInsert);
  const durableStateVector = Y.encodeStateVector(client);

  const knownBlock = body.get(0);
  if (!(knownBlock instanceof Y.XmlElement)) {
    throw new Error('fixture: first body block is not an element');
  }

  const knownRun = knownBlock.get(0);
  if (!(knownRun instanceof Y.XmlText)) {
    throw new Error('fixture: first body block has no text run');
  }

  knownRun.delete(0, 6);

  const deletion = Y.encodeStateAsUpdate(client, durableStateVector);
  client.destroy();

  return { base, insertion, deletion, durableStateVector };
}

/** Равны ли delete set'ы двух апдейтов — сравнение на байтах, а не на документах. */
function equalDeleteSetsOf(left: Uint8Array, right: Uint8Array): boolean {
  return Y.equalDeleteSets(Y.decodeUpdate(left).ds, Y.decodeUpdate(right).ds);
}

describe('AC1: два предиката вместо одного критерия', () => {
  it('reports structures covered but the delete set unconfirmed for a deletion', () => {
    const scene = buildDeleteSetScene();
    const coverage = readUpdateCoverage(scene.deletion, scene.durableStateVector);

    // Апдейт состоит из одного удаления: структур нет, клиент delete set есть.
    expect(Y.decodeUpdate(scene.deletion).structs).toHaveLength(0);
    expect(carriesOnlyDeleteSet(scene.deletion)).toBe(true);

    // «Структуры покрыты» и «delete set подтверждён» — разные ответы.
    expect(coverage).toEqual({ structuresCovered: true, deleteSetCovered: false });

    // «Пусто» — это ноль структур **и** ноль удалений: удаление не пустота.
    // Конъюнкция половин сохранилась как диагностический предикат и остаётся
    // ложной — это ответ на вопрос «подтверждено ли всё», а не критерий.
    expect(isEmptyUpdate(scene.deletion)).toBe(false);
    expect(isCoveredByDurableStateVector(scene.deletion, scene.durableStateVector)).toBe(false);
  });

  it('covers both halves of the same insertion without the deletion (control for the DV)', () => {
    const scene = buildDeleteSetScene();

    // Тот же DV, та же база, отличие только в удалении: если покрыта вставка,
    // отказ по delete set вызван именно им, а не дырявым state vector'ом.
    expect(readUpdateCoverage(scene.insertion, scene.durableStateVector)).toEqual({
      structuresCovered: true,
      deleteSetCovered: true,
    });
    expect(isCoveredByDurableStateVector(scene.insertion, scene.durableStateVector)).toBe(true);
  });

  it('never confirms a delete set for any DV, including the full document vector', () => {
    const scene = buildDeleteSetScene();
    const full = new Y.Doc();

    Y.applyUpdate(full, scene.base);
    Y.applyUpdate(full, scene.insertion);
    Y.applyUpdate(full, scene.deletion);
    const fullStateVector = Y.encodeStateVector(full);
    full.destroy();

    // Даже DV документа, вобравшего все правки, не подтверждает удаление:
    // state vector не несёт delete set ни одним полем.
    for (const dv of [scene.durableStateVector, fullStateVector]) {
      expect(readUpdateCoverage(scene.deletion, dv)).toEqual({
        structuresCovered: true,
        deleteSetCovered: false,
      });
    }
  });
});

describe('AC1/AC5: компакция сохраняет delete set и не подтверждает его', () => {
  it('keeps a delete set row and acks nothing that carries a delete set', async () => {
    const database = await openDatabase();
    const scene = buildDeleteSetScene();

    await seedNote(database);
    await seedSnapshot(database, { state: scene.base, etag: '"ncb1.guard"' });
    await appendIncrements(database, [scene.insertion, scene.deletion]);

    const snapshotBefore = await readSnapshotRow(database);
    const result = await runCompaction(database, scene.durableStateVector);

    // Структуры покрыты: компакция выполняется, удаление не выбрасывается.
    // Носитель — сама строка удаления (seq 2): она уже DS-строка, а правило
    // «носитель — наибольший seq» не пересчитывает номер и не создаёт вторую.
    expect(result).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      generation: GENERATION,
      maxSeq: 1,
      coveredUpdates: 1,
      uncoveredUpdates: 0,
      deletedRows: 1,
      appliedSeqBefore: 0,
      appliedSeqAfter: 1,
      absorbedDeleteSetRows: 0,
      deleteSetRowSeq: 2,
      deleteSetCreated: false,
    });

    // В паре осталась ровно одна строка — носитель delete set.
    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked, quarantined }) => ({ seq, acked, quarantined }))).toEqual([
      { seq: 2, acked: 0, quarantined: 0 },
    ]);
    expect(result.deleteSetElements).toBeGreaterThan(0);

    // Байты носителя: 0 структур, непустой delete set, удаление то же самое.
    const carrier = await readCarrierUpdate(database, 2);

    expect(Y.decodeUpdate(carrier).structs).toHaveLength(0);
    expect(carriesOnlyDeleteSet(carrier)).toBe(true);
    expect(equalDeleteSetsOf(carrier, scene.deletion)).toBe(true);
    // Структуры впитаны в снапшот, а не потеряны.
    const snapshotAfter = await readSnapshotRow(database);

    expect(snapshotAfter?.appliedSeq).toBe(1);
    expect(snapshotAfter?.etag).toBe('"ncb1.guard"');
    expect(snapshotAfter?.state).not.toEqual(snapshotBefore?.state);
  });

  it('keeps the carrier acked = 0 through three passes', async () => {
    const database = await openDatabase();
    const scene = buildDeleteSetScene();

    await seedNote(database);
    await seedSnapshot(database, { state: scene.base, etag: '"ncb1.guard"' });
    await appendIncrements(database, [scene.insertion, scene.deletion]);

    const first = await runCompaction(database, scene.durableStateVector);
    const second = await runCompaction(database, scene.durableStateVector);
    const third = await runCompaction(database, scene.durableStateVector);

    expect(first.compacted).toBe(true);
    // Повторные проходы ничего не делают: строк с новыми структурами нет.
    expect(second).toMatchObject({ reason: 'ALREADY_COMPACTED', absorbedDeleteSetRows: 0 });
    expect(third).toMatchObject({ reason: 'ALREADY_COMPACTED', absorbedDeleteSetRows: 0 });

    const rows = await readTailRows(database);

    expect(rows).toEqual([{ seq: 2, acked: 0, quarantined: 0, bytes: expect.any(Number) }]);
    // Ни одна строка пары с непустым delete set не имеет `acked = 1`.
    expect(await rowsWithAckedDeleteSet(database)).toEqual([]);
  });

  it('compacts the same tail when the deletion is absent (control for compaction)', async () => {
    const database = await openDatabase();
    const scene = buildDeleteSetScene();

    await seedNote(database);
    await seedSnapshot(database, { state: scene.base, etag: '"ncb1.guard"' });
    await appendIncrements(database, [scene.insertion]);

    const result = await runCompaction(database, scene.durableStateVector);

    // Страж не запрещает компакцию вообще: без delete set тот же путь работает и
    // DS-строки не создаёт.
    expect(result).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      coveredUpdates: 1,
      uncoveredUpdates: 0,
      deletedRows: 1,
      appliedSeqAfter: 1,
      deleteSetRowSeq: null,
      deleteSetCreated: false,
    });
    expect(await readTailRows(database)).toEqual([]);
  });
});

describe('AC1: критерий не ослаблен (страж формы, а не поведения)', () => {
  /** Исходники двух мест, где решается «покрыто» и «что компактить». */
  const criterionSource = readFileSync(new URL('../durableStateVector.ts', import.meta.url), 'utf8')
    .replace(/\s+/g, ' ');
  const compactionSource = readFileSync(new URL('../compaction.ts', import.meta.url), 'utf8')
    .replace(/\s+/g, ' ');

  it('decides coveredness in one place, by the structures half', () => {
    // Один разбор `Y.diffUpdate` даёт обе половины, и половина «структуры» —
    // отдельное поле, а не конъюнкция: иначе строка с удалением не покрывается
    // никогда и компакция мертва (дефект § E4).
    expect(criterionSource).toContain('structuresCovered: shape.structures === 0');
    expect(criterionSource).toContain('deleteSetCovered: shape.deleteSetClients === 0');
  });

  it('keeps the hypothesis "structures covered = covered" out of the compaction criterion', () => {
    // Критерий компакции — только половина «структуры». Если сюда вернётся
    // конъюнкция целиком, компакция снова откажет всему хвосту из-за delete set.
    expect(compactionSource).toContain(
      'readUpdateCoverage(merged, input.durableStateVector).structuresCovered',
    );
    expect(compactionSource).not.toContain('isCoveredByDurableStateVector');
    expect(compactionSource).not.toContain('isEmptyUpdate');
  });

  it('adds no option that ignores deletions and no threshold', () => {
    // «Игнорировать удаления» и порог — это уже другой критерий: первый
    // выбрасывает delete set (нарушает AD-5), второй делает подтверждение
    // вероятностным. Ни одного из трёх вариантов ослабления здесь быть не должно.
    for (const source of [criterionSource, compactionSource]) {
      expect(source).not.toMatch(/ignore[_-]?delet|skip[_-]?delete|without[_-]?delet/i);
      expect(source).not.toMatch(/threshold|maxUncovered/i);
    }
  });
});

/** Байты строки tail'а по `seq` — проверка содержимого носителя. */
async function readCarrierUpdate(database: Db, seq: number): Promise<Uint8Array> {
  const rows = await database.driver.getAll<{ update: unknown }>(
    'SELECT "update" FROM yjs_updates WHERE note_id = ? AND generation = ? AND seq = ?',
    ['note-1', GENERATION, seq],
  );
  const value = rows[0]?.update;

  if (!(value instanceof Uint8Array)) {
    throw new Error('fixture: yjs_updates.update is not a BLOB');
  }

  return value;
}

/** Строки пары, у которых непустой delete set уже подтверждён — обязано быть пусто. */
async function rowsWithAckedDeleteSet(database: Db): Promise<readonly number[]> {
  const rows = await database.driver.getAll<{ seq: number; update: unknown }>(
    'SELECT seq, "update" FROM yjs_updates WHERE note_id = ? AND generation = ? AND acked = 1',
    ['note-1', GENERATION],
  );

  return rows
    .filter((row) => row.update instanceof Uint8Array && carriesOnlyDeleteSet(row.update))
    .map((row) => row.seq);
}

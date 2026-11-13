/**
 * Страж delete set в компакции (E3H-S5, AC1; AD-5, AD-34, AD-44).
 *
 * Что охраняется. Покрытие tail'а доказывается только тогда, когда в
 * `Y.diffUpdate(update, durableStateVector)` нет **ни одной структуры, ни одного
 * удаления**. `Y.diffUpdate` переносит delete set апдейта целиком, даже если
 * state vector покрывает все его структуры: по state vector нельзя доказать, что
 * сервер удаление видел. Схлопнуть такую строку — выбросить единственную копию
 * правки (AD-5, AD-34). Этот файл падает, если критерий начнут ослаблять:
 * «игнорировать удаления», ввести порог или засчитывать покрытие по структурам.
 *
 * Почему нужна контрольная пара. Первый апдейт (только delete set) обязан быть
 * не покрыт, второй (та же вставка без удаления) — покрыт **тем же** DV. Без
 * контроля тест проходил бы и на «дырявом» DV, то есть доказывал бы не то:
 * отказ был бы вызван неполным state vector'ом, а не удалением.
 *
 * Ничего не подменяется: ни критерий в `durableStateVector.ts` (этот файл его
 * только читает и проверяет), ни порог, ни база. Сценарии идут на настоящем
 * SQLite: «строки не подтверждены, снапшот не перезаписан» — свойства
 * транзакции, а не заглушки.
 */

import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { TEXT_ROOT } from '../../document/schema';
import { isEmptyUpdate, isCoveredByDurableStateVector } from '../durableStateVector';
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
  /** Инкремент удаления: нуль структур, один клиент delete set (не покрыт DV). */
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

describe('AC1: покрытие по структурам не покрывает удаление', () => {
  it('keeps the delete set in Y.diffUpdate and reports the update as uncovered', () => {
    const scene = buildDeleteSetScene();
    const diff = Y.decodeUpdate(Y.diffUpdate(scene.deletion, scene.durableStateVector));

    // Апдейт состоит из одного удаления: структур нет, клиент delete set есть.
    expect(diff.structs).toHaveLength(0);
    expect(diff.ds.clients.size).toBeGreaterThan(0);

    // «Пусто» — это ноль структур **и** ноль удалений: удаление не пустота.
    expect(isEmptyUpdate(scene.deletion)).toBe(false);
    expect(isCoveredByDurableStateVector(scene.deletion, scene.durableStateVector)).toBe(false);
  });

  it('covers the same insertion without the deletion (control for the DV)', () => {
    const scene = buildDeleteSetScene();

    // Тот же DV, та же база, отличие только в удалении: если покрыта вставка,
    // отказ выше вызван именно delete set, а не дырявым state vector'ом.
    expect(isCoveredByDurableStateVector(scene.insertion, scene.durableStateVector)).toBe(true);
  });
});

describe('AC1: компакция при delete set не подтверждает и не пишет', () => {
  it('refuses DV_DOES_NOT_COVER and leaves rows, snapshot and applied_seq intact', async () => {
    const database = await openDatabase();
    const scene = buildDeleteSetScene();

    await seedNote(database);
    await seedSnapshot(database, { state: scene.base, etag: '"ncb1.guard"' });
    await appendIncrements(database, [scene.insertion, scene.deletion]);

    const snapshotBefore = await readSnapshotRow(database);
    const result = await runCompaction(database, scene.durableStateVector);

    expect(result).toMatchObject({
      compacted: false,
      reason: 'DV_DOES_NOT_COVER',
      generation: GENERATION,
      maxSeq: 2,
      coveredUpdates: 2,
      // Вставка покрыта, удаление — нет: ровно одна строка не подтверждена.
      uncoveredUpdates: 1,
      deletedRows: 0,
      appliedSeqBefore: 0,
      appliedSeqAfter: 0,
    });

    // Ни одна строка не получила `acked`, ни одна не удалена.
    expect((await readTailRows(database)).map(({ seq, acked, quarantined }) => ({
      seq,
      acked,
      quarantined,
    }))).toEqual([
      { seq: 1, acked: 0, quarantined: 0 },
      { seq: 2, acked: 0, quarantined: 0 },
    ]);

    const snapshotAfter = await readSnapshotRow(database);

    expect(snapshotAfter?.state).toEqual(snapshotBefore?.state);
    expect(snapshotAfter?.appliedSeq).toBe(0);
    expect(snapshotAfter?.etag).toBe('"ncb1.guard"');
    expect(snapshotAfter?.lastUsedAt).toBe(snapshotBefore?.lastUsedAt);
  });

  it('compacts the same tail when the deletion is absent (control for compaction)', async () => {
    const database = await openDatabase();
    const scene = buildDeleteSetScene();

    await seedNote(database);
    await seedSnapshot(database, { state: scene.base, etag: '"ncb1.guard"' });
    await appendIncrements(database, [scene.insertion]);

    const result = await runCompaction(database, scene.durableStateVector);

    // Страж не запрещает компакцию вообще: без delete set тот же путь работает.
    expect(result).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      coveredUpdates: 1,
      uncoveredUpdates: 0,
      deletedRows: 1,
      appliedSeqAfter: 1,
    });
    expect(await readTailRows(database)).toEqual([]);
  });
});

describe('AC1: критерий покрытия не ослаблен', () => {
  /** Исходник критерия: единственное место, где решается «покрыто». */
  const source = readFileSync(new URL('../durableStateVector.ts', import.meta.url), 'utf8')
    .replace(/\s+/g, ' ');

  it('keeps both halves of the emptiness test in one condition', () => {
    // Порог, «только структуры» или «только удаления» — это уже другой критерий,
    // и такой тест обязан упасть раньше, чем правка уедет в CI.
    expect(source).toContain('decoded.structs.length === 0 && decoded.ds.clients.size === 0');
  });

  it('adds no option that ignores deletions and no threshold', () => {
    expect(source).not.toMatch(/ignore[_-]?delet|skip[_-]?delete|without[_-]?delet/i);
    expect(source).not.toMatch(/threshold|maxUncovered/i);
  });
});

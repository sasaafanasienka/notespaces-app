/**
 * DS-строка: одна, переиспользуемая, неподтверждённая (E5-S1, AC2, AC3, AC5, AC8).
 *
 * Что проверяется и почему именно здесь. `deleteSetGuard.test.ts` стережёт
 * инвариант («delete set не выбрасывается и не получает `acked`»), а этот файл —
 * механику одной строки: сколько их остаётся, чей номер становится носителем,
 * что происходит со второй и третьей структурной правкой, что бывает, когда
 * структур нет вовсе, и что падение на записи DS-строки откатывает всё.
 *
 * Главное правило, ради которого файл существует: **DS-строка не впитывается в
 * снапшот и не поднимает `applied_seq`** ни при каком `seq`. Ошибка здесь
 * возвращает `DV_DOES_NOT_COVER` навсегда (самоблокировка), поэтому «второй DV
 * снова компактит» — не украшение, а основной сценарий.
 *
 * Всё на настоящем SQLite и настоящем Yjs: откат, `acked`, нумерация и delete set —
 * свойства транзакции и содержимого, а не заглушек. Ни текста заметки, ни байтов
 * апдейта, ни delete set в вывод не попадает (AD-39): только счётчики и номера.
 */

import { readdirSync, readFileSync } from 'node:fs';

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { quarantine } from '../../tail/tailRepository';
import { carriesOnlyDeleteSet } from '../durableStateVector';
import {
  appendIncrements,
  buildDeleteSetFixture,
  deleteSetOf,
  failingDriver,
  readSnapshotRow,
  readTailRows,
  readUpdateAt,
  runCompaction,
  seedNote,
  seedSnapshot,
  stateVectorAfter,
  tracingDriver,
  GENERATION,
  NOTE_ID,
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

describe('AC2: нет pending DS-строк — остаток вставляется одной строкой', () => {
  it('inserts the remainder with the next seq, acked = 0 and the same delete set', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base, etag: '"ncb1.ds"' });
    await appendIncrements(database, [fixture.mixed]);

    const result = await runCompaction(database, fixture.afterMixed);

    expect(result).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      maxSeq: 1,
      coveredUpdates: 1,
      uncoveredUpdates: 0,
      deletedRows: 1,
      appliedSeqBefore: 0,
      appliedSeqAfter: 1,
      // Носителя не было: строка вставлена с `max(max(seq), applied_seq) + 1`.
      deleteSetRowSeq: 2,
      deleteSetCreated: true,
      absorbedDeleteSetRows: 0,
    });
    expect(result.deleteSetElements).toBeGreaterThan(0);
    expect(result.deleteSetBytes).toBe(result.tailBytesAfter);

    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked, quarantined }) => ({ seq, acked, quarantined }))).toEqual([
      { seq: 2, acked: 0, quarantined: 0 },
    ]);

    const carrier = await readUpdateAt(database, 2);

    expect(Y.decodeUpdate(carrier).structs).toHaveLength(0);
    expect(carriesOnlyDeleteSet(carrier)).toBe(true);
    expect(Y.equalDeleteSets(deleteSetOf(carrier), deleteSetOf(fixture.mixed))).toBe(true);

    // Структуры впитаны в снапшот, `applied_seq` — high-water структур.
    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.appliedSeq).toBe(1);
    expect(snapshot !== null && Y.decodeUpdate(snapshot.state).structs.length > 0).toBe(true);
  });

  it('creates no row when the tail has no deletion at all', async () => {
    const database = await openDatabase();
    const doc = new Y.Doc();

    doc.getText('title').insert(0, 'без удалений');
    const base = Y.encodeStateAsUpdate(doc);
    const title = doc.getText('title');

    title.insert(title.length, '!');
    const increment = Y.encodeStateAsUpdate(doc, Y.encodeStateVector(doc));
    doc.destroy();

    await seedNote(database);
    await seedSnapshot(database, { state: base });
    await appendIncrements(database, [increment]);

    const result = await runCompaction(database, stateVectorAfter(base, []));

    expect(result).toMatchObject({ compacted: true, reason: 'COMPACTED', deletedRows: 1 });
    expect(result.deleteSetRowSeq).toBeNull();
    expect(result.deleteSetCreated).toBe(false);
    expect(await readTailRows(database)).toEqual([]);
  });
});

describe('AC3: DS-строка переиспользуется, второй не появляется', () => {
  it('compacts again on the second DV and rewrites the same row', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base });
    await appendIncrements(database, [fixture.mixed]);

    const first = await runCompaction(database, fixture.afterMixed);

    expect(first.deleteSetRowSeq).toBe(2);

    const carrierAfterFirst = await readUpdateAt(database, 2);

    // Приходит структурная строка и DV, покрывающий её структуры.
    await appendIncrements(database, [fixture.structural1]);

    const secondDv = stateVectorAfter(fixture.base, [fixture.mixed, fixture.structural1]);
    const second = await runCompaction(database, secondDv);

    // Анти-самоблокировка: снова COMPACTED, а не DV_DOES_NOT_COVER.
    expect(second).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      maxSeq: 3,
      coveredUpdates: 1,
      deletedRows: 1,
      appliedSeqAfter: 3,
      deleteSetRowSeq: 2,
      deleteSetCreated: false,
      absorbedDeleteSetRows: 0,
    });

    const carrierAfterSecond = await readUpdateAt(database, 2);

    // Та же строка: тот же `seq`, объединённый delete set, `acked = 0`.
    expect(carriesOnlyDeleteSet(carrierAfterSecond)).toBe(true);
    expect(
      Y.equalDeleteSets(
        deleteSetOf(carrierAfterSecond),
        Y.mergeDeleteSets([
          deleteSetOf(carrierAfterFirst),
          deleteSetOf(fixture.structural1),
        ]),
      ),
    ).toBe(true);

    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked }) => ({ seq, acked }))).toEqual([{ seq: 2, acked: 0 }]);

    // Третий проход — то же самое: DS-строка одна, `applied_seq` растёт по структурам.
    await appendIncrements(database, [fixture.structural2]);

    const thirdDv = stateVectorAfter(fixture.base, [
      fixture.mixed,
      fixture.structural1,
      fixture.structural2,
    ]);
    const third = await runCompaction(database, thirdDv);

    expect(third).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      appliedSeqAfter: 4,
      deleteSetRowSeq: 2,
      absorbedDeleteSetRows: 0,
    });
    expect((await readTailRows(database)).map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 2, acked: 0 },
    ]);
  });

  it('does nothing at all on a repeated DV without new rows', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base });
    await appendIncrements(database, [fixture.mixed]);

    await runCompaction(database, fixture.afterMixed);

    const bytesBefore = (await readTailRows(database))[0]?.bytes;
    const trace: string[] = [];
    const again = await runCompaction(database, fixture.afterMixed, {
      driver: tracingDriver(database.driver, trace),
    });

    // Истинный no-op: ни транзакции, ни записи.
    expect(again).toMatchObject({
      compacted: false,
      reason: 'ALREADY_COMPACTED',
      absorbedDeleteSetRows: 0,
      deleteSetRowSeq: 2,
    });
    expect(trace).toEqual([]);
    expect((await readTailRows(database))[0]?.bytes).toBe(bytesBefore);
  });
});

describe('AC4: DS-строка ниже high-water не покрывается и не подтверждается', () => {
  it('keeps a low-seq delete set row out of coverage, out of ack and out of merged', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base });
    // seq 1 — структуры, seq 2 — чистое удаление, seq 3 и 4 — структуры.
    await appendIncrements(database, [
      fixture.mixed,
      fixture.deletion,
      fixture.structural1,
      fixture.structural2,
    ]);

    const dv = stateVectorAfter(fixture.base, [
      fixture.mixed,
      fixture.structural1,
      fixture.structural2,
    ]);
    const result = await runCompaction(database, dv);

    // `maxSeq` — high-water структурных строк: DS-строка seq 2 его не задаёт и в
    // `covered` не входит, поэтому `coveredUpdates` = 3, а не 4.
    expect(result).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      maxSeq: 4,
      coveredUpdates: 3,
      deletedRows: 3,
      appliedSeqAfter: 4,
      deleteSetRowSeq: 2,
    });

    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked, quarantined }) => ({ seq, acked, quarantined }))).toEqual([
      { seq: 2, acked: 0, quarantined: 0 },
    ]);

    // Следующий проход: покрывать нечего, DS-строка цела и по-прежнему `acked = 0`.
    const next = await runCompaction(database, dv);

    expect(next).toMatchObject({
      compacted: false,
      reason: 'ALREADY_COMPACTED',
      maxSeq: 0,
      coveredUpdates: 0,
      appliedSeqBefore: 4,
      appliedSeqAfter: 4,
      absorbedDeleteSetRows: 0,
    });
    expect((await readTailRows(database)).map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 2, acked: 0 },
    ]);
  });
});

describe('AC2 edge: хвост из одних DS-строк сводится без структурной работы', () => {
  it('collapses delete set rows to one and leaves snapshot and applied_seq alone', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base, etag: '"ncb1.ds"' });
    await appendIncrements(database, [fixture.deletion, fixture.deletion2]);

    const snapshotBefore = await readSnapshotRow(database);
    const dv = stateVectorAfter(fixture.base, [fixture.deletion, fixture.deletion2]);
    const result = await runCompaction(database, dv);

    // Структурной работы нет — результат честно говорит об этом, но строки сведены.
    expect(result).toMatchObject({
      compacted: false,
      reason: 'ALREADY_COMPACTED',
      maxSeq: 0,
      coveredUpdates: 0,
      deletedRows: 0,
      appliedSeqBefore: 0,
      appliedSeqAfter: 0,
      deleteSetRowSeq: 2,
      deleteSetCreated: false,
      absorbedDeleteSetRows: 1,
    });

    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked, quarantined }) => ({ seq, acked, quarantined }))).toEqual([
      { seq: 2, acked: 0, quarantined: 0 },
    ]);

    const carrier = await readUpdateAt(database, 2);

    expect(
      Y.equalDeleteSets(
        deleteSetOf(carrier),
        Y.mergeDeleteSets([deleteSetOf(fixture.deletion), deleteSetOf(fixture.deletion2)]),
      ),
    ).toBe(true);

    // Снапшот и `applied_seq` не изменились: структур не было.
    const snapshotAfter = await readSnapshotRow(database);

    expect(snapshotAfter?.state).toEqual(snapshotBefore?.state);
    expect(snapshotAfter?.appliedSeq).toBe(0);
    expect(snapshotAfter?.etag).toBe('"ncb1.ds"');

    // Повторный DV — истинный no-op.
    const trace: string[] = [];
    const again = await runCompaction(database, dv, {
      driver: tracingDriver(database.driver, trace),
    });

    expect(again).toMatchObject({ reason: 'ALREADY_COMPACTED', absorbedDeleteSetRows: 0 });
    expect(trace).toEqual([]);
  });
});

describe('AC3 edge: карантинная DS-строка не сливается', () => {
  it('leaves a quarantined delete set row untouched and creates its own carrier', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base });
    await appendIncrements(database, [fixture.mixed, fixture.deletion, fixture.deletion2]);

    // seq 2 — карантин (AD-35): материал решения пользователя, а не контент.
    await quarantine(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      seqs: [2],
      reason: 'GENERATION_MISMATCH',
    });

    const quarantinedBefore = await readUpdateAt(database, 2);
    const result = await runCompaction(database, fixture.afterMixed);

    expect(result).toMatchObject({
      compacted: true,
      reason: 'COMPACTED',
      maxSeq: 1,
      coveredUpdates: 1,
      deletedRows: 1,
      appliedSeqAfter: 1,
      // Носитель — pending DS-строка с наибольшим `seq` (3), карантинная (2) не в счёт.
      deleteSetRowSeq: 3,
      absorbedDeleteSetRows: 0,
    });

    const rows = await readTailRows(database);

    expect(rows.map(({ seq, acked, quarantined }) => ({ seq, acked, quarantined }))).toEqual([
      { seq: 2, acked: 0, quarantined: 1 },
      { seq: 3, acked: 0, quarantined: 0 },
    ]);
    // Карантинная строка не переписана и не удалена.
    expect(await readUpdateAt(database, 2)).toEqual(quarantinedBefore);
  });
});

describe('AC2: падение на записи DS-строки откатывает всю транзакцию', () => {
  it('rolls back everything when the insert of the delete set row fails', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base, etag: '"ncb1.ds"' });
    await appendIncrements(database, [fixture.mixed]);

    await expect(
      runCompaction(database, fixture.afterMixed, {
        driver: failingDriver(database.driver, /INSERT INTO yjs_updates/),
      }),
    ).rejects.toThrow('injected compaction failure');

    // Откат целиком: `acked` прежние, снапшот и `applied_seq` прежние, DS-строки нет.
    expect((await readTailRows(database)).map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 1, acked: 0 },
    ]);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.state).toEqual(fixture.base);
    expect(snapshot?.appliedSeq).toBe(0);
    expect(snapshot?.etag).toBe('"ncb1.ds"');
  });

  it('rolls back everything when the rewrite of the carrier fails', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base });
    // seq 1 — структуры, seq 2 — DS-строка: носитель уже есть, будет UPDATE.
    await appendIncrements(database, [fixture.mixed, fixture.deletion]);

    const carrierBefore = await readUpdateAt(database, 2);

    await expect(
      runCompaction(database, fixture.afterMixed, {
        driver: failingDriver(database.driver, /UPDATE yjs_updates SET "update"/),
      }),
    ).rejects.toThrow('injected compaction failure');

    expect((await readTailRows(database)).map(({ seq, acked }) => ({ seq, acked }))).toEqual([
      { seq: 1, acked: 0 },
      { seq: 2, acked: 0 },
    ]);
    expect(await readUpdateAt(database, 2)).toEqual(carrierBefore);

    const snapshot = await readSnapshotRow(database);

    expect(snapshot?.state).toEqual(fixture.base);
    expect(snapshot?.appliedSeq).toBe(0);
  });
});

describe('AC8: ни колонки-флага, ни миграции', () => {
  it('keeps the DS-flag-free columns in yjs_updates (E11-S4 adds only publication)', async () => {
    const database = await openDatabase();
    const columns = await database.driver.getAll<{ name: string }>(
      "PRAGMA table_info('yjs_updates')",
    );

    expect(columns.map(({ name }) => name)).toEqual([
      'note_id',
      'generation',
      'seq',
      'update',
      'acked',
      'quarantined',
      // Publication state is not a delete-set proof or compaction ack; the
      // DS row is still identified by its content, not by a flag column.
      'published',
      // E11-S7's explicit offline-draft flag is not a delete-set flag either.
      'draft',
    ]);
  });

  it('adds no migration file for the delete set row', () => {
    // Список миграций — часть схемы: новая строка здесь означала бы, что DS-строка
    // получила колонку или таблицу, а этого поправка AD-34 не требует.
    // `0004_outbox.ts` — миграция очереди намерения (E6-S2, AD-29): она не трогает
    // `yjs_updates` (шесть колонок, проверено выше) и DS-строку не переносит.
    // `0005_access_revocations.ts` — маркер барьера (E6-S5, AD-32): отдельная
    // таблица из трёх колонок, `yjs_updates` и DS-строки не касается.
    //
    // Переписано в E7-S1: список вырос на две миграции эпика расписаний —
    // `0006_schedules.ts` и `0007_occurrences.ts`. Обе добавляют свои таблицы и
    // `yjs_updates` не трогают (проверено ниже по содержимому), поэтому
    // утверждение AC8 остаётся прежним: под DS-строку миграции нет.
    // `0008_workspaces.ts` — справочник папок: снова отдельная таблица,
    // `yjs_updates` и DS-строку не касается.
    const files = readdirSync(new URL('../../../storage/migrations/', import.meta.url))
      .filter((name) => name.endsWith('.ts'))
      .sort();

    expect(files).toEqual([
      '0001_init.ts',
      '0002_yjs_snapshot.ts',
      '0003_yjs_updates.ts',
      '0004_outbox.ts',
      '0005_access_revocations.ts',
      '0006_schedules.ts',
      '0007_occurrences.ts',
      '0008_workspaces.ts',
      '0009_saved_revisions.ts',
      '0010_offline_drafts.ts',
      'index.ts',
      'migrate.ts',
    ]);

    // Ни одна новая миграция не касается tail'а и DS-строки: они добавляют
    // `schedules`/`occurrences`/`workspaces`, а не колонку или таблицу под
    // delete set.
    // `0009_saved_revisions.ts` (E11-S4) adds durable savedRevision and the
    // publication flag; it does not add a delete-set flag or delete set proof.
    // It intentionally touches `yjs_updates` (publication column), so it is
    // checked separately below instead of the "no yjs_updates" guard.
    for (const name of ['0006_schedules.ts', '0007_occurrences.ts', '0008_workspaces.ts']) {
      const source = readFileSync(
        new URL(`../../../storage/migrations/${name}`, import.meta.url),
        'utf8',
      );

      expect(source).not.toContain('yjs_updates');
      expect(source).not.toContain('yjs_snapshot');
    }

    const savedRevisions = readFileSync(
      new URL('../../../storage/migrations/0009_saved_revisions.ts', import.meta.url),
      'utf8',
    );
    expect(savedRevisions).toContain('published');
    expect(savedRevisions).not.toContain('delete_set');
    expect(savedRevisions).not.toContain('ds_row');

    // `0010_offline_drafts.ts` (E11-S7) adds the explicit offline-draft flag and
    // metadata table; it does not introduce a delete-set flag or proof.
    const offlineDrafts = readFileSync(
      new URL('../../../storage/migrations/0010_offline_drafts.ts', import.meta.url),
      'utf8',
    );
    expect(offlineDrafts).toContain('draft INTEGER');
    expect(offlineDrafts).not.toContain('delete_set');
    expect(offlineDrafts).not.toContain('ds_row');
  });

  it('carries no second rule that identifies a delete set row', () => {
    // Опознание — только `carriesOnlyDeleteSet` в `compaction/durableStateVector.ts`.
    // Второй признак (колонка, флаг, локальное правило) разошёлся бы с ним молча.
    const dirs = ['../../tail/', '../'];

    for (const dir of dirs) {
      const files = readdirSync(new URL(dir, import.meta.url)).filter(
        (name) => name.endsWith('.ts') && !name.endsWith('.test.ts'),
      );

      for (const file of files) {
        const source = readFileSync(new URL(`${dir}${file}`, import.meta.url), 'utf8');

        expect(source).not.toMatch(/is_delete_set|isDeleteSet|delete_set_flag/);
      }
    }
  });
});


describe('AC5: generation-скоуп DS-строки не меняется (AD-35)', () => {
  it('does not absorb or touch a delete set row of another generation', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base });
    // DS-строка чужой generation: пара скоупится, и её видит только она.
    await appendIncrements(database, [fixture.deletion2], { generation: GENERATION + 1 });

    const foreignBefore = await readTailRows(database, { generation: GENERATION + 1 });
    const result = await runCompaction(database, fixture.full);

    // Структур в нашей generation нет, своих DS-строк тоже — сводить нечего.
    expect(result).toMatchObject({
      compacted: false,
      reason: 'ALREADY_COMPACTED',
      deleteSetRowSeq: null,
      absorbedDeleteSetRows: 0,
    });

    const foreignAfter = await readTailRows(database, { generation: GENERATION + 1 });

    expect(foreignAfter).toEqual(foreignBefore);
    expect(foreignAfter.map(({ acked }) => acked)).toEqual([0]);
  });
});

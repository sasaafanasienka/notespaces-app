import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { encodeSyncUpdate } from '@/protocol/sync';
import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { isCoveredByDurableStateVector, isEmptyUpdate } from '../compaction/durableStateVector';
import { openNoteDocument } from '../document/open';
import { readSnapshot } from '../snapshot/snapshotRepository';
import { receiveRemoteUpdate } from '../tail/incoming';
import type { TitleWriter } from '../title/titleWriter';
import {
  GENERATION,
  NOTE_ID,
  buildDocument,
  buildIncrementAfter,
  openFrom,
  readSnapshotRow,
  readTailRows,
  runCompaction,
  seedNote,
  seedSnapshot,
} from '../compaction/__tests__/support';

/**
 * Интеграция tail + компакции + карантина на одной базе (E3-S7, AC6; AD-34,
 * AD-35).
 *
 * S4 и S5 проверены по отдельности; здесь важен их стык, где ошибка видна только
 * целиком:
 * 1. входящий апдейт (**S4**) персистится в `yjs_updates` и применяется;
 * 2. «отправлено» ничего не компактит — единственный вход компакции (**S5**) это
 *    `DURABLE_STATE_VECTOR`;
 * 3. DV подтверждает покрытые строки (`acked = 1`), переносит их в снапшот,
 *    поднимает `applied_seq` и удаляет — в этом порядке и одной транзакцией;
 * 4. апдейт, пришедший **после** DV, остаётся непокрытым (`seq > applied_seq`) и
 *    не удаляется;
 * 5. апдейт чужой generation уходит в карантин, снапшот байт-в-байт не меняется,
 *    строки сохраняются;
 * 6. открытие после компакции эквивалентно «снапшот + оставшийся tail»:
 *    `diffUpdate` пуст в обе стороны.
 *
 * Настоящая SQLite (`openTestDatabase`), настоящий `Y.Doc`, часы подставлены.
 */

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Писатель заголовка-фейк: тест проверяет tail и снапшот, а не `notes.title`. */
function fakeTitleWriter(): TitleWriter {
  return {
    schedule() {
      // Заголовок в этом сценарии не проверяется.
    },
    async flush() {
      // Нечего сбрасывать.
    },
    dispose() {
      // Нечего освобождать.
    },
  };
}

/** Документ, собранный из базы (снапшот + некарантинный tail). */
async function openDocument(database: Db): Promise<Y.Doc> {
  const opened = await openNoteDocument(
    { noteId: NOTE_ID, generation: GENERATION, noteType: 'TEXT' },
    { openDatabase: openFrom(database) },
  );

  return opened.doc;
}

/** Принимает инкремент через путь S4 — как это делает движок на входящий кадр. */
async function receive(
  database: Db,
  doc: Y.Doc,
  update: Uint8Array,
  generation = GENERATION,
) {
  return receiveRemoteUpdate(
    {
      noteId: NOTE_ID,
      generation,
      update: encodeSyncUpdate(update),
      doc,
    },
    { openDatabase: openFrom(database), titleWriter: fakeTitleWriter() },
  );
}

/** Нормализованное представление документа: без порядка операций и байтов. */
function normalized(doc: Y.Doc): unknown {
  return {
    title: doc.getText('title').toString(),
    body: doc.getXmlFragment('body').toString(),
    meta: doc.getMap('meta').toJSON(),
  };
}

describe('AC6: update → DV → compaction on one database', () => {
  it('compacts only on DV, keeps the late update uncovered and reopens equivalently', async () => {
    const database = await openDatabase();
    const fixture = buildDocument(['За', 'мет', 'ка']);

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base, etag: '"ncb1.seed"' });

    const doc = await openDocument(database);

    try {
      // S4: три входящих апдейта — durable before apply.
      for (const increment of fixture.increments) {
        expect(await receive(database, doc, increment)).toMatchObject({ applied: true });
      }

      // «Отправлено» — не основание для компакции: строки лежат acked = 0,
      // снапшот не тронут, applied_seq = 0.
      expect(await readTailRows(database)).toMatchObject([
        { seq: 1, acked: 0, quarantined: 0 },
        { seq: 2, acked: 0, quarantined: 0 },
        { seq: 3, acked: 0, quarantined: 0 },
      ]);
      expect((await readSnapshotRow(database))?.appliedSeq).toBe(0);
      expect((await readSnapshotRow(database))?.state).toEqual(fixture.base);

      // DV: state vector серверного документа, впитавшего всё.
      const server = new Y.Doc();
      Y.applyUpdate(server, fixture.base);
      for (const increment of fixture.increments) {
        Y.applyUpdate(server, increment);
      }
      const dv = Y.encodeStateVector(server);
      server.destroy();

      const result = await runCompaction(database, dv);

      expect(result).toMatchObject({
        compacted: true,
        reason: 'COMPACTED',
        coveredUpdates: 3,
        deletedRows: 3,
        appliedSeqBefore: 0,
        appliedSeqAfter: 3,
        tailBytesAfter: 0,
        uncoveredUpdates: 0,
      });

      // Порядок из AC6: acked → снапшот → applied_seq → удаление, и всё это
      // видно в итоговом состоянии базы.
      expect(await readTailRows(database)).toEqual([]);
      const snapshotAfterCompaction = await readSnapshotRow(database);
      expect(snapshotAfterCompaction?.appliedSeq).toBe(3);
      expect(snapshotAfterCompaction?.etag).toBe('"ncb1.seed"');

      const late = buildIncrementAfter(fixture, 'Поздний');

      expect(await receive(database, doc, late)).toEqual({ applied: true, seq: 4 });

      // Апдейт после DV не покрыт: applied_seq остался 3, строка не подтверждена
      // и не удалена — компакция её просто не видела.
      expect(await readTailRows(database)).toMatchObject([
        { seq: 4, acked: 0, quarantined: 0 },
      ]);
      expect((await readSnapshotRow(database))?.appliedSeq).toBe(3);
      expect((await readSnapshotRow(database))?.state).toEqual(
        snapshotAfterCompaction?.state,
      );

      // Открытие после компакции: «снапшот + оставшийся tail».
      const reopened = await openNoteDocument(
        { noteId: NOTE_ID, generation: GENERATION, noteType: 'TEXT' },
        { openDatabase: openFrom(database) },
      );

      expect(reopened.tailCount).toBe(1);
      expect(reopened.appliedSeq).toBe(4);

      // Эталон: все апдейты применены к основе вручную, в порядке `seq`.
      const reference = new Y.Doc();
      Y.applyUpdate(reference, fixture.base);
      for (const increment of fixture.increments) {
        Y.applyUpdate(reference, increment);
      }
      Y.applyUpdate(reference, late);

      expect(normalized(reopened.doc)).toEqual(normalized(reference));
      // `diffUpdate` пуст в обе стороны: ни структур, ни удалений.
      expect(
        isEmptyUpdate(
          Y.diffUpdate(Y.encodeStateAsUpdate(reference), Y.encodeStateVector(reopened.doc)),
        ),
      ).toBe(true);
      expect(
        isEmptyUpdate(
          Y.diffUpdate(Y.encodeStateAsUpdate(reopened.doc), Y.encodeStateVector(reference)),
        ),
      ).toBe(true);
      // Тот же смысл, но через функцию покрытия S5: документ покрыт и покрывает.
      expect(
        isCoveredByDurableStateVector(
          Y.encodeStateAsUpdate(reference),
          Y.encodeStateVector(reopened.doc),
        ),
      ).toBe(true);

      reopened.doc.destroy();
      reference.destroy();
    } finally {
      doc.destroy();
    }
  });

  it('quarantines a foreign generation and leaves the snapshot byte-identical', async () => {
    const database = await openDatabase();
    const fixture = buildDocument(['Раз', 'два']);

    await seedNote(database);
    await seedSnapshot(database, { state: fixture.base, etag: '"ncb1.quarantine"' });

    const doc = await openDocument(database);

    try {
      expect(await receive(database, doc, fixture.increments[0] as Uint8Array)).toMatchObject({
        applied: true,
      });
      expect(await receive(database, doc, fixture.increments[1] as Uint8Array)).toMatchObject({
        applied: true,
      });

      const snapshotBefore = await readSnapshot(database.driver, NOTE_ID, GENERATION);
      expect(snapshotBefore).not.toBeNull();

      // Чужая generation: generation передаётся вместе с байтами, в кадре её нет
      // (AD-35), поэтому несовпадение видно только в этом сравнении.
      const foreign = await receive(
        database,
        doc,
        buildIncrementAfter(fixture, 'Чужое'),
        GENERATION + 1,
      );

      expect(foreign).toEqual({
        applied: false,
        quarantined: true,
        seq: 1,
        reason: 'GENERATION_MISMATCH',
      });

      // Снапшот не тронут байт-в-байт, включая etag.
      const snapshotAfter = await readSnapshot(database.driver, NOTE_ID, GENERATION);
      expect(snapshotAfter?.state).toEqual(snapshotBefore?.state);
      expect(snapshotAfter?.etag).toBe('"ncb1.quarantine"');

      // Строки сохранены: две чистые текущей generation и одна карантинная чужой.
      expect(await readTailRows(database)).toMatchObject([
        { seq: 1, acked: 0, quarantined: 0 },
        { seq: 2, acked: 0, quarantined: 0 },
      ]);
      expect(await readTailRows(database, { generation: GENERATION + 1 })).toMatchObject([
        { seq: 1, acked: 0, quarantined: 1 },
      ]);

      // И документ не изменился: чужой апдейт не применён.
      const reference = new Y.Doc();
      Y.applyUpdate(reference, fixture.base);
      Y.applyUpdate(reference, fixture.increments[0] as Uint8Array);
      Y.applyUpdate(reference, fixture.increments[1] as Uint8Array);
      expect(normalized(doc)).toEqual(normalized(reference));
      reference.destroy();
    } finally {
      doc.destroy();
    }
  });
});

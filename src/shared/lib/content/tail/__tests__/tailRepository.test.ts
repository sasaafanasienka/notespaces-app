/**
 * Репозиторий durable tail'а (AC2; AD-5, AD-25, AD-34).
 *
 * Проверяется настоящий SQLite (`openTestDatabase`: миграция v3, WAL, тот же
 * драйвер, что в приложении). Интересует именно то, чего нельзя проверить на
 * заглушке: сериализация `seq` под параллельными вызовами, порядок чтения по
 * `seq` и то, что `deleteAcked` не трогает неотправленное и карантинное.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import type { Db } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  appendUpdate,
  deleteAcked,
  listPending,
  markAcked,
  quarantine,
  readQuarantinedUpdates,
  readTail,
  deleteAbsorbedInTransaction,
  writeDeleteSetRowInTransaction,
} from '../tailRepository';
import {
  markSnapshotAppliedInTransaction,
  writeSnapshot,
} from '../../snapshot/snapshotRepository';
import {
  buildDeleteSetFixture,
  deleteSetOf,
  tracingDriver,
} from '../../compaction/__tests__/support';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Отличимые байты апдейта: один и тот же текст в разных документах не равен. */
function updateBytes(label: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText('title').insert(0, label);

  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();

  return bytes;
}

function seqRange(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index + 1);
}

describe('appendUpdate: seq без дублей и дыр (AC2)', () => {
  it('starts at 1 and counts per (note_id, generation)', async () => {
    const database = await openDatabase();

    expect(
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 3,
        update: updateBytes('one'),
      }),
    ).toBe(1);
    expect(
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 3,
        update: updateBytes('two'),
      }),
    ).toBe(2);

    // Другая generation и другая заметка нумеруются независимо.
    expect(
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 4,
        update: updateBytes('other generation'),
      }),
    ).toBe(1);
    expect(
      await appendUpdate(database.driver, {
        noteId: 'note-2',
        generation: 3,
        update: updateBytes('other note'),
      }),
    ).toBe(1);

    expect(
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 3,
        update: updateBytes('three'),
      }),
    ).toBe(3);
  });

  it('gives seq 1..20 under a Promise.all of twenty parallel appends (AC2)', async () => {
    const database = await openDatabase();
    const updates = seqRange(20).map((index) => updateBytes(`update-${index}`));

    const seqs = await Promise.all(
      updates.map((update) =>
        appendUpdate(database.driver, {
          noteId: 'note-parallel',
          generation: 3,
          update,
        }),
      ),
    );

    // Ни одного дубля и ни одной дыры: каждый вызов получил своё место в
    // очереди писателя, а `max(seq)` читался внутри той же транзакции.
    expect(new Set(seqs).size).toBe(20);
    expect([...seqs].sort((left, right) => left - right)).toEqual(seqRange(20));

    const rows = await readTail(database.driver, {
      noteId: 'note-parallel',
      generation: 3,
    });

    expect(rows.map(({ seq }) => seq)).toEqual(seqRange(20));
    // Байты не схлопнулись и не перепутались: двадцать разных апдейтов.
    expect(
      new Set(rows.map(({ update }) => Array.from(update).join(','))).size,
    ).toBe(20);
  });

  it('round-trips update bytes as a BLOB, including 0x00 (AC1, AC2)', async () => {
    const database = await openDatabase();
    const update = new Uint8Array([0x00, 0x00, 0x01, 0xff]);

    await appendUpdate(database.driver, { noteId: 'note-1', generation: 3, update });

    const rows = await database.driver.getAll<{ kind: string; bytes: number }>(
      'SELECT typeof("update") AS kind, length("update") AS bytes FROM yjs_updates',
    );
    const [row] = await readTail(database.driver, { noteId: 'note-1', generation: 3 });

    expect(rows[0]).toEqual({ kind: 'blob', bytes: 4 });
    expect(row?.update).toEqual(update);
    expect(row?.acked).toBe(false);
    expect(row?.quarantined).toBe(false);
  });

  it('writes a quarantined row in the same insert, without a second update (AC5)', async () => {
    const database = await openDatabase();

    const seq = await appendUpdate(database.driver, {
      noteId: 'note-1',
      generation: 4,
      update: updateBytes('stale'),
      quarantined: true,
    });

    const rows = await readTail(database.driver, { noteId: 'note-1', generation: 4 });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seq, quarantined: true, acked: false });
  });
});

describe('readTail: порядок по seq (AC2)', () => {
  it('returns rows ascending by seq and honours afterSeq', async () => {
    const database = await openDatabase();
    const updates = [updateBytes('a'), updateBytes('b'), updateBytes('c')];

    for (const update of updates) {
      await appendUpdate(database.driver, { noteId: 'note-1', generation: 3, update });
    }

    const all = await readTail(database.driver, { noteId: 'note-1', generation: 3 });
    const afterFirst = await readTail(database.driver, {
      noteId: 'note-1',
      generation: 3,
      afterSeq: 1,
    });

    expect(all.map(({ seq }) => seq)).toEqual([1, 2, 3]);
    expect(afterFirst.map(({ seq }) => seq)).toEqual([2, 3]);
    expect(afterFirst.map(({ update }) => update)).toEqual(updates.slice(1));
    expect(
      await readTail(database.driver, { noteId: 'note-1', generation: 4 }),
    ).toEqual([]);
  });
});

describe('appendUpdate: seq монотонен через компакцию (E3-S5, AC2)', () => {
  it('continues from applied_seq after compaction deleted every acked row', async () => {
    const database = await openDatabase();

    // Снапшот появляется вместе с tail'ом: без него «пол» нумерации — 0.
    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: updateBytes('snapshot base'),
      etag: null,
      lastUsedAt: 1,
    });

    for (const label of ['one', 'two', 'three']) {
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 3,
        update: updateBytes(label),
      });
    }

    // Компакция S5: acked → снапшот → applied_seq → удаление.
    await markAcked(database.driver, { noteId: 'note-1', generation: 3, seqs: [1, 2, 3] });
    await deleteAcked(database.driver, { noteId: 'note-1', generation: 3, seqs: [1, 2, 3] });
    await database.driver.withExclusiveTransaction(async (tx) => {
      await markSnapshotAppliedInTransaction(tx, {
        noteId: 'note-1',
        generation: 3,
        appliedSeq: 3,
        lastUsedAt: 2,
      });
    });

    // Tail пуст, `max(seq)` — NULL. Без «пола» из снапшота следующий апдейт
    // получил бы seq = 1 и выглядел бы уже впитанным снапшотом.
    expect(await readTail(database.driver, { noteId: 'note-1', generation: 3 })).toEqual([]);
    expect(
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 3,
        update: updateBytes('four'),
      }),
    ).toBe(4);
  });

  it('takes the higher of max(seq) and applied_seq', async () => {
    const database = await openDatabase();

    await writeSnapshot(database.driver, {
      noteId: 'note-1',
      generation: 3,
      state: updateBytes('snapshot base'),
      appliedSeq: 10,
      etag: null,
      lastUsedAt: 1,
    });

    // Живых строк нет: номер считается от applied_seq.
    expect(
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 3,
        update: updateBytes('eleven'),
      }),
    ).toBe(11);

    // Теперь max(seq) = 11 выше applied_seq = 10 — и номер идёт от максимума.
    expect(
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 3,
        update: updateBytes('twelve'),
      }),
    ).toBe(12);
  });
});

describe('listPending / markAcked / quarantine / deleteAcked (AC2)', () => {
  it('lists only rows with acked = 0 AND quarantined = 0', async () => {
    const database = await openDatabase();

    for (const label of ['one', 'two', 'three']) {
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 3,
        update: updateBytes(label),
      });
    }

    await markAcked(database.driver, { noteId: 'note-1', generation: 3, seqs: [1] });
    await quarantine(database.driver, {
      noteId: 'note-1',
      generation: 3,
      seqs: [2],
      reason: 'GENERATION_MISMATCH',
    });

    expect(
      (await listPending(database.driver, { noteId: 'note-1', generation: 3 })).map(
        ({ seq }) => seq,
      ),
    ).toEqual([3]);
  });

  it('marks acked without deleting the row', async () => {
    const database = await openDatabase();

    await appendUpdate(database.driver, {
      noteId: 'note-1',
      generation: 3,
      update: updateBytes('one'),
    });
    await markAcked(database.driver, { noteId: 'note-1', generation: 3, seqs: [1] });

    const rows = await readTail(database.driver, { noteId: 'note-1', generation: 3 });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ seq: 1, acked: true, quarantined: false });
    expect(await listPending(database.driver, { noteId: 'note-1', generation: 3 })).toEqual(
      [],
    );
  });

  it('quarantines rows, returns the reason and keeps them out of pending', async () => {
    const database = await openDatabase();

    await appendUpdate(database.driver, {
      noteId: 'note-1',
      generation: 3,
      update: updateBytes('one'),
    });

    const reason = await quarantine(database.driver, {
      noteId: 'note-1',
      generation: 3,
      seqs: [1],
      reason: 'NOTE_GENERATION_STALE',
    });

    expect(reason).toBe('NOTE_GENERATION_STALE');
    expect(await listPending(database.driver, { noteId: 'note-1', generation: 3 })).toEqual(
      [],
    );

    const quarantined = await readQuarantinedUpdates(database.driver, {
      noteId: 'note-1',
      generation: 3,
    });

    expect(quarantined.map(({ seq }) => seq)).toEqual([1]);
    expect(quarantined[0]?.quarantined).toBe(true);
  });

  it('deletes only acked and clean rows, never quarantined or unacked (AC2)', async () => {
    const database = await openDatabase();

    for (const label of ['one', 'two', 'three']) {
      await appendUpdate(database.driver, {
        noteId: 'note-1',
        generation: 3,
        update: updateBytes(label),
      });
    }

    await markAcked(database.driver, { noteId: 'note-1', generation: 3, seqs: [1] });
    await quarantine(database.driver, {
      noteId: 'note-1',
      generation: 3,
      seqs: [2],
      reason: 'GENERATION_MISMATCH',
    });

    // Список намеренно включает всё: удалиться должна только подтверждённая и
    // незакарантиненная строка.
    await deleteAcked(database.driver, {
      noteId: 'note-1',
      generation: 3,
      seqs: [1, 2, 3],
    });

    const rows = await readTail(database.driver, { noteId: 'note-1', generation: 3 });

    expect(rows.map(({ seq }) => seq)).toEqual([2, 3]);
    expect(rows.find(({ seq }) => seq === 2)?.quarantined).toBe(true);
    expect(rows.find(({ seq }) => seq === 3)?.acked).toBe(false);
  });

  it('does nothing for an empty seq list', async () => {
    const database = await openDatabase();

    await appendUpdate(database.driver, {
      noteId: 'note-1',
      generation: 3,
      update: updateBytes('one'),
    });

    await markAcked(database.driver, { noteId: 'note-1', generation: 3, seqs: [] });
    await deleteAcked(database.driver, { noteId: 'note-1', generation: 3, seqs: [] });
    expect(
      await quarantine(database.driver, {
        noteId: 'note-1',
        generation: 3,
        seqs: [],
        reason: 'SCHEMA_UNSUPPORTED',
      }),
    ).toBe('SCHEMA_UNSUPPORTED');

    const rows = await readTail(database.driver, { noteId: 'note-1', generation: 3 });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ acked: false, quarantined: false });
  });
});

describe('E5-S1 AC2: DS-строка пишется в транзакции вызывающего', () => {
  /** Заметка и generation для сценариев DS-строки. */
  const NOTE_ID = 'note-ds';
  const GENERATION = 1;

  it('inserts the row inside the caller transaction and opens no transaction of its own', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();
    const trace: string[] = [];
    const driver = tracingDriver(database.driver, trace);

    const write = await driver.withExclusiveTransaction(async (tx) =>
      writeDeleteSetRowInTransaction(tx, {
        noteId: NOTE_ID,
        generation: GENERATION,
        remainder: fixture.deletion,
        deleteSetRows: [],
      }),
    );

    // Номер — `max(max(seq), applied_seq) + 1`: пустая пара даёт 1.
    expect(write).toMatchObject({ created: true, carrierSeq: 1, absorbedSeqs: [] });
    expect(write?.bytes).toBe(fixture.deletion.length);
    // Одна эксклюзивная транзакция — транзакция вызывающего, не наша (AD-25).
    expect(trace.filter((tag) => tag === 'tx:begin')).toHaveLength(1);
    expect(trace).toContain('delete-set');

    const rows = await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION });

    expect(rows.map(({ seq, acked, quarantined }) => ({ seq, acked, quarantined }))).toEqual([
      { seq: 1, acked: false, quarantined: false },
    ]);
    expect(Y.equalDeleteSets(deleteSetOf(rows[0]?.update ?? new Uint8Array()), deleteSetOf(fixture.deletion))).toBe(true);
  });

  it('absorbs older delete set rows into the carrier with the highest seq', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();

    for (const update of [fixture.deletion, fixture.deletion2]) {
      await database.driver.withExclusiveTransaction(async (tx) =>
        writeDeleteSetRowInTransaction(tx, {
          noteId: NOTE_ID,
          generation: GENERATION,
          remainder: update,
          deleteSetRows: [],
        }),
      );
    }

    const before = await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION });

    expect(before.map(({ seq }) => seq)).toEqual([1, 2]);

    const write = await database.driver.withExclusiveTransaction(async (tx) => {
      const result = await writeDeleteSetRowInTransaction(tx, {
        noteId: NOTE_ID,
        generation: GENERATION,
        remainder: null,
        deleteSetRows: before,
      });

      // Удаление поглощённых — отдельный шаг вызывающего и всегда **после** записи
      // носителя: иначе падение между шагами потеряло бы delete set (AD-5).
      await deleteAbsorbedInTransaction(tx, {
        noteId: NOTE_ID,
        generation: GENERATION,
        seqs: result?.absorbedSeqs ?? [],
      });

      return result;
    });

    // Носитель — строка с наибольшим `seq`; вторая поглощена, её номер отдан наружу.
    expect(write).toMatchObject({ created: false, carrierSeq: 2, absorbedSeqs: [1] });

    const after = await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION });

    expect(after.map(({ seq, acked }) => ({ seq, acked }))).toEqual([{ seq: 2, acked: false }]);
    expect(
      Y.equalDeleteSets(
        deleteSetOf(after[0]?.update ?? new Uint8Array()),
        Y.mergeDeleteSets(before.map(({ update }) => deleteSetOf(update))),
      ),
    ).toBe(true);
  });

  it('returns null when there is nothing to write', async () => {
    const database = await openDatabase();
    const fixture = buildDeleteSetFixture();
    const trace: string[] = [];
    const driver = tracingDriver(database.driver, trace);

    // Ни DS-строк, ни остатка — писать нечего.
    const empty = await driver.withExclusiveTransaction(async (tx) =>
      writeDeleteSetRowInTransaction(tx, {
        noteId: NOTE_ID,
        generation: GENERATION,
        remainder: null,
        deleteSetRows: [],
      }),
    );

    expect(empty).toBeNull();

    // Одна строка уже содержит весь delete set — повторная запись была бы записью
    // ради записи (AC3: повторный DV — истинный no-op).
    const first = await driver.withExclusiveTransaction(async (tx) =>
      writeDeleteSetRowInTransaction(tx, {
        noteId: NOTE_ID,
        generation: GENERATION,
        remainder: fixture.deletion,
        deleteSetRows: [],
      }),
    );
    const rows = await readTail(database.driver, { noteId: NOTE_ID, generation: GENERATION });
    const traceAfterFirst = trace.length;
    const repeated = await driver.withExclusiveTransaction(async (tx) =>
      writeDeleteSetRowInTransaction(tx, {
        noteId: NOTE_ID,
        generation: GENERATION,
        remainder: null,
        deleteSetRows: rows,
      }),
    );

    expect(first?.created).toBe(true);
    expect(repeated).toBeNull();
    // На повторном вызове — ни одной записи `delete-set`: no-op без записи (AC3).
    expect(trace.slice(traceAfterFirst)).not.toContain('delete-set');
  });
});

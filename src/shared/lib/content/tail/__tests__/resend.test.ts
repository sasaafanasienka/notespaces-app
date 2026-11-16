/**
 * Переотправка неподтверждённого хвоста (E9-S5, AC1, AC2; AD-5, AD-30, AD-34,
 * AD-35).
 *
 * Настоящая SQLite (`openTestDatabase`) и настоящий Yjs, без сети и без
 * рендерера. Доказывается ровно то, что обещает модуль:
 * - порядок `seq` и те же байты, что лежат в строке;
 * - `acked` и `quarantined` строки не отправляются, чужая generation не читается;
 * - `send === false` останавливает очередь, и оставшиеся ждут следующего
 *   `connected` (никакого цикла и таймера);
 * - функция ничего не пишет: ни строк, ни флагов, ни `seq`;
 * - повторная переотправка тех же байтов идемпотентна на уровне Yjs;
 * - отказ чтения — типизированный исход `TAIL_READ_FAILED`, а не исключение.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import type { Db, SqlDriver } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import { resendPendingTail } from '../resend';
import { appendUpdate, markAcked, quarantine } from '../tailRepository';

const NOTE_ID = 'note-e9-s5';
const GENERATION = 3;
const OTHER_GENERATION = 4;

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Байты Yjs-апдейта с отличимым содержимым (в разных документах не равны). */
function updateBytes(label: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText('title').insert(0, label);

  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();

  return bytes;
}

/** Записывает апдейт в хвост пары и возвращает его `seq`. */
async function append(
  database: Db,
  label: string,
  options: { readonly generation?: number } = {},
): Promise<{ readonly seq: number; readonly update: Uint8Array }> {
  const update = updateBytes(label);

  const seq = await appendUpdate(database.driver, {
    noteId: NOTE_ID,
    generation: options.generation ?? GENERATION,
    update,
  });

  return { seq, update };
}

/** Состояние строк хвоста: доказательство, что проход ничего не записал. */
async function rowsOf(
  database: Db,
): Promise<readonly { seq: number; acked: number; quarantined: number; bytes: number }[]> {
  return database.driver.getAll(
    `SELECT seq, acked, quarantined, length("update") AS bytes
     FROM yjs_updates ORDER BY seq ASC`,
  );
}

function openWith(driver: SqlDriver): { openDatabase: () => Promise<{ driver: SqlDriver }> } {
  return { openDatabase: async () => ({ driver }) };
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return Buffer.from(left).equals(Buffer.from(right));
}

describe('resendPendingTail: порядок и байты (AC1)', () => {
  it('отправляет pending-строки пары в порядке seq ровно их байтами', async () => {
    const database = await openDatabase();
    const first = await append(database, 'one');
    const second = await append(database, 'two');
    const third = await append(database, 'three');
    const sent: Uint8Array[] = [];

    const outcome = await resendPendingTail(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        send: (bytes) => {
          sent.push(bytes);

          return true;
        },
      },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(outcome).toEqual({ ok: true, sent: 3, remaining: 0 });
    expect(sent.map((bytes) => Buffer.from(bytes).toString('base64'))).toEqual(
      [first, second, third].map((row) => Buffer.from(row.update).toString('base64')),
    );
    // `seq` растёт по порядку вставки: тот же порядок, что у `readTail`.
    expect([first.seq, second.seq, third.seq]).toEqual([1, 2, 3]);
  });

  it('сортирует по seq, даже если драйвер отдал строки в обратном порядке', async () => {
    const database = await openDatabase();
    await append(database, 'one');
    await append(database, 'two');
    await append(database, 'three');

    // Поддельный драйвер: только чтение и только в обратном порядке. Доказывает,
    // что порядок отправки задаёт модуль, а не удачная реализация драйвера.
    const reversing: SqlDriver = {
      exec: async () => undefined,
      run: async () => undefined,
      getAll: async <T>(sql: string, params?: readonly unknown[]): Promise<T[]> => {
        const rows = await database.driver.getAll<T>(sql, params as never);

        return [...rows].reverse();
      },
      withExclusiveTransaction: async (task) => task(reversing),
    };
    const sent: string[] = [];

    const outcome = await resendPendingTail(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        send: (bytes) => {
          const doc = new Y.Doc();
          Y.applyUpdate(doc, bytes);
          sent.push(doc.getText('title').toString());
          doc.destroy();

          return true;
        },
      },
      openWith(reversing),
    );

    expect(outcome).toEqual({ ok: true, sent: 3, remaining: 0 });
    expect(sent).toEqual(['one', 'two', 'three']);
  });
});

describe('resendPendingTail: что не отправляется (AC2)', () => {
  it('не отправляет подтверждённые и карантинные строки', async () => {
    const database = await openDatabase();
    const acked = await append(database, 'acked');
    const quarantined = await append(database, 'quarantined');
    const live = await append(database, 'live');

    await markAcked(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      seqs: [acked.seq],
    });
    await quarantine(database.driver, {
      noteId: NOTE_ID,
      generation: GENERATION,
      seqs: [quarantined.seq],
      reason: 'GENERATION_MISMATCH',
    });

    const sent: Uint8Array[] = [];

    const outcome = await resendPendingTail(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        send: (bytes) => {
          sent.push(bytes);

          return true;
        },
      },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(outcome).toEqual({ ok: true, sent: 1, remaining: 0 });
    expect(sent).toHaveLength(1);
    expect(sameBytes(sent[0] as Uint8Array, live.update)).toBe(true);
  });

  it('не отправляет строки чужой generation', async () => {
    const database = await openDatabase();
    const own = await append(database, 'own');
    await append(database, 'other generation', { generation: OTHER_GENERATION });

    const sent: Uint8Array[] = [];

    const outcome = await resendPendingTail(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        send: (bytes) => {
          sent.push(bytes);

          return true;
        },
      },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(outcome).toEqual({ ok: true, sent: 1, remaining: 0 });
    expect(sameBytes(sent[0] as Uint8Array, own.update)).toBe(true);
  });

  it('останавливается на первом false и оставляет остальные ждать connected', async () => {
    const database = await openDatabase();
    await append(database, 'one');
    await append(database, 'two');
    await append(database, 'three');
    const sent: Uint8Array[] = [];
    let calls = 0;

    const outcome = await resendPendingTail(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        send: (bytes) => {
          sent.push(bytes);
          calls += 1;

          // Первый кадр принят, второй — нет: дальше очередь не идёт.
          return calls === 1;
        },
      },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(outcome).toEqual({ ok: true, sent: 1, remaining: 2 });
    expect(sent).toHaveLength(2);
  });
});

describe('resendPendingTail: ничего не подтверждает (AC1, AC6)', () => {
  it('не меняет строки: ни числа, ни флагов, ни байтов', async () => {
    const database = await openDatabase();
    await append(database, 'one');
    await append(database, 'two');

    const before = await rowsOf(database);

    await resendPendingTail(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        send: () => true,
      },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    const after = await rowsOf(database);

    expect(after).toEqual(before);
    // Ни одна строка не подтверждена: `acked` ставит только компакция (AD-34).
    expect(after.map((row) => row.acked)).toEqual([0, 0]);
    expect(after.map((row) => row.quarantined)).toEqual([0, 0]);
  });

  it('повторная переотправка тех же байтов идемпотентна для Yjs', async () => {
    const database = await openDatabase();
    await append(database, 'one');
    await append(database, 'two');

    const remote = new Y.Doc();

    try {
      const firstPass = await resendPendingTail(
        { noteId: NOTE_ID, generation: GENERATION, send: () => true },
        { openDatabase: async () => ({ driver: database.driver }) },
      );
      const secondPass = await resendPendingTail(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          send: (bytes) => {
            Y.applyUpdate(remote, bytes);

            return true;
          },
        },
        { openDatabase: async () => ({ driver: database.driver }) },
      );

      expect(firstPass).toEqual({ ok: true, sent: 2, remaining: 0 });
      expect(secondPass).toEqual({ ok: true, sent: 2, remaining: 0 });

      const afterSecond = Buffer.from(Y.encodeStateAsUpdate(remote)).toString('base64');

      // Третий проход — те же байты: состояние сервера не меняется.
      await resendPendingTail(
        {
          noteId: NOTE_ID,
          generation: GENERATION,
          send: (bytes) => {
            Y.applyUpdate(remote, bytes);

            return true;
          },
        },
        { openDatabase: async () => ({ driver: database.driver }) },
      );

      expect(Buffer.from(Y.encodeStateAsUpdate(remote)).toString('base64')).toBe(afterSecond);
      // Порядок двух независимых клиентов Yjs определяет сам, а предмет проверки
      // — идемпотентность: второй и третий проходы не добавили ни одного
      // символа к состоянию сервера.
      expect(remote.getText('title').toString()).toHaveLength('onetwo'.length);
    } finally {
      remote.destroy();
    }
  });
});

describe('resendPendingTail: отказ чтения (AC1)', () => {
  it('возвращает типизированный исход и ничего не отправляет', async () => {
    const failing: SqlDriver = {
      exec: async () => undefined,
      run: async () => undefined,
      getAll: async () => {
        throw new Error('disk I/O error');
      },
      withExclusiveTransaction: async (task) => task(failing),
    };
    let sends = 0;

    const outcome = await resendPendingTail(
      {
        noteId: NOTE_ID,
        generation: GENERATION,
        send: () => {
          sends += 1;

          return true;
        },
      },
      openWith(failing),
    );

    // Причина чтения не пробрасывается: путь живёт в обработчике статуса, где
    // бросать нельзя, а вызывающий обязан увидеть, что прохода не было.
    expect(outcome).toEqual({ ok: false, code: 'TAIL_READ_FAILED' });
    expect(sends).toBe(0);
  });

  it('пустой хвост — успешный проход без отправок', async () => {
    const database = await openDatabase();

    const outcome = await resendPendingTail(
      { noteId: NOTE_ID, generation: GENERATION, send: () => true },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(outcome).toEqual({ ok: true, sent: 0, remaining: 0 });
  });
});

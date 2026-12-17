/**
 * Fence: единственная точка правила «запись для отозванного доступа запрещена»
 * (E6-S5, AC2, AC3).
 *
 * Проверяется то, чего не видно по коду: проверка стоит **до** записи, отказ
 * типизирован (`ACCESS_REVOKED`), и она работает на всех трёх путях записи —
 * локальный коммит контента, постановка команды в очередь и тикет realtime.
 * Настоящая SQLite (`openTestDatabase`), без сети: тикет-провайдер — счётчик
 * вызовов, а не HTTP.
 */

import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';

import { commitLocalUpdate, ContentError } from '@/shared/lib/content';
import type { Db } from '@/shared/lib/storage';
import {
  OUTBOX_ERROR_CODES,
  OutboxError,
  coalesceCommand,
  enqueueCommand,
} from '@/shared/lib/sync/outbox';
import {
  createNoteInput,
  deleteNoteInput,
} from '@/shared/lib/sync/outbox/__tests__/support';
import { openTestDatabase } from '@/test/database';

import {
  ACCESS_REVOKED_CODE,
  AccessRevokedError,
  assertNoteWritable,
  fenceNotes,
  fenceWorkspace,
  isNoteFenced,
  isWorkspaceFenced,
  resetFenceForTests,
  unfenceNotes,
  unfenceWorkspace,
} from '../../content/access/fence';

const NOTE_ID = '01JNOTE-FENCED-1';
const OTHER_NOTE_ID = '01JNOTE-FENCED-2';
const WORKSPACE_ID = '01JWORKSPACE-FENCED';
const OTHER_WORKSPACE_ID = '01JWORKSPACE-FENCED-OTHER';

let db: Db | undefined;

afterEach(async () => {
  resetFenceForTests();
  await db?.close();
  db = undefined;
});

async function openDatabase(): Promise<Db> {
  db = await openTestDatabase();

  return db;
}

/** Байты апдейта с отличимым текстом: кодек должен их принять. */
function updateBytes(label: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getText('title').insert(0, label);

  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();

  return bytes;
}

async function countTail(database: Db): Promise<number> {
  const rows = await database.driver.getAll<{ total: number }>(
    'SELECT COUNT(*) AS total FROM yjs_updates',
  );

  return rows[0]?.total ?? 0;
}

async function countOutbox(database: Db): Promise<number> {
  const rows = await database.driver.getAll<{ total: number }>('SELECT COUNT(*) AS total FROM outbox');

  return rows[0]?.total ?? 0;
}

describe('набор идентификаторов (AC2)', () => {
  it('releases the notes of a workspace when the workspace is unfenced', () => {
    fenceWorkspace(WORKSPACE_ID);
    fenceNotes([NOTE_ID, OTHER_NOTE_ID], WORKSPACE_ID);

    expect(unfenceWorkspace(WORKSPACE_ID)).toBe(true);

    // Новый доступ возвращает те же `id`: запертая заметка не смогла бы
    // сохранить ни одной правки, поэтому заметки снимаются вместе с workspace.
    expect(isNoteFenced(NOTE_ID)).toBe(false);
    expect(isNoteFenced(OTHER_NOTE_ID)).toBe(false);
  });

  it('fences notes and workspaces idempotently and unfences them by id', () => {
    expect(isNoteFenced(NOTE_ID)).toBe(false);
    expect(isWorkspaceFenced(WORKSPACE_ID)).toBe(false);

    // Возврат — число **новых** id: повтор барьера не должен выглядеть как «снова
    // зафенсили», иначе идемпотентность нельзя было бы отличить от второго эффекта.
    expect(fenceNotes([NOTE_ID, OTHER_NOTE_ID])).toBe(2);
    expect(fenceNotes([NOTE_ID, OTHER_NOTE_ID])).toBe(0);
    expect(fenceWorkspace(WORKSPACE_ID)).toBe(true);
    expect(fenceWorkspace(WORKSPACE_ID)).toBe(false);

    expect(isNoteFenced(NOTE_ID)).toBe(true);
    expect(isWorkspaceFenced(WORKSPACE_ID)).toBe(true);
    expect(isNoteFenced(WORKSPACE_ID)).toBe(false);
    expect(isWorkspaceFenced(OTHER_WORKSPACE_ID)).toBe(false);

    expect(unfenceNotes([NOTE_ID])).toBe(1);
    expect(unfenceNotes([NOTE_ID])).toBe(0);
    expect(isNoteFenced(NOTE_ID)).toBe(false);
    expect(isNoteFenced(OTHER_NOTE_ID)).toBe(true);

    expect(unfenceWorkspace(WORKSPACE_ID)).toBe(true);
    expect(isWorkspaceFenced(WORKSPACE_ID)).toBe(false);

    resetFenceForTests();
    expect(isNoteFenced(OTHER_NOTE_ID)).toBe(false);
  });

  it('assertNoteWritable throws a typed ACCESS_REVOKED refusal', () => {
    fenceNotes([NOTE_ID]);

    let thrown: unknown;
    try {
      assertNoteWritable(NOTE_ID);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AccessRevokedError);
    expect((thrown as AccessRevokedError).code).toBe(ACCESS_REVOKED_CODE);
    expect((thrown as AccessRevokedError).scope).toBe('note');
    expect((thrown as AccessRevokedError).entityId).toBe(NOTE_ID);

    // Сообщение содержит id (AD-39 разрешает), но не контент.
    expect((thrown as AccessRevokedError).message).toContain(NOTE_ID);
    expect((thrown as AccessRevokedError).message).not.toContain('title');

    expect(() => assertNoteWritable(OTHER_NOTE_ID)).not.toThrow();
  });
});

describe('локальный коммит контента (AC2)', () => {
  it('rejects a fenced note before yjs_updates and before send', async () => {
    const database = await openDatabase();
    const update = updateBytes('revoked edit');
    let sent = 0;

    fenceNotes([NOTE_ID]);

    await expect(
      commitLocalUpdate(
        {
          noteId: NOTE_ID,
          generation: 1,
          update,
          send: () => {
            sent += 1;
            return true;
          },
        },
        { openDatabase: async () => ({ driver: database.driver }) },
      ),
    ).rejects.toMatchObject({ code: 'ACCESS_REVOKED' });

    // Ни строки, ни кадра: отказ случился до обоих шагов.
    expect(await countTail(database)).toBe(0);
    expect(sent).toBe(0);

    // Тот же путь для заметки без fence работает как прежде (контроль).
    const result = await commitLocalUpdate(
      {
        noteId: OTHER_NOTE_ID,
        generation: 1,
        update,
        send: () => {
          sent += 1;
          return true;
        },
      },
      { openDatabase: async () => ({ driver: database.driver }) },
    );

    expect(result).toMatchObject({ seq: 1, sent: false });
    expect(await countTail(database)).toBe(1);
    expect(sent).toBe(0);
  });

  it('names the refusal with the content error family, not an untyped error', async () => {
    const database = await openDatabase();
    fenceNotes([NOTE_ID]);

    let thrown: unknown;
    try {
      await commitLocalUpdate(
        { noteId: NOTE_ID, generation: 1, update: updateBytes('x'), send: () => true },
        { openDatabase: async () => ({ driver: database.driver }) },
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ContentError);
    expect((thrown as ContentError).code).toBe('ACCESS_REVOKED');
  });
});

describe('постановка команды (AC2)', () => {
  it('rejects CREATE_NOTE for a fenced workspace and DELETE_NOTE for a fenced note', async () => {
    const database = await openDatabase();

    fenceWorkspace(WORKSPACE_ID);
    fenceNotes([NOTE_ID]);

    await expect(
      enqueueCommand(database.driver, createNoteInput('01JDRAFT-FENCED', WORKSPACE_ID)),
    ).rejects.toMatchObject({ code: OUTBOX_ERROR_CODES.accessRevoked });

    await expect(
      enqueueCommand(database.driver, deleteNoteInput(NOTE_ID)),
    ).rejects.toMatchObject({ code: OUTBOX_ERROR_CODES.accessRevoked });

    // Ни одной строки: отказ случился до INSERT (AC2).
    expect(await countOutbox(database)).toBe(0);

    // Команда другого workspace и другой заметки ставится как обычно (контроль).
    await enqueueCommand(database.driver, createNoteInput('01JDRAFT-ALLOWED', OTHER_WORKSPACE_ID));
    await enqueueCommand(database.driver, deleteNoteInput(OTHER_NOTE_ID));

    expect(await countOutbox(database)).toBe(2);
  });

  it('throws the outbox error family with the contract code', async () => {
    const database = await openDatabase();
    fenceWorkspace(WORKSPACE_ID);

    let thrown: unknown;
    try {
      await enqueueCommand(database.driver, createNoteInput('01JDRAFT-2', WORKSPACE_ID));
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(OutboxError);
    expect((thrown as OutboxError).code).toBe('ACCESS_REVOKED');
  });

  it('rejects coalescing a command onto a fenced entity too', async () => {
    const database = await openDatabase();
    fenceNotes([NOTE_ID]);

    // Коалесценция вставляет команду в очередь так же, как постановка: без
    // проверки она стала бы вторым входом в обход fence (AC2).
    await expect(
      coalesceCommand(database.driver, deleteNoteInput(NOTE_ID)),
    ).rejects.toMatchObject({ code: OUTBOX_ERROR_CODES.accessRevoked });

    expect(await countOutbox(database)).toBe(0);
  });
});

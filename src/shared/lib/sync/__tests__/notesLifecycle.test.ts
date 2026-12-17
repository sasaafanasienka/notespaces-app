/**
 * Жизненный цикл заметки: создание, удаление, восстановление, корзина,
 * `PURGING`/`PURGED` и `410` (E6-S8; AD-19, AD-24, AD-28, AD-46, AD-54, AD-55).
 *
 * Тесты идут на настоящей SQLite, `FakeTransport` и сценарном ответе push/pull:
 * сеть не поднимается, сокет не открывается (NFR2). Проверяется не «функция
 * вызвана», а состояние базы после неё: черновик живёт в outbox, `notes`
 * появляется только из `NOTE_UPSERT`, удаление скрывает строку, `TOMBSTONE`
 * переносит её в корзину, `PURGING`/`410` оставляют только идентификатор и флаг.
 */

import { describe, expect, it } from 'vitest';

import { applyNoteContent } from '@/shared/lib/content/document';
import type { SqlDriver } from '@/shared/lib/storage';
import { listByWorkspace, listTrash, upsertMany } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  applyRejectedNoteCommands,
  classifyNoteCommandFailure,
  createNote,
  deleteNote,
  listDrafts,
  listPendingDeleteIds,
  purgeNote,
  readDraftNote,
  restoreNote,
  type CreateNoteResult,
} from '../notes';
import { enqueueCommand, listByEntity, readCommand, OUTBOX_STATE } from '../outbox';
import { appliedResult, pushResponse } from './pushSupport';
import {
  noteUpsertChange,
  openPullFixture,
  pullPage,
  pullResponse,
  PURGE_AFTER,
  readNoteRow,
  tombstoneChange,
} from './pullSupport';
import { readSessionCursor, setCursor, openSessionFixture, TEST_USER_ID } from './sessionSupport';

const WORKSPACE_ID = '01JWORKSPACE0000000000000A';
const NOW = 1_760_000_000_000;

/** Заметка теста: та же форма, что приходит `NOTE_UPSERT`. */
function noteInput(noteId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: noteId,
    workspaceId: WORKSPACE_ID,
    type: 'TEXT',
    lifecycle: 'READY',
    noteGeneration: 1,
    contentSchemaVersion: 1,
    version: 1,
    createdBy: TEST_USER_ID,
    createdAt: '2026-11-14T10:00:00.000Z',
    updatedAt: '2026-11-14T10:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

async function tableCount(driver: SqlDriver, table: string): Promise<number> {
  const rows = await driver.getAll<{ total: number }>(`SELECT COUNT(*) AS total FROM ${table}`);

  return rows[0]?.total ?? 0;
}

async function closeDb(db: { close(): Promise<void> }): Promise<void> {
  await db.close();
}

describe('createNote: черновик из outbox (AC1, AD-24, AD-28)', () => {
  it('пишет документ, снапшот и CREATE_NOTE одной транзакцией, не трогая notes', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE0000000000000000NEW';
      const result = await createNote(db.driver, {
        workspaceId: WORKSPACE_ID,
        noteId,
        now: () => NOW,
      });

      const snapshots = await db.driver.getAll<{
        note_id: string;
        generation: number;
        applied_seq: number;
        etag: string | null;
        last_used_at: number;
      }>(
        'SELECT note_id, generation, applied_seq, etag, last_used_at FROM yjs_snapshot WHERE note_id = ?',
        [noteId],
      );

      expect(snapshots).toEqual([
        {
          note_id: noteId,
          generation: 1,
          applied_seq: 0,
          etag: null,
          last_used_at: NOW,
        },
      ]);

      const commands = await listByEntity(db.driver, noteId);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.type).toBe('CREATE_NOTE');
      expect(commands[0]?.state).toBe(OUTBOX_STATE.pending);
      expect(commands[0]?.commandId).toBe(result.commandId);

      // Payload — ровно то, что объявляет контракт: без `schedule` и без лишних полей.
     expect(JSON.parse(commands[0]?.payloadJson ?? '{}')).toEqual({
        commandId: result.commandId,
        type: 'CREATE_NOTE',
        workspaceId: WORKSPACE_ID,
        note: { id: noteId, type: 'TEXT', contentSchemaVersion: 1 },
      });

      expect(await tableCount(db.driver, 'notes')).toBe(0);

      const drafts = await listDrafts(db.driver, WORKSPACE_ID);
      expect(drafts).toEqual([
        {
          noteId,
          workspaceId: WORKSPACE_ID,
          noteType: 'TEXT',
          createdAtMs: NOW,
          generation: 1,
        },
      ]);
      expect(result.stateBytes).toBeGreaterThan(0);
    } finally {
      await closeDb(db);
    }
  });

  it('переживает рестарт: документ и команда на месте (AC1)', async () => {
    const { openPersistentDatabase } = await import('./pushSupport');
    const persistent = await openPersistentDatabase();
    const noteId = '01JNOTE000000000000000RST';

    try {
      await createNote(persistent.db.driver, { workspaceId: WORKSPACE_ID, noteId, now: () => NOW });

      const reopened = await persistent.reopen();

      expect(await listDrafts(reopened.driver, WORKSPACE_ID)).toHaveLength(1);
      expect(await tableCount(reopened.driver, 'yjs_snapshot')).toBe(1);
      expect(await tableCount(reopened.driver, 'outbox')).toBe(1);
    } finally {
      await persistent.close();
    }
  });

  it('повторное нажатие с тем же id не создаёт второй черновик', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000DUP';
      const first = await createNote(db.driver, { workspaceId: WORKSPACE_ID, noteId, now: () => NOW });
      const second = await createNote(db.driver, { workspaceId: WORKSPACE_ID, noteId, now: () => NOW });

      expect(second.commandId).toBe(first.commandId);
      expect(await tableCount(db.driver, 'outbox')).toBe(1);
      expect(await tableCount(db.driver, 'yjs_snapshot')).toBe(1);
    } finally {
      await closeDb(db);
    }
  });

  it('падение на вставке команды откатывает и снапшот: атомарность AC1', async () => {
    const { recordingDriver } = await import('./pullSupport');
    const db = await openTestDatabase();

    try {
      const recorder = recordingDriver(db.driver, {
        failOn: (sql) => sql.includes('INSERT INTO outbox'),
      });

      await expect(
        createNote(recorder.driver, {
          workspaceId: WORKSPACE_ID,
          noteId: '01JNOTE000000000000000TXN',
          now: () => NOW,
        }),
      ).rejects.toThrow();

      expect(await tableCount(db.driver, 'yjs_snapshot')).toBe(0);
      expect(await tableCount(db.driver, 'outbox')).toBe(0);
      expect(recorder.transactions).toBe(1);
    } finally {
      await closeDb(db);
    }
  });

  it('открывает черновик без строки notes и без тикета (AC2)', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000DRF';
      await createNote(db.driver, { workspaceId: WORKSPACE_ID, noteId, now: () => NOW });

      await expect(readDraftNote(db.driver, noteId)).resolves.toEqual({
        noteId,
        noteType: 'TEXT',
        generation: 1,
        draft: true,
      });

      // Подтверждённая заметка черновиком больше не считается.
      await upsertMany(db.driver, [noteInput(noteId)]);
      await expect(readDraftNote(db.driver, noteId)).resolves.toBeNull();
      expect(await listDrafts(db.driver, WORKSPACE_ID)).toEqual([]);
    } finally {
      await closeDb(db);
    }
  });

  it('чужая схема документа не применяется и не персистится (AC2, AD-43)', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000SCH';
      await createNote(db.driver, { workspaceId: WORKSPACE_ID, noteId, now: () => NOW });

      const rows = await db.driver.getAll<{ state: Uint8Array }>(
        'SELECT state FROM yjs_snapshot WHERE note_id = ?',
        [noteId],
      );
      const localState = rows[0]?.state ?? new Uint8Array();

      const applied = applyNoteContent({
        update: localState,
        noteType: 'TEXT',
        noteGeneration: 1,
        content: { noteGeneration: 1, schemaVersion: 2 },
      });

      expect(applied.ok).toBe(false);
      if (!applied.ok) expect(applied.reason).toBe('SCHEMA_UNSUPPORTED');

      // Снапшот остался локальным v1: чужой документ не записан (AC2, AD-43).
      const after = await db.driver.getAll<{ state: Uint8Array }>(
        'SELECT state FROM yjs_snapshot WHERE note_id = ?',
        [noteId],
      );
      expect(after[0]?.state.length).toBe(localState.length);
    } finally {
      await closeDb(db);
    }
  });
});

describe('deleteNote: намерение, скрытие и корзина (AC3)', () => {
  it('ставит DELETE_NOTE с baseVersion из проекции и скрывает строку', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000DEL';
      await upsertMany(db.driver, [noteInput(noteId, { version: 4 })]);

      const command = await deleteNote(db.driver, { noteId });

      expect(command?.type).toBe('DELETE_NOTE');
      expect(JSON.parse(command?.payloadJson ?? '{}')).toEqual({
        commandId: command?.commandId,
        type: 'DELETE_NOTE',
        noteId,
        baseVersion: 4,
      });

      expect(await listPendingDeleteIds(db.driver, WORKSPACE_ID)).toEqual([noteId]);
      // Пока команда не подтверждена, корзиной строка не стала (AC3).
      expect(await listTrash(db.driver)).toEqual({
        rows: [],
        nextCursor: null,
      });

      // Повтор не создаёт вторую команду.
      const again = await deleteNote(db.driver, { noteId });
      expect(again?.commandId).toBe(command?.commandId);
      expect(await listByEntity(db.driver, noteId)).toHaveLength(1);
    } finally {
      await closeDb(db);
    }
  });

  it('не удаляет заметку не в READY и не выдумывает команду', async () => {
    const db = await openTestDatabase();

    try {
      await upsertMany(db.driver, [noteInput('01JNOTE00000000000000TRS', { lifecycle: 'TOMBSTONED' })]);

      await expect(deleteNote(db.driver, { noteId: '01JNOTE00000000000000TRS' })).resolves.toBeNull();
      await expect(deleteNote(db.driver, { noteId: '01JNOTE00000000000000NON' })).resolves.toBeNull();
      expect(await tableCount(db.driver, 'outbox')).toBe(0);
    } finally {
      await closeDb(db);
    }
  });

  it('TOMBSTONE из pull переносит строку в корзину с purgeAfter из изменения', async () => {
    const noteId = '01JNOTE00000000000000TRB';
    const db = await openTestDatabase();

    try {
      await upsertMany(db.driver, [noteInput(noteId)]);
      await setCursor(db.driver, TEST_USER_ID, 'cursor-0');

      const fixture = await openPullFixture({
        db,
        steps: [
          pullResponse(
            pullPage({
              changes: [tombstoneChange({ changeId: 'change-tomb-1', noteId, version: 2 })],
              nextCursor: 'cursor-1',
            }),
          ),
        ],
      });

      const result = await fixture.run();

      expect(result.outcome).toBe('complete');

      const row = await readNoteRow(db, noteId);
      expect(row?.lifecycle).toBe('TOMBSTONED');
      const raw = JSON.parse(row?.raw_json ?? '{}') as { purgeAfter?: string };
      expect(raw.purgeAfter).toBe(PURGE_AFTER);

      const trash = await listTrash(db.driver);
      expect(trash.rows.map((note) => note.id)).toEqual([noteId]);
      expect(await listByWorkspace(db.driver, WORKSPACE_ID)).toEqual({
        rows: [],
        nextCursor: null,
      });

      // Курсор страницы записан, соседние строки не тронуты.
      expect((await readSessionCursor(db.driver, TEST_USER_ID)).cursor).toBe('cursor-1');
    } finally {
      await closeDb(db);
    }
  });
});

describe('restoreNote: возврат из корзины (AC4)', () => {
  it('ставит RESTORE_NOTE с текущей baseVersion и не дублирует команду', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000RES';
      await upsertMany(db.driver, [
        noteInput(noteId, { lifecycle: 'TOMBSTONED', version: 7 }),
      ]);

      const command = await restoreNote(db.driver, { noteId });

      expect(command?.type).toBe('RESTORE_NOTE');
      expect(JSON.parse(command?.payloadJson ?? '{}')).toEqual({
        commandId: command?.commandId,
        type: 'RESTORE_NOTE',
        noteId,
        baseVersion: 7,
      });

      const again = await restoreNote(db.driver, { noteId });
      expect(again?.commandId).toBe(command?.commandId);
      expect(await listByEntity(db.driver, noteId)).toHaveLength(1);

      // Восстановленная строка больше не восстанавливается (AC4).
      await upsertMany(db.driver, [noteInput(noteId, { lifecycle: 'READY', version: 8 })]);
      await expect(restoreNote(db.driver, { noteId })).resolves.toBeNull();
    } finally {
      await closeDb(db);
    }
  });

  it('PURGED не восстанавливается (AC5)', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000PRG';

      await upsertMany(db.driver, [noteInput(noteId)]);

      expect(await purgeNote(db.driver, noteId, () => NOW)).toBe(true);
      await expect(restoreNote(db.driver, { noteId })).resolves.toBeNull();
      expect(await tableCount(db.driver, 'outbox')).toBe(0);
    } finally {
      await closeDb(db);
    }
  });
});

describe('PURGING / PURGED и 410 (AC4, AC5; AD-46)', () => {
  it('NOTE_UPSERT PURGING вычищает контент и оставляет идентификатор и флаг', async () => {
    const noteId = '01JNOTE00000000000000PUR';
    const neighbourId = '01JNOTE00000000000000NB1';
    const db = await openTestDatabase();

    try {
      await upsertMany(db.driver, [
        noteInput(noteId, { version: 1 }),
        noteInput(neighbourId, { version: 1 }),
      ]);
      await db.driver.run(
        `INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at)
         VALUES (?, 1, ?, 0, NULL, ?)`,
        [noteId, new Uint8Array([1, 2, 3]), NOW],
      );
      await db.driver.run(
        `INSERT INTO yjs_updates (note_id, generation, seq, "update", acked, quarantined)
         VALUES (?, 1, 1, ?, 0, 0)`,
        [noteId, new Uint8Array([4, 5])],
      );
      await db.driver.run(
        'UPDATE notes SET title = ? WHERE id = ?',
        ['Заголовок', noteId],
      );

      await setCursor(db.driver, TEST_USER_ID, 'cursor-0');

      const fixture = await openPullFixture({
        db,
        steps: [
          pullResponse(
            pullPage({
              changes: [
                noteUpsertChange({
                  changeId: 'change-purging-1',
                  noteId,
                  version: 2,
                  lifecycle: 'PURGING',
                }),
              ],
              nextCursor: 'cursor-1',
            }),
          ),
        ],
      });

      expect((await fixture.run()).outcome).toBe('complete');

      const row = await readNoteRow(db, noteId);
      expect(row?.lifecycle).toBe('PURGED');
      expect(row?.title).toBeNull();
      expect(JSON.parse(row?.raw_json ?? '{}')).toEqual({ lifecycle: 'PURGED' });
      expect(await tableCount(db.driver, 'yjs_snapshot')).toBe(0);
      expect(await tableCount(db.driver, 'yjs_updates')).toBe(0);

      // Очистка не трогает соседнюю заметку и не меняет курсор.
      const neighbour = await readNoteRow(db, neighbourId);
      expect(neighbour?.lifecycle).toBe('READY');
      expect((await readSessionCursor(db.driver, TEST_USER_ID)).cursor).toBe('cursor-1');

      // PURGED не показывается ни в одном из списков (AD-46).
      expect((await listByWorkspace(db.driver, WORKSPACE_ID)).rows).toEqual([
        expect.objectContaining({ id: neighbourId }),
      ]);
      expect((await listTrash(db.driver)).rows).toEqual([]);
    } finally {
      await closeDb(db);
    }
  });

  it('410 GONE после push очищает заметку с маркером PURGED', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000GON';
      await upsertMany(db.driver, [noteInput(noteId, { version: 3 })]);
      await db.driver.run(
        `INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at)
         VALUES (?, 1, ?, 0, NULL, ?)`,
        [noteId, new Uint8Array([1]), NOW],
      );

      const command = await deleteNote(db.driver, { noteId });
      expect(command).not.toBeNull();

      const purged = await applyRejectedNoteCommands(
        db.driver,
        [
          {
            commandId: command?.commandId ?? '',
            type: 'DELETE_NOTE',
            status: 'REJECTED',
            duplicate: false,
            code: 'GONE',
            cascaded: 0,
          },
        ],
        () => NOW,
      );

      expect(purged).toBe(1);
      expect((await readNoteRow(db, noteId))?.lifecycle).toBe('PURGED');
      expect(await tableCount(db.driver, 'yjs_snapshot')).toBe(0);
      // Строка команды не исчезает: она терминальна и переживает рестарт (S3).
      expect(await tableCount(db.driver, 'outbox')).toBe(1);
    } finally {
      await closeDb(db);
    }
  });

  it('не-GONE отказ не очищает заметку', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000KEP';
      await upsertMany(db.driver, [noteInput(noteId, { version: 3 })]);
      const command = await deleteNote(db.driver, { noteId });

      const purged = await applyRejectedNoteCommands(db.driver, [
        {
          commandId: command?.commandId ?? '',
          type: 'DELETE_NOTE',
          status: 'REJECTED',
          duplicate: false,
          code: 'VALIDATION_FAILED',
          cascaded: 0,
        },
      ]);

      expect(purged).toBe(0);
      expect((await readNoteRow(db, noteId))?.lifecycle).toBe('READY');
    } finally {
      await closeDb(db);
    }
  });

  it('типизирует 409 и 410, а неизвестный код не выдаёт за известный', () => {
    expect(classifyNoteCommandFailure('CONFLICT')).toBe('conflict');
    expect(classifyNoteCommandFailure('METADATA_CONFLICT')).toBe('conflict');
    expect(classifyNoteCommandFailure('GONE')).toBe('gone');
    expect(classifyNoteCommandFailure('VALIDATION_FAILED')).toBe('unsupported');
    expect(classifyNoteCommandFailure(null)).toBe('unsupported');
  });

  it('очистка идемпотентна и не меняет соседнюю строку', async () => {
    const db = await openTestDatabase();

    try {
      const noteId = '01JNOTE00000000000000IDM';
      const neighbourId = '01JNOTE00000000000000IDN';
      await upsertMany(db.driver, [noteInput(noteId, { version: 2 }), noteInput(neighbourId)]);

      expect(await purgeNote(db.driver, noteId, () => NOW)).toBe(true);
      expect(await purgeNote(db.driver, noteId, () => NOW + 1000)).toBe(false);

      expect((await readNoteRow(db, neighbourId))?.lifecycle).toBe('READY');
    } finally {
      await closeDb(db);
    }
  });
});

describe('защита контента и prefetch (AC7; AD-54, AD-55)', () => {
  it('незавершённая команда защищает заметку от вытеснения', async () => {
    const db = await openTestDatabase();

    try {
      const { listEvictionCandidates } = await import('@/shared/lib/content/budget/candidates');
      const noteId = '01JNOTE00000000000000EVT';

      await upsertMany(db.driver, [noteInput(noteId)]);
      await db.driver.run(
        `INSERT INTO yjs_snapshot (note_id, generation, state, applied_seq, etag, last_used_at)
         VALUES (?, 1, ?, 0, NULL, ?)`,
        [noteId, new Uint8Array([1, 2]), NOW - 8 * 24 * 60 * 60 * 1000],
      );

      // Контроль: без команды заметка — кандидат (иначе тест ничего не доказывает).
      expect(await listEvictionCandidates(db.driver, { now: NOW })).toHaveLength(1);

      await enqueueCommand(db.driver, {
        type: 'DELETE_NOTE',
        noteId,
        baseVersion: 1,
      });

      expect(await listEvictionCandidates(db.driver, { now: NOW })).toEqual([]);
    } finally {
      await closeDb(db);
    }
  });

  // Prefetch-окно строится по проекции и не видит черновик: это проверяет
  // `entities/note/model/__tests__/notesListDrafts.test.ts` на той же сборке
  // окна, потому что `shared/lib` не имеет права импортировать `entities`.
});

describe('сквозной сценарий create → delete → trash → restore (AC8)', () => {
  it('проводит заметку по всему циклу, не отправляя команду дважды', async () => {
    const noteId = '01JNOTE00000000000000E2E';
    const fixture = await openSessionFixture();

    try {
      const { db, transport } = fixture;
      await setCursor(db.driver, TEST_USER_ID, 'cursor-0');

      const created: CreateNoteResult = await createNote(db.driver, {
        workspaceId: WORKSPACE_ID,
        noteId,
        now: () => NOW,
      });

      // 1. APPLIED + NOTE_UPSERT: строка появляется только из pull.
      const createCommand = await readCommand(db.driver, created.commandId);
      expect(createCommand?.state).toBe(OUTBOX_STATE.pending);

      transport.push(
        pushResponse([appliedResult(created.commandId, noteId, 1)]),
        pullResponse(
          pullPage({
            changes: [noteUpsertChange({ changeId: 'e2e-note-1', noteId, version: 1 })],
            nextCursor: 'cursor-1',
          }),
        ),
      );

      await fixture.run();

      expect((await readNoteRow(db, noteId))?.lifecycle).toBe('READY');
      expect(await listDrafts(db.driver, WORKSPACE_ID)).toEqual([]);
      expect((await readNoteRow(db, noteId))?.version).toBe(1);

      // 2. Удаление: команда скрывает строку, TOMBSTONE переносит её в корзину.
      const remove = await deleteNote(db.driver, { noteId });
      expect(await listPendingDeleteIds(db.driver, WORKSPACE_ID)).toEqual([noteId]);

      transport.push(
        pushResponse([appliedResult(remove?.commandId ?? '', noteId, 2)]),
        pullResponse(
          pullPage({
            changes: [tombstoneChange({ changeId: 'e2e-tomb-1', noteId, version: 2 })],
            nextCursor: 'cursor-2',
          }),
        ),
      );

      await fixture.run();

      expect((await readNoteRow(db, noteId))?.lifecycle).toBe('TOMBSTONED');
      expect(await listPendingDeleteIds(db.driver, WORKSPACE_ID)).toEqual([]);
      expect(
        (await listTrash(db.driver)).rows.map((row) => row.id),
      ).toEqual([noteId]);

      // 3. Восстановление: команда против текущей версии, затем READY из pull.
      const restore = await restoreNote(db.driver, { noteId });
      expect(JSON.parse(restore?.payloadJson ?? '{}')).toMatchObject({
        type: 'RESTORE_NOTE',
        noteId,
        baseVersion: 1,
      });

      transport.push(
        pushResponse([appliedResult(restore?.commandId ?? '', noteId, 3)]),
        pullResponse(
          pullPage({
            changes: [noteUpsertChange({ changeId: 'e2e-note-2', noteId, version: 3 })],
            nextCursor: 'cursor-3',
          }),
        ),
      );

      await fixture.run();

      expect((await readNoteRow(db, noteId))?.lifecycle).toBe('READY');
      expect(
        (await listByWorkspace(db.driver, WORKSPACE_ID)).rows.map((row) => row.id),
      ).toEqual([noteId]);

      // Ни одна команда не отправлена дважды: по одной строке каждого типа.
      const commands = await listByEntity(db.driver, noteId);
      expect(commands.map((command) => command.type)).toEqual([
        'CREATE_NOTE',
        'DELETE_NOTE',
        'RESTORE_NOTE',
      ]);
      expect(commands.every((command) => command.state === OUTBOX_STATE.applied)).toBe(true);
    } finally {
      await fixture.db.close();
    }
  }, 30_000);
});

describe('E11-S6: CREATING и NOTE_BUSY', () => {
  it('classifies NOTE_BUSY as a terminal busy failure', () => {
    expect(classifyNoteCommandFailure('NOTE_BUSY')).toBe('busy');
    expect(classifyNoteCommandFailure('GONE')).toBe('gone');
  });

  it('keeps a CREATING row as the creator draft and out of the READY list', async () => {
    const db = await openTestDatabase();

    try {
      const created = await createNote(db.driver, { workspaceId: WORKSPACE_ID, now: () => NOW });
      await upsertMany(db.driver, [
        noteInput(created.noteId, { lifecycle: 'CREATING', version: 1 }) as never,
      ]);

      const drafts = await listDrafts(db.driver, WORKSPACE_ID);
      expect(drafts.some((draft) => draft.noteId === created.noteId)).toBe(true);
      expect(await readDraftNote(db.driver, created.noteId)).toMatchObject({
        noteId: created.noteId,
        draft: true,
      });
      expect(await listByWorkspace(db.driver, WORKSPACE_ID)).toEqual({
        rows: [],
        nextCursor: null,
      });
    } finally {
      await closeDb(db);
    }
  });
});
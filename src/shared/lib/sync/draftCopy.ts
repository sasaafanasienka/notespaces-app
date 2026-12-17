/**
 * Копия локальной версии при конфликте (E11-S7, AC3; AD-58).
 *
 * Локальная версия никогда не сливается с серверной и не перезаписывает
 * оригинал: она становится отдельной обычной новой заметкой в том же
 * workspace/папке через существующий путь создания (`CREATE_NOTE` + первичный
 * снапшот + барьер первой версии S6). Специальной серверной операции копирования
 * нет, правил именования копии нет.
 *
 * Транзакция одна и эксклюзивная: durable-снапшот копии, команда создания и
 * отвязка локального хвоста/метки черновика от оригинала фиксируются вместе.
 * Падение до коммита оставляет черновик на месте, падение после — копия уже
 * durable; повторный вызов не создаёт вторую копию, потому что черновик уже
 * отвязан. Идентификатор копии заранее закреплён в `note_drafts` и переживает
 * повтор после падения.
 */

import { createUlid } from '../core/ulid';
import {
  detachLocalDraftInTransaction,
  readLocalDocumentStateInTransaction,
  readNoteDraft,
  setDraftCopyNoteIdInTransaction,
  writeSnapshotStateInTransaction,
} from '../content';
import type { SqlDriver } from '../storage';
import { notifyLocalCommit } from './localCommits';
import {
  buildOutboxCommand,
  insertCommandInTransaction,
} from './outbox';

export interface CreateDraftCopyInput {
  readonly noteId: string;
  readonly generation: number;
  readonly now?: () => number;
  readonly createId?: () => string;
}

export type CreateDraftCopyResult =
  | { readonly ok: true; readonly copyNoteId: string }
  | { readonly ok: false; readonly reason: 'NO_DRAFT' | 'COPY_FAILED' };

/** Создаёт обычную копию локальной версии и отвязывает её от оригинала. */
export async function createDraftCopy(
  driver: SqlDriver,
  input: CreateDraftCopyInput,
): Promise<CreateDraftCopyResult> {
  const scope = { noteId: input.noteId, generation: input.generation };
  const createId = input.createId ?? createUlid;
  const now = input.now ?? Date.now;

  const draft = await readNoteDraft(driver, scope);

  if (draft === null) {
    return { ok: false, reason: 'NO_DRAFT' };
  }

  // Идентификатор копии закрепляется до транзакции копирования: повтор после
  // падения использует тот же id, а не плодит новые заметки.
  let copyNoteId = draft.copyNoteId;

  if (copyNoteId === null) {
    copyNoteId = createId();
    await driver.withExclusiveTransaction(async (tx) => {
      await setDraftCopyNoteIdInTransaction(tx, scope, copyNoteId as string);
    });
  }

  try {
    const created = await driver.withExclusiveTransaction(async (tx) => {
      const current = await readNoteDraft(tx, scope);

      if (current === null) return null;
      if (current.copyNoteId === null) return null;

      const local = await readLocalDocumentStateInTransaction(tx, {
        noteId: input.noteId,
        generation: input.generation,
        noteType: current.noteType,
      });

      await writeSnapshotStateInTransaction(tx, {
        noteId: current.copyNoteId,
        generation: 1,
        state: local.state,
        lastUsedAt: now(),
      });

      const row = buildOutboxCommand(
        {
          type: 'CREATE_NOTE',
          workspaceId: current.workspaceId,
          note: {
            id: current.copyNoteId,
            type: current.noteType === 'CHECKLIST' ? 'CHECKLIST' : 'TEXT',
            contentSchemaVersion: 1,
          },
        },
        createId(),
      );

      await insertCommandInTransaction(tx, row);
      await detachLocalDraftInTransaction(tx, scope);

      return current.copyNoteId;
    });

    if (created === null) {
      return { ok: false, reason: 'NO_DRAFT' };
    }

    notifyLocalCommit('outbox');

    return { ok: true, copyNoteId: created };
  } catch {
    return { ok: false, reason: 'COPY_FAILED' };
  }
}

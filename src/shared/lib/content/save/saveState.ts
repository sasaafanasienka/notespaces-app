/**
 * Состояние сохранённой версии и приём `SAVED_UPDATE` (E11-S4, AC3, AC7;
 * AD-54, AD-57).
 *
 * `SAVED_UPDATE` несёт только сохранённый сервером апдейт, без durable state
 * vector. Поэтому он применяется как **сохранённая** версия: строка хвоста
 * получает `published = 1` и не попадает в следующий save-пакет, а
 * `savedRevision` двигается только вперёд.
 *
 * Локальный неподтверждённый хвост при этом не перезаписывается и не
 * смешивается с сохранённой версией: при его наличии `SAVED_UPDATE`
 * отклоняется как `LOCAL_UNPUBLISHED` (конфликт версий обрабатывается S7).
 * Идемпотентность обеспечивается ревизией: повтор/собственный broadcast не
 * применяется второй раз.
 */

import * as Y from 'yjs';

import { encodeSyncUpdate } from '../../../../protocol/sync';
import { openAppDatabase, readSavedRevision, type Db } from '../../storage';
import { decodeBase64 } from '../codec';
import { receiveRemoteUpdate } from '../tail/incoming';
import { countUnpublished } from '../tail/tailRepository';

export interface ReadNoteSaveStateInput {
  readonly noteId: string;
  readonly generation: number;
}

export interface ReadNoteSaveStateOptions {
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
}

export interface NoteSaveState {
  /** `null` — строка ревизии ещё не создавалась. */
  readonly savedRevision: number | null;
  readonly unpublishedCount: number;
}

/** Читает durable ревизию и число неопубликованных строк без чтения BLOB'ов. */
export async function readNoteSaveState(
  input: ReadNoteSaveStateInput,
  options: ReadNoteSaveStateOptions = {},
): Promise<NoteSaveState> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  const savedRevision = await readSavedRevision(db.driver, input);
  const unpublishedCount = await countUnpublished(db.driver, input);

  return { savedRevision, unpublishedCount };
}

export interface ReceiveSavedUpdateInput {
  readonly noteId: string;
  readonly generation: number;
  readonly savedRevision: number;
  /** Поле `update` кадра `SAVED_UPDATE` (канонический base64). */
  readonly update: string;
  readonly doc: Y.Doc;
}

export interface ReceiveSavedUpdateOptions {
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
}

export type ReceiveSavedUpdateOutcome =
  | { readonly applied: true; readonly savedRevision: number }
  | {
      readonly applied: false;
      readonly reason:
        | 'STALE_REVISION'
        | 'LOCAL_UNPUBLISHED'
        | 'INVALID_BASE64'
        | 'GENERATION_MISMATCH'
        | 'DOCUMENT_SCHEMA_INVALID'
        | 'DOCUMENT_TOO_LARGE'
        | 'INVALID_CONTENT_BODY';
    };

/**
 * Применяет `SAVED_UPDATE` как сохранённую версию текущей generation.
 *
 * Проверка локального хвоста и ревизии стоит до декодирования/применения:
 * наблюдатель без черновика видит новую версию сразу, а редактор с
 * неопубликованным остатком оставляет свою версию нетронутой.
 */
export async function receiveSavedUpdate(
  input: ReceiveSavedUpdateInput,
  options: ReceiveSavedUpdateOptions = {},
): Promise<ReceiveSavedUpdateOutcome> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  const scope = { noteId: input.noteId, generation: input.generation };
  const storedRevision = await readSavedRevision(db.driver, scope);

  if (storedRevision !== null && input.savedRevision <= storedRevision) {
    return { applied: false, reason: 'STALE_REVISION' };
  }

  const unpublished = await countUnpublished(db.driver, scope);

  if (unpublished > 0) {
    return { applied: false, reason: 'LOCAL_UNPUBLISHED' };
  }

  let updateBytes: Uint8Array;
  let syncMessage: Uint8Array;

  try {
    updateBytes = decodeBase64(input.update);
    syncMessage = encodeSyncUpdate(updateBytes);
  } catch {
    return { applied: false, reason: 'INVALID_BASE64' };
  }

  try {
    const result = await receiveRemoteUpdate(
      {
        noteId: input.noteId,
        generation: input.generation,
        update: syncMessage,
        doc: input.doc,
        savedRevision: input.savedRevision,
      },
      { openDatabase },
    );

    if (result.applied) {
      return { applied: true, savedRevision: input.savedRevision };
    }

    if ('rejected' in result) {
      return {
        applied: false,
        reason:
          result.reason === 'DOCUMENT_TOO_LARGE'
            ? 'DOCUMENT_TOO_LARGE'
            : 'DOCUMENT_SCHEMA_INVALID',
      };
    }

    if ('quarantined' in result) {
      return {
        applied: false,
        reason: result.reason === 'GENERATION_MISMATCH' ? 'GENERATION_MISMATCH' : 'DOCUMENT_SCHEMA_INVALID',
      };
    }

    return { applied: false, reason: 'INVALID_CONTENT_BODY' };
  } catch {
    return { applied: false, reason: 'INVALID_CONTENT_BODY' };
  }
}

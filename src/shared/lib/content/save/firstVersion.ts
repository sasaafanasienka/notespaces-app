/**
 * Подготовка первой сохранённой версии новой заметки (E11-S6, AC2; AD-58).
 *
 * Берётся полный локальный `Y.Doc` на момент фиксации (все накопленные правки),
 * кодируется state update и base64. Проверки те же, что у сохранения: схема v1,
 * предел документа и лимиты base64/update. Нарушение — типизированный отказ, при
 * котором локальный черновик остаётся на устройстве, а `READY` не наступает.
 */

import * as Y from 'yjs';

import { PROTOCOL_LIMITS } from '../../../config';
import { openAppDatabase, type Db } from '../../storage';
import { encodeBase64 } from '../codec';
import {
  DOCUMENT_SCHEMA_VERSION,
  readDocumentSchemaVersion,
} from '../document/schema';
import { listLocalUnpublished } from '../tail/tailRepository';
import { acceptSaveBatch, type AcceptSaveBatchResult } from './acceptSave';

export type PrepareFirstNoteVersionOutcome =
  | { readonly ok: true; readonly update: string }
  | {
      readonly ok: false;
      readonly code: 'DOCUMENT_SCHEMA_INVALID' | 'MESSAGE_TOO_LARGE';
    };

export interface FirstVersionScope {
  readonly noteId: string;
  readonly generation: number;
}

/** `seq` неопубликованного хвоста на момент фиксации первой версии. */
export async function readFirstVersionUnpublishedSeqs(
  scope: FirstVersionScope,
  options: { readonly openDatabase?: () => Promise<Pick<Db, 'driver'>> } = {},
): Promise<readonly number[]> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  // E11-S7: сюда входят и строки явного черновика 1.1.0 — первая версия
  // отправляет полный документ и должна погасить весь локальный хвост.
  const rows = await listLocalUnpublished(db.driver, scope);

  return rows.map((row) => row.seq);
}

export interface AcceptFirstNoteVersionInput extends FirstVersionScope {
  readonly savedRevision: number;
  readonly seqs: readonly number[];
  readonly stateVectorBase64?: string | null;
  /** `true` — погасить локальную метку черновика 1.1.0 (E11-S7). */
  readonly draft?: boolean;
}

/**
 * Принятая первая версия: durable savedRevision, публикация захваченного
 * префикса хвоста и компакция по state vector из ответа. Более поздние
 * локальные строки не помечаются и уходят обычным save-пакетом S4.
 */
export async function acceptFirstNoteVersion(
  input: AcceptFirstNoteVersionInput,
  options: { readonly openDatabase?: () => Promise<Pick<Db, 'driver'>> } = {},
): Promise<AcceptSaveBatchResult> {
  return acceptSaveBatch(
    {
      noteId: input.noteId,
      generation: input.generation,
      savedRevision: input.savedRevision,
      seqs: input.seqs,
      stateVectorBase64: input.stateVectorBase64 ?? null,
      ...(input.draft === true ? { draft: true } : {}),
    },
    options,
  );
}

export function prepareFirstNoteVersion(doc: Y.Doc): PrepareFirstNoteVersionOutcome {
  if (readDocumentSchemaVersion(doc) !== DOCUMENT_SCHEMA_VERSION) {
    return { ok: false, code: 'DOCUMENT_SCHEMA_INVALID' };
  }

  let update: Uint8Array;

  try {
    update = Y.encodeStateAsUpdate(doc);
  } catch {
    return { ok: false, code: 'DOCUMENT_SCHEMA_INVALID' };
  }

  if (
    update.length > PROTOCOL_LIMITS.maxEncodedDocumentBytes ||
    update.length > PROTOCOL_LIMITS.maxEncodedUpdateBytes
  ) {
    return { ok: false, code: 'MESSAGE_TOO_LARGE' };
  }

  const encoded = encodeBase64(update);

  if (encoded.length > PROTOCOL_LIMITS.maxSaveUpdateBase64Chars) {
    return { ok: false, code: 'MESSAGE_TOO_LARGE' };
  }

  return { ok: true, update: encoded };
}

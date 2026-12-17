/**
 * Сборка save-пакета из неопубликованного локального хвоста (E11-S4, AC2;
 * AD-34, AD-57).
 *
 * Пакет — **префикс** неопубликованного хвоста `(note_id, generation)` в
 * порядке `seq`: все строки до выбранной границы сливаются одним
 * `Y.mergeUpdates` и кодируются base64. Более поздние строки остаются в хвосте
 * и никогда не теряются: граница выбирается только по лимитам контракта.
 *
 * Почему лимиты проверяются до возврата пакета. `SaveBatchRequest.update`
 * ограничен `PROTOCOL_LIMITS.maxSaveUpdateBase64Chars`, декодированный апдейт —
 * `PROTOCOL_LIMITS.maxEncodedUpdateBytes`, документ — `PROTOCOL_LIMITS.maxEncodedDocumentBytes`.
 * Нарушение — типизированный `MESSAGE_TOO_LARGE`; сеть при этом не трогается,
 * строки хвоста остаются.
 */

import * as Y from 'yjs';

import { PROTOCOL_LIMITS } from '../../../config';
import type { SaveBatchRequest } from '../../../../protocol/frames';
import { openAppDatabase, type Db } from '../../storage';
import { encodeBase64 } from '../codec';
import { measureDocumentCopy } from '../document/measure';
import { listDraftUpdates, listUnpublished } from '../tail/tailRepository';

/** Вход сборки пакета: идентичность сессии и база сохранённой ревизии. */
export interface BuildSaveBatchInput {
  readonly noteId: string;
  readonly generation: number;
  readonly editSessionId: string;
  readonly fence: number;
  /** `savedRevision` из bootstrap/наблюдения/`SAVE_RESULT`, а не догадка. */
  readonly baseSavedRevision: number;
  readonly requestId: string;
  /** Документ для проверки предела документа; необязателен в тестах. */
  readonly doc?: Y.Doc;
  /**
   * `true` — собрать пакет из явного офлайн-черновика (E11-S7).
   *
   * Черновик применяется целиком одним пакетом: если весь хвост не помещается,
   * это типизированный `MESSAGE_TOO_LARGE`, а не молчаливый префикс.
   */
  readonly draft?: boolean;
}

/** Зависимости сборки: в тестах подменяются только открытие базы. */
export interface BuildSaveBatchOptions {
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
}

/** Собранный пакет вместе с границей хвоста (для пометки опубликованным). */
export interface SaveBatch {
  readonly request: SaveBatchRequest;
  /** Те же байты, что в `request.update`, без base64. */
  readonly update: Uint8Array;
  /** `seq` строк хвоста, вошедших в пакет. */
  readonly seqs: readonly number[];
  readonly base64Chars: number;
  readonly updateBytes: number;
}

/** Типизированный исход сборки (AD-38). */
export type BuildSaveBatchOutcome =
  | { readonly ok: true; readonly batch: SaveBatch }
  | { readonly ok: false; readonly code: 'NO_UNPUBLISHED_TAIL' }
  | {
      readonly ok: false;
      readonly code: 'MESSAGE_TOO_LARGE';
      readonly limitBytes: number;
      readonly actualBytes: number;
    }
  | { readonly ok: false; readonly code: 'TAIL_READ_FAILED' };

function encodedFits(update: Uint8Array): { readonly base64Chars: number } | null {
  if (update.length > PROTOCOL_LIMITS.maxEncodedUpdateBytes) {
    return null;
  }

  const base64Chars = encodeBase64(update).length;

  if (base64Chars > PROTOCOL_LIMITS.maxSaveUpdateBase64Chars) {
    return null;
  }

  return { base64Chars };
}

function mergeRows(rows: readonly { readonly update: Uint8Array }[], count: number): Uint8Array {
  return Y.mergeUpdates(rows.slice(0, count).map((row) => row.update));
}

/**
 * Собирает один save-пакет из самого длинного помещающегося префикса.
 *
 * Сначала пробуется весь неопубликованный хвост (обычный случай). Если он не
 * влезает, бинарным поиском ищется максимальная граница, а при неразрешимом
 * первом апдейте возвращается `MESSAGE_TOO_LARGE` без сети и без потери строк.
 */
export async function buildSaveBatch(
  input: BuildSaveBatchInput,
  options: BuildSaveBatchOptions = {},
): Promise<BuildSaveBatchOutcome> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  let rows: Awaited<ReturnType<typeof listUnpublished>>;

  try {
    const db = await openDatabase();
    rows = input.draft === true
      ? await listDraftUpdates(db.driver, {
          noteId: input.noteId,
          generation: input.generation,
        })
      : await listUnpublished(db.driver, {
          noteId: input.noteId,
          generation: input.generation,
        });
  } catch {
    return { ok: false, code: 'TAIL_READ_FAILED' };
  }

  if (rows.length === 0) {
    return { ok: false, code: 'NO_UNPUBLISHED_TAIL' };
  }

  if (input.doc !== undefined) {
    let documentBytes: number;

    try {
      documentBytes = measureDocumentCopy(input.doc);
    } catch {
      return { ok: false, code: 'TAIL_READ_FAILED' };
    }

    if (documentBytes > PROTOCOL_LIMITS.maxEncodedDocumentBytes) {
      return {
        ok: false,
        code: 'MESSAGE_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxEncodedDocumentBytes,
        actualBytes: documentBytes,
      };
    }
  }

  const tryCount = (count: number): { readonly update: Uint8Array; readonly base64Chars: number } | null => {
    try {
      const update = mergeRows(rows, count);
      const fit = encodedFits(update);

      return fit === null ? null : { update, base64Chars: fit.base64Chars };
    } catch {
      return null;
    }
  };

  let selectedCount = 0;
  let selected: { readonly update: Uint8Array; readonly base64Chars: number } | null = null;
  const all = tryCount(rows.length);

  if (all !== null) {
    selectedCount = rows.length;
    selected = all;
  } else if (input.draft === true) {
    // Черновик применяется только целиком: префикс здесь был бы тихой потерей
    // остатка, поэтому большой черновик — типизированный отказ.
    let actualBytes = 0;

    try {
      actualBytes = mergeRows(rows, rows.length).length;
    } catch {
      return { ok: false, code: 'TAIL_READ_FAILED' };
    }

    return {
      ok: false,
      code: 'MESSAGE_TOO_LARGE',
      limitBytes: PROTOCOL_LIMITS.maxSaveUpdateBase64Chars,
      actualBytes,
    };
  } else {
    // Первый апдейт сам по себе не помещается — остальное слать бессмысленно.
    const first = tryCount(1);

    if (first === null) {
      return {
        ok: false,
        code: 'MESSAGE_TOO_LARGE',
        limitBytes: PROTOCOL_LIMITS.maxSaveUpdateBase64Chars,
        actualBytes: rows[0]?.update.length ?? 0,
      };
    }

    let low = 1;
    let high = rows.length - 1;
    selectedCount = 1;
    selected = first;

    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = tryCount(mid);

      if (candidate !== null) {
        selectedCount = mid;
        selected = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
  }

  if (selected === null) {
    return { ok: false, code: 'TAIL_READ_FAILED' };
  }

  const updateBase64 = encodeBase64(selected.update);

  return {
    ok: true,
    batch: {
      request: {
        editSessionId: input.editSessionId,
        fence: input.fence,
        baseSavedRevision: input.baseSavedRevision,
        requestId: input.requestId,
        update: updateBase64,
      },
      update: selected.update,
      seqs: rows.slice(0, selectedCount).map((row) => row.seq),
      base64Chars: selected.base64Chars,
      updateBytes: selected.update.length,
    },
  };
}

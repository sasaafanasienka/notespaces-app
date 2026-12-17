/**
 * Подтверждение save-пакета (E11-S4, AC3, AC6, AC7; AD-34, AD-57).
 *
 * Один принятый `SAVE_RESULT SAVED` делает три разные вещи, и их нельзя
 * смешивать:
 * 1. двигает durable `savedRevision` — базу следующего сохранения;
 * 2. помечает ровно `seq` принятого префикса как `published = 1` — это
 *    состояние публикации, а не доказательство компакции (`acked` остаётся 0);
 * 3. если сервер прислал durable state vector, запускает компакцию **только по
 *    опубликованным строкам**. Более поздний локальный хвост остаётся
 *    `acked = 0` и не попадает под доказательство.
 *
 * Отказ/ошибка на шаге компакции не откатывает подтверждение: сервер уже
 * сохранил пакет, `savedRevision` и `published` durable. Компакцию можно
 * повторить следующим DV; повторная публикация уже принятых байт исключена.
 */

import { openAppDatabase, writeSavedRevisionInTransaction, type Db } from '../../storage';
import { decodeBase64 } from '../codec';
import { compactWithDurableStateVector } from '../compaction';
import { countUnpublished, markPublishedInTransaction } from '../tail/tailRepository';

/** Вход подтверждения: ровно принятый пакет и новая ревизия. */
export interface AcceptSaveBatchInput {
  readonly noteId: string;
  readonly generation: number;
  readonly savedRevision: number;
  /** `seq` префикса, вошедшего в принятый пакет. */
  readonly seqs: readonly number[];
  /** Durable state vector из `SAVE_RESULT SAVED` (base64), если он есть. */
  readonly stateVectorBase64?: string | null;
  /**
   * `true` — принят пакет явного офлайн-черновика (E11-S7): снимает его
   * локальную метку, а более поздние правки возвращает в обычный хвост.
   */
  readonly draft?: boolean;
}

export interface AcceptSaveBatchOptions {
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
}

export interface AcceptSaveBatchResult {
  readonly savedRevision: number;
  readonly publishedSeqs: readonly number[];
  readonly remainingUnpublished: number;
  /** `true` — компакция по state vector из ответа что-то выполнила. */
  readonly compacted: boolean;
}

export async function acceptSaveBatch(
  input: AcceptSaveBatchInput,
  options: AcceptSaveBatchOptions = {},
): Promise<AcceptSaveBatchResult> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();

  await db.driver.withExclusiveTransaction(async (tx) => {
    await writeSavedRevisionInTransaction(tx, {
      noteId: input.noteId,
      generation: input.generation,
      savedRevision: input.savedRevision,
    });
    await markPublishedInTransaction(tx, {
      noteId: input.noteId,
      generation: input.generation,
      seqs: input.seqs,
    });

    if (input.draft === true) {
      // Правки, пришедшие после фиксации пакета, остаются локальными, но
      // перестают быть черновиком: сессия продолжается обычной редакцией.
      await tx.run(
        'UPDATE yjs_updates SET draft = 0 WHERE note_id = ? AND generation = ? AND draft = 1',
        [input.noteId, input.generation],
      );
      await tx.run('DELETE FROM note_drafts WHERE note_id = ? AND generation = ?', [
        input.noteId,
        input.generation,
      ]);
    }
  });

  const remainingUnpublished = await countUnpublished(db.driver, {
    noteId: input.noteId,
    generation: input.generation,
  });

  let compacted = false;

  if (input.stateVectorBase64 !== undefined && input.stateVectorBase64 !== null && input.stateVectorBase64.length > 0) {
    try {
      const durableStateVector = decodeBase64(input.stateVectorBase64);
      const result = await compactWithDurableStateVector(
        {
          noteId: input.noteId,
          generation: input.generation,
          durableStateVector,
          publishedOnly: true,
        },
        { openDatabase },
      );

      compacted = result.compacted;
    } catch {
      // Сохранение уже принято сервером; нечитаемый/непокрывающий DV не
      // откатывает savedRevision и marking. Компакция повторится на следующем DV.
      compacted = false;
    }
  }

  return {
    savedRevision: input.savedRevision,
    publishedSeqs: input.seqs,
    remainingUnpublished,
    compacted,
  };
}

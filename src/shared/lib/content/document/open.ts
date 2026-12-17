/**
 * Открытие заметки: `yjs_snapshot` + tail по `seq` (E3-S4, AC6; AD-27, AD-35).
 *
 * Документ собирается из двух источников в одном детерминированном порядке:
 * 1. `yjs_snapshot.state` текущей generation — если строка есть;
 * 2. все некарантинные строки tail'а этой generation по возрастанию `seq`.
 *
 * Порядок задаёт `seq`, а не порядок вставки строк: `seq = 3`, вставленный
 * раньше `seq = 1`, применяется последним. Дубликаты и «опоздавшие» апдейты не
 * ломают сходимость: Yjs идемпотентен по повторному апдейту, а порядок
 * применения задан номером.
 *
 * Если нет ни снапшота, ни tail'а — возвращается пустой документ схемы v1 с
 * корнями `meta`/`title`/`body` (или `items`), собранный in-memory. «Пустой
 * снапшот» на диск не пишется: это не скачанный контент, а отсутствие контента,
 * и запись сделала бы строку, которую `readNoteContentState` считала бы
 * `loaded` (E2-S4).
 *
 * `appliedSeq` — максимальный применённый `seq` **структурной** строки:
 * `max(snapshot.applied_seq, tail.seq)`. Для пустого документа — 0. DS-строка
 * (0 структур, непустой delete set) применяется, но границу не поднимает: она не
 * впитывается в снапшот никогда, и `applied_seq` для неё — величина другого
 * смысла (E5-S1, AC6; AD-34). Число нужно компакции S5: всё, что ≤ `appliedSeq` и
 * подтверждено, можно впитать в снапшот и удалить.
 */

import * as Y from 'yjs';

import { openAppDatabase, type Db } from '../../storage';
import { carriesOnlyDeleteSet } from '../compaction/durableStateVector';
import { ensureNonReservedClientId } from '../bridge/clientId';
import { readSnapshot } from '../snapshot/snapshotRepository';
import { readSavedTail, readTail } from '../tail/tailRepository';
import {
  DOCUMENT_SCHEMA_VERSION,
  META_ROOT,
  materializeDocumentRoots,
} from './schema';

/** Вход открытия заметки (AC6). */
export interface OpenNoteDocumentInput {
  readonly noteId: string;
  /** Текущая generation заметки; внутри кадра её нет (AD-35). */
  readonly generation: number;
  /** `notes.type` — от него зависит материализуемый корень контента. */
  readonly noteType: string;
  /**
   * `false` — открыть только сохранённую версию (`published = 1`), без
   * локального неопубликованного хвоста и черновика (E11-S7, view-first).
   * По умолчанию `true` — прежнее открытие локального документа целиком.
   */
  readonly includeUnpublished?: boolean;
}

/** Зависимости открытия: тесту нужна только подмена базы. */
export interface OpenNoteDocumentOptions {
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
}

/** Собранный документ и то, из чего он собран (AC6). */
export interface OpenNoteDocumentResult {
  /** Документ; владелец — вызывающий, `destroy()` — тоже его. */
  readonly doc: Y.Doc;
  /** Максимальный применённый `seq` (для компакции S5). */
  readonly appliedSeq: number;
  /** Сколько некарантинных строк tail'а применено. */
  readonly tailCount: number;
  /** `length(snapshot.state)` в байтах; 0 — снапшота не было. */
  readonly snapshotStateBytes: number;
}

/**
 * Собирает документ заметки (AC6).
 *
 * Карантинные строки читаются только для того, чтобы их отфильтровать: они не
 * применяются и не влияют на `appliedSeq`. `yjs_snapshot` этой функцией не
 * пишется вовсе — ни при пустом документе, ни после применения tail'а.
 */
export async function openNoteDocument(
  input: OpenNoteDocumentInput,
  options: OpenNoteDocumentOptions = {},
): Promise<OpenNoteDocumentResult> {
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const db = await openDatabase();
  const snapshot = await readSnapshot(db.driver, input.noteId, input.generation);
  const scope = { noteId: input.noteId, generation: input.generation };
  const tail = (
    await (input.includeUnpublished === false
      ? readSavedTail(db.driver, scope)
      : readTail(db.driver, scope))
  ).filter((row) => !row.quarantined);

  const doc = new Y.Doc();
  let appliedSeq = snapshot?.appliedSeq ?? 0;

  // `clientID` документа не 1 (AD-43, E4-S2 AC3): зарезервированное значение
  // принадлежит контрактным фикстурам. Гасится до первой локальной правки —
  // после неё структуры уже подписаны старым идентификатором.
  ensureNonReservedClientId(doc);

  try {
    if (snapshot !== null) {
      Y.applyUpdate(doc, snapshot.state);
    }

    for (const row of tail) {
      // Классификация — до применения: DS-строка применяется как все строки, но
      // границу `appliedSeq` не поднимает (E5-S1, AC6). Она не впитывается в
      // снапшот никогда, поэтому её номер не означает «впитанное»; подними он
      // границу — следующая структурная строка с меньшим `seq` выглядела бы уже
      // впитанной, а `diffUpdate` снова дал бы delete set.
      const deleteSetOnly = carriesOnlyDeleteSet(row.update);

      Y.applyUpdate(doc, row.update);

      if (!deleteSetOnly) {
        appliedSeq = Math.max(appliedSeq, row.seq);
      }
    }
  } catch (error) {
    // Нечитаемый снапшот/строка — не «пустой документ»: вернуть частично
    // собранный документ значило бы показать пользователю не то состояние.
    // Соединение с базой не наше, а вот документ — наш, и его надо освободить.
    doc.destroy();
    throw error;
  }

  if (snapshot === null && tail.length === 0) {
    // Пустой документ v1 собирается здесь же и остаётся in-memory: писать его в
    // `yjs_snapshot` значило бы объявить «контент скачан», которого не было.
    const meta = doc.getMap(META_ROOT);
    meta.set('schemaVersion', DOCUMENT_SCHEMA_VERSION);
    meta.set('noteType', input.noteType);
  }

  materializeDocumentRoots(doc, input.noteType);

  return {
    doc,
    appliedSeq,
    tailCount: tail.length,
    snapshotStateBytes: snapshot?.state.length ?? 0,
  };
}

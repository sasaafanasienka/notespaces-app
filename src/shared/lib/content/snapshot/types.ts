/**
 * Форма строки `yjs_snapshot` и вход её записи (AC5, AD-35, AD-55).
 *
 * Снапшот скоупится по `(note_id, generation)`: на заметку допускается несколько
 * строк — по одной на generation. Одна строка на заметку запрещена, потому что
 * уничтожила бы материал для явного решения пользователя (AD-35).
 *
 * `state` — байты (`BLOB`), а не base64: учёт объёма идёт по `length(state)`, и
 * base64 в колонке добавил бы треть к размеру, сделав бюджет AD-55 игрушкой.
 * Поэтому в типах здесь `Uint8Array`, и конверсий в base64 нет нигде, кроме
 * провода (кодек).
 *
 * `applied_seq` в этом эпике всегда 0: tail-апдейтов нет до realtime-эпика
 * (таблица tail-появится вместе с ним, а не «на будущее»), и «до какого seq
 * снапшот впитал апдейты» — пока константа.
 * Поле существует, чтобы компакция не потребовала миграции таблицы.
 */

/** Строка снапшота целиком, как она лежит в SQLite. */
export interface NoteSnapshot {
  readonly noteId: string;
  readonly generation: number;
  /** Полный state update Yjs (`BLOB`). */
  readonly state: Uint8Array;
  readonly appliedSeq: number;
  /** Валидатор `ncb1` для условного `GET`; `null` — строка без валидатора (AD-54). */
  readonly etag: string | null;
  /** Время последнего использования в мс — порядок вытеснения LRU (AD-55). */
  readonly lastUsedAt: number;
}

/**
 * Метаданные строки без самого `state`.
 *
 * Отдельный тип, потому что условный `GET` и определение состояния контента
 * (`loaded`/`missing`/`unavailable`, AC7) не нуждаются в байтах документа:
 * читать мегабайты, чтобы узнать, есть ли строка и какой у неё ETag, — это
 * ровно та работа, которую бюджет AD-55 не прощает.
 */
export interface NoteSnapshotMeta {
  readonly noteId: string;
  readonly generation: number;
  /** Длина `state` в байтах. */
  readonly stateBytes: number;
  readonly etag: string | null;
  readonly lastUsedAt: number;
}

/** Вход записи снапшота: upsert по `(note_id, generation)` (AC5). */
export interface NoteSnapshotInput {
  readonly noteId: string;
  readonly generation: number;
  readonly state: Uint8Array;
  readonly etag: string | null;
  readonly lastUsedAt: number;
  /** По умолчанию 0: tail-апдейтов в этом эпике нет. */
  readonly appliedSeq?: number;
}

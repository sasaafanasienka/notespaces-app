/**
 * Формы строки `yjs_updates` и входов её репозитория (E3-S4, AD-5, AD-34).
 *
 * Здесь только данные, без SQL и без транзакций: типы — единственное место, где
 * записано, что у tail-строки есть `seq`, два флага и байты `update`. SQL живёт
 * в `tailRepository.ts`, вычисление следующего `seq` — в `sequence.ts`.
 *
 * Почему `update` — `Uint8Array`, а не base64. Строка хранит ровно те байты,
 * которые пришли из Yjs/уходят в сокет. Кодирование в base64 на границе БД
 * исказило бы `length(update)` (учёт объёма, AD-55) и лимиты кадра (AC3).
 */

/** Причина карантина: диагностика, а не колонка (AC5, AD-35). */
export type TailQuarantineReason =
  | 'GENERATION_MISMATCH'
  | 'NOTE_GENERATION_STALE'
  | 'SCHEMA_UNSUPPORTED';

/** Строка `yjs_updates` как она лежит в SQLite (AC2). */
export interface TailUpdate {
  readonly noteId: string;
  readonly generation: number;
  readonly seq: number;
  /** Байты Yjs-апдейта (`BLOB`). */
  readonly update: Uint8Array;
  /** Подтверждено durable state vector (компакция — S5). */
  readonly acked: boolean;
  /** Generation не совпала с текущей: применять нельзя (AD-35). */
  readonly quarantined: boolean;
}

/** Скоуп строк tail по паре `(note_id, generation)`. */
export interface TailScope {
  readonly noteId: string;
  readonly generation: number;
}

/** Скоуп плюс явный набор `seq` для точечных операций. */
export interface TailSeqScope extends TailScope {
  readonly seqs: readonly number[];
}

/** Вход `appendUpdate`: seq вычисляется в транзакции, а не вызывающим (AC2). */
export interface AppendUpdateInput extends TailScope {
  readonly update: Uint8Array;
  /**
   * `true` — строка сразу карантинная: generation не совпала с проекцией.
   *
   * Флаг — часть вставки, а не второй UPDATE: иначе между «записали pending» и
   * «пометили карантинным» строка была бы видна отправке как готовая к отправке
   * (AD-35, AD-5).
   */
  readonly quarantined?: boolean;
}

/** Вход `readTail`: `afterSeq` по умолчанию 0, то есть «весь tail». */
export interface ReadTailInput extends TailScope {
  readonly afterSeq?: number;
}

/** Вход `quarantine`: те же seq плюс причина для диагностики (AC5). */
export interface QuarantineTailInput extends TailSeqScope {
  readonly reason: TailQuarantineReason;
}

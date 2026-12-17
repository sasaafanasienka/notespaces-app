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
  /**
   * `true` — строка уже стала сохранённой версией сервера (принятый save-пакет
   * или входящий сохранённый апдейт). Не участвует в следующем save-пакете, но
   * по-прежнему ждёт компакции по DV (`acked` не меняется).
   */
  readonly published?: boolean;
  /**
   * `true` — строка принадлежит явному офлайн-черновику (E11-S7, AD-58).
   *
   * Такой хвост не входит в обычный save-пакет и не показывается в просмотре:
   * он применяется только после подтверждённого права и проверки базы, а при
   * конфликте/потере права становится отдельной копией.
   */
  readonly draft?: boolean;
}

/** Вход `readTail`: `afterSeq` по умолчанию 0, то есть «весь tail». */
export interface ReadTailInput extends TailScope {
  readonly afterSeq?: number;
}

/** Вход `quarantine`: те же seq плюс причина для диагностики (AC5). */
export interface QuarantineTailInput extends TailSeqScope {
  readonly reason: TailQuarantineReason;
}

/**
 * Вход записи pending DS-строки (E5-S1, AC2).
 *
 * `remainder` — `Y.diffUpdate(merged, dv)` структурных строк, когда он не пуст:
 * 0 структур и весь delete set (`null` — остатка нет). `deleteSetRows` — pending
 * DS-строки пары, отобранные общим классификатором по содержимому: репозиторий не
 * заводит второго правила «это delete set», он только сливает и пишет.
 */
export interface WriteDeleteSetRowInput extends TailScope {
  /** Остаток delete set структурных строк; `null` — подтверждать нечего. */
  readonly remainder: Uint8Array | null;
  /** Pending DS-строки пары (носитель и поглощаемые), порядок не важен. */
  readonly deleteSetRows: readonly TailUpdate[];
}

/**
 * Результат записи DS-строки (E5-S1, AC2).
 *
 * Числа отдаются наружу, чтобы отчёт и замер `[Q1]` не угадывали: номер носителя,
 * его байты, сколько строк поглощено и создана ли строка или переписана.
 */
export interface DeleteSetRowWrite {
  /** `true` — строка вставлена (носителя не было), `false` — байты перезаписаны. */
  readonly created: boolean;
  /** `seq` носителя: вставленного или прежнего (не пересчитывается). */
  readonly carrierSeq: number;
  /** `seq` поглощённых строк — вход их удаления в той же транзакции. */
  readonly absorbedSeqs: readonly number[];
  /** Итоговые байты носителя (после `Y.mergeUpdates`). */
  readonly update: Uint8Array;
  /** `length(update)` — то, что учитывает бюджет (AD-55). */
  readonly bytes: number;
}

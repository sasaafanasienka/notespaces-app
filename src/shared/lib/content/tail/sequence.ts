/**
 * Нумерация tail-апдейтов (AC2, AD-34).
 *
 * `seq` — не autoincrement и не время: нумерация обязана быть непрерывной внутри
 * пары `(note_id, generation)` и начинаться с 1, иначе компакция по DV не сможет
 * сказать «покрыто до seq N», а порядок применения станет догадкой. Поэтому
 * следующий номер считается как `max(seq) + 1` **в той же эксклюзивной
 * транзакции**, что и вставка (см. `tailRepository.appendUpdate`), а не здесь.
 *
 * Этот модуль только называет запрос и правило перехода: чистую функцию легко
 * проверить без базы, а SQL — единственное место, где написано, откуда берётся
 * максимум.
 */

/**
 * Максимальный `seq` пары `(note_id, generation)`, в байтах не участвует.
 *
 * `COALESCE(..., 0)` вместо `NULL`-обработки у вызывающего: пустой tail — это
 * «следующий seq = 1», а не «особый случай без номера».
 */
export const MAX_SEQ_SQL = `
SELECT COALESCE(MAX(seq), 0) AS max_seq
FROM yjs_updates
WHERE note_id = ? AND generation = ?
`;

/**
 * Следующий `seq` после `maxSeq` (нумерация с 1, без дыр при одном писателе).
 *
 * Бросает на невалидное значение: `NaN`/`undefined` из драйвера означали бы
 * испорченную строку, а `maxSeq + 1` с `NaN` вернул бы `NaN` и уехал в INSERT
 * вместо явной ошибки.
 */
export function nextSequence(maxSeq: number): number {
  if (!Number.isInteger(maxSeq) || maxSeq < 0) {
    throw new Error(`Unexpected yjs_updates max(seq) value: ${String(maxSeq)}`);
  }

  return maxSeq + 1;
}

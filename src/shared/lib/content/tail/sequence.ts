/**
 * Нумерация tail-апдейтов (AC2, AD-34; E3-S5 — монотонность через компакцию).
 *
 * `seq` — не autoincrement и не время: нумерация обязана быть непрерывной внутри
 * пары `(note_id, generation)` и начинаться с 1, иначе компакция по DV не сможет
 * сказать «покрыто до seq N», а порядок применения станет догадкой. Поэтому
 * следующий номер считается **в той же эксклюзивной транзакции**, что и вставка
 * (см. `tailRepository.appendUpdate`), а не здесь.
 *
 * Почему следующего номера недостаточно брать `max(seq) + 1` по живым строкам.
 * Компакция S5 удаляет подтверждённые строки, и `max(seq)` по tail'у после
 * удаления **всех** строк становится NULL — то есть 0. Следующий апдейт получил бы
 * `seq = 1`, а `yjs_snapshot.applied_seq` остался бы, скажем, 10, и критерий
 * «покрыто до applied_seq» начал бы считать новую строку старой: `openNoteDocument`
 * вернул бы `appliedSeq = max(10, 1) = 10`, а компакция могла бы удалить строку,
 * которая в снапшот не впитана. Поэтому номер считается как
 * `max(COALESCE(MAX(seq), 0), COALESCE(applied_seq, 0)) + 1`: `applied_seq`
 * снапшота — нижняя граница, и `seq` монотонен через компакцию, даже когда tail
 * пуст.
 *
 * Этот модуль только называет запрос и правило перехода: чистую функцию легко
 * проверить без базы, а SQL — единственное место, где написано, откуда берутся
 * максимум и «пол».
 */

/**
 * Максимум tail'а и «пол» снапшота одной строкой результата (AC2, E3-S5).
 *
 * Два подзапроса в одном `SELECT`, а не два отдельных чтения: номер обязан
 * считаться по одному снимку базы. Между «прочитали max(seq)» и «прочитали
 * applied_seq» поместилась бы компакция — она удалила бы строки и подняла
 * `applied_seq`, и номер перестал бы быть следующим.
 *
 * `COALESCE(..., 0)` вместо `NULL`-обработки у вызывающего: пустой tail — это
 * «следующий seq = 1» (когда и снапшота нет), а не «особый случай без номера».
 * `SELECT` без `FROM` всегда возвращает ровно одну строку, даже когда нет ни
 * tail'а, ни снапшота.
 */
export const NEXT_SEQ_SQL = `
SELECT
  COALESCE((SELECT MAX(seq) FROM yjs_updates WHERE note_id = ? AND generation = ?), 0) AS max_seq,
  COALESCE((SELECT applied_seq FROM yjs_snapshot WHERE note_id = ? AND generation = ?), 0)
    AS applied_seq
`;

/**
 * Следующий `seq` после `maxSeq` и «пола» `appliedSeq` (нумерация с 1, без дыр
 * при одном писателе, без отката назад после компакции).
 *
 * Бросает на невалидное значение: `NaN`/`undefined` из драйвера означали бы
 * испорченную строку, а `maxSeq + 1` с `NaN` вернул бы `NaN` и уехал в INSERT
 * вместо явной ошибки. Отрицательный `applied_seq` — тоже испорченная строка
 * (схема объявляет `DEFAULT 0`, а не «−1»).
 */
export function nextSequence(maxSeq: number, appliedSeq: number): number {
  if (!Number.isInteger(maxSeq) || maxSeq < 0) {
    throw new Error(`Unexpected yjs_updates max(seq) value: ${String(maxSeq)}`);
  }

  if (!Number.isInteger(appliedSeq) || appliedSeq < 0) {
    throw new Error(`Unexpected yjs_snapshot applied_seq value: ${String(appliedSeq)}`);
  }

  return Math.max(maxSeq, appliedSeq) + 1;
}

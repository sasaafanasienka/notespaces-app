/**
 * Диагностика открытия заметки для замеров NFR6 (E3-S6, AC11).
 *
 * Зачем структурная строка в logcat, а не экран. Release-сборка на устройстве —
 * единственный способ измерить «тап → первый блок», а debug-панель в релизе
 * закрыта. Формат тот же, что у `[content] prefetch …` (E2-S5/AC8): одна строка
 * на событие, без контента, без id и без заголовка — только числа (AD-39).
 *
 * Числа здесь не задаются, а только печатаются: значения живут в `measurements.md`,
 * а не в коде (AC11).
 */

/** Замер открытия: сколько ждали первый блок и сколько было блоков. */
export interface NoteViewOpenMeasurement {
  /** От первого рендера экрана до первого показанного блока, мс. */
  readonly mountToFirstBlockMs: number;
  /** Блоков в теле документа (равно длине `Y.XmlFragment('body')`). */
  readonly blocks: number;
  /** Ранов (кусков текста с marks) в этих блоках. */
  readonly spans: number;
  /** Байт `Y.encodeStateAsUpdate(doc)` — размер отрендеренного документа. */
  readonly documentBytes: number;
}

/** Одна строка на открытие заметки (AC11). */
export function logNoteViewOpened(measurement: NoteViewOpenMeasurement): void {
  console.info(
    `[S3.1] note-open blocks=${measurement.blocks} spans=${measurement.spans} ` +
      `documentBytes=${measurement.documentBytes} ` +
      `mountToFirstBlockMs=${Math.round(measurement.mountToFirstBlockMs)}`,
  );
}

/** Смена состояния соединения с отметкой времени от монтирования (AC11). */
export function logNoteConnection(status: string, mountedMs: number, code: string | null = null): void {
  console.info(
    `[S3.1] connection=${status} code=${code ?? 'none'} ` +
      `sinceMountMs=${Math.round(mountedMs)}`,
  );
}

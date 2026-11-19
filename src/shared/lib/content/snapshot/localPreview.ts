/**
 * Read-only превью из уже сохранённого снапшота (список, `304`).
 *
 * То же правило, что при bootstrap `304`: читаем `yjs_snapshot`, собираем текст
 * через `readDocumentPreview`. Сети, записи и вытеснения здесь нет — только
 * локальное чтение для hydrate первой страницы списка и для условного GET.
 *
 * Испорченный снапшот → пустая строка, не исключение: строка списка покажет
 * notice path, а не упадёт.
 */

import * as Y from 'yjs';

import type { SqlDriver } from '../../storage';
import { readDocumentPreview } from '../document';
import { readSnapshot } from './snapshotRepository';

/** Цель одного локального превью: пара `(noteId, generation)`. */
export interface LocalNotePreviewTarget {
  readonly noteId: string;
  readonly noteGeneration: number;
}

/**
 * Превью одной заметки из локального снапшота.
 *
 * `''` — снапшота нет, байты битые, или в документе нет видимого текста.
 */
export async function readLocalNotePreview(
  driver: SqlDriver,
  target: LocalNotePreviewTarget,
): Promise<string> {
  const snapshot = await readSnapshot(driver, target.noteId, target.noteGeneration);

  if (snapshot === null) {
    return '';
  }

  const doc = new Y.Doc();

  try {
    Y.applyUpdate(doc, snapshot.state);

    return readDocumentPreview(doc);
  } catch {
    return '';
  } finally {
    doc.destroy();
  }
}

/**
 * Превью пачки id: карта `noteId → preview` (в том числе пустые строки).
 *
 * Пустой preview тоже кладётся в карту: вызывающий отличает «hydrate сделал
 * проход» от «ещё не читали», не выдумывая поздний текст.
 */
export async function readLocalNotePreviews(
  driver: SqlDriver,
  targets: readonly LocalNotePreviewTarget[],
): Promise<ReadonlyMap<string, string>> {
  const result = new Map<string, string>();

  for (const target of targets) {
    try {
      result.set(target.noteId, await readLocalNotePreview(driver, target));
    } catch {
      // Один битый/упавший id не обнуляет всю пачку: остальной seed сохраняется.
      result.set(target.noteId, '');
    }
  }

  return result;
}

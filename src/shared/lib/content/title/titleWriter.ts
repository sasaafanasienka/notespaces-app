/**
 * Единственный писатель `notes.title` — с дебаунсом 300 мс (AC6, AD-26).
 *
 * Почему отдельный модуль, а не запись по месту. `title` — производная колонка,
 * и у неё обязан быть ровно один писатель: контентный слой. Экран заголовок не
 * пишет, sync-обработчики его не пишут, `upsertMany` проекции его не трогает —
 * иначе список и документ разойдутся, а сервер (который заголовка не знает,
 * AD-47) стирал бы его на каждом обновлении.
 *
 * Зачем дебаунс. Применение контента может случиться несколько раз подряд
 * (повторная загрузка, префетч окна, восстановление после падения). Дебаунс
 * склеивает их в одну запись: два применения в пределах 300 мс дают один
 * `UPDATE`, а не два. Счётчик берётся из конфига (`TITLE_DEBOUNCE_MS`), а не
 * пишется здесь числом: лимиты и тайминги живут в `shared/config` (инвариант 7
 * эпика 2, AD-26).
 *
 * Зачем запись через `IS NOT`. Повторное применение того же контента обязано
 * быть идемпотентным: значение не «мигает» и соседние колонки не обновляются.
 * `title IS NOT ?` в SQLite сравнивает и с `NULL`, поэтому одна инструкция
 * закрывает оба случая (`NULL` → текст, текст → `NULL`, тот же текст → ничего)
 * без чтения-изменения-записи и без второго владельца значения.
 *
 * Зачем собственная транзакция. Запись заголовка — отдельная эксклюзивная
 * транзакция (AC6, AD-25): она не участвует в транзакции снапшота и не может
 * откатить применённый контент. Падение в окне дебаунса не теряет данные
 * навсегда — заголовок пересчитывается при каждой загрузке документа (AC6).
 */

import type * as Y from 'yjs';

import { TITLE_DEBOUNCE_MS } from '../../../config';
import { openAppDatabase, type Db, type SqlDriver } from '../../storage';
import { readNormalizedNoteTitle } from '../document/title';

/**
 * Запись заголовка: единственное место в кодовой базе, где `notes.title`
 * меняется (grep-AC AC6).
 *
 * `title IS NOT ?` — не оптимизация, а идемпотентность: тот же заголовок не
 * перезаписывается, а `NULL` и пустая строка не смешиваются (AD-26: пустой
 * заголовок — это `NULL`).
 */
export const UPDATE_NOTE_TITLE_SQL = `
UPDATE notes SET title = ? WHERE id = ? AND title IS NOT ?
`;

/**
 * Пишет заголовок отдельной эксклюзивной транзакцией (AC6, AD-25).
 *
 * Возвращает `void`: «изменилось ли значение» не нужно вызывающему, а
 * `IS NOT` уже сделал повторный вызов безвредным.
 */
export async function writeNoteTitle(
  driver: SqlDriver,
  noteId: string,
  title: string | null,
): Promise<void> {
  await driver.withExclusiveTransaction(async (tx) => {
    await tx.run(UPDATE_NOTE_TITLE_SQL, [title, noteId, title]);
  });
}

/** Зависимости писателя: всё, что тесту нужно подменить. */
export interface TitleWriterOptions {
  /** Открытие базы; по умолчанию — синглтон приложения. */
  readonly openDatabase?: () => Promise<Pick<Db, 'driver'>>;
  /** Дебаунс; по умолчанию — `TITLE_DEBOUNCE_MS` из конфига (AD-26). */
  readonly debounceMs?: number;
  /** Запись заголовка; по умолчанию — `writeNoteTitle` через открытую базу. */
  readonly writeTitle?: (noteId: string, title: string | null) => Promise<void>;
  /** Куда сообщать об отказе записи; по умолчанию отказ проглатывается. */
  readonly onError?: (error: unknown, noteId: string) => void;
}

/** Писатель заголовка: `schedule` не блокирует, `flush` дожидается записи. */
export interface TitleWriter {
  /**
   * Планирует пересчёт заголовка из документа через окно дебаунса.
   *
   * Документ удерживается до записи: заголовок читается из `Y.Text('title')` в
   * момент срабатывания, а не в момент планирования, поэтому последнее
   * применение контента выигрывает.
   */
  schedule(noteId: string, doc: Y.Doc): void;
  /** Немедленно применяет отложенную запись и ждёт её завершения. */
  flush(): Promise<void>;
  /** Отменяет отложенную запись: вызывается при уходе экрана/процесса. */
  dispose(): void;
}

interface PendingTitle {
  readonly noteId: string;
  readonly doc: Y.Doc;
}

/**
 * Создаёт писателя заголовка.
 *
 * Один экземпляр на приложение (см. `getTitleWriter`): дебаунс — свойство
 * процесса, а не вызова. Два экземпляра означали бы два окна дебаунса и, как
 * следствие, две записи на два применения подряд.
 */
export function createTitleWriter(options: TitleWriterOptions = {}): TitleWriter {
  const debounceMs = options.debounceMs ?? TITLE_DEBOUNCE_MS;
  const openDatabase = options.openDatabase ?? openAppDatabase;
  const onError = options.onError ?? (() => undefined);
  const writeTitle =
    options.writeTitle ??
    (async (noteId: string, title: string | null) => {
      const db = await openDatabase();
      await writeNoteTitle(db.driver, noteId, title);
    });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: PendingTitle | null = null;
  let inflight: Promise<void> = Promise.resolve();
  let disposed = false;

  function commit(): void {
    const scheduled = pending;
    pending = null;

    if (scheduled === null) {
      return;
    }

    const title = readNormalizedNoteTitle(scheduled.doc);

    inflight = inflight
      .then(() => writeTitle(scheduled.noteId, title))
      .catch((error: unknown) => {
        // Отказ записи не роняет загрузку контента: следующий проход повторит
        // пересчёт (AC6 — «падение в окне дебаунса исправляется при следующей
        // загрузке»). Наружу отдаётся только диагностика.
        onError(error, scheduled.noteId);
      });
  }

  return {
    schedule(noteId: string, doc): void {
      if (disposed) {
        return;
      }

      pending = { noteId, doc };

      if (timer !== null) {
        clearTimeout(timer);
      }

      timer = setTimeout(() => {
        timer = null;
        commit();
      }, debounceMs);
    },

    async flush(): Promise<void> {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
        commit();
      }

      await inflight;
    },

    dispose(): void {
      disposed = true;

      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }

      pending = null;
    },
  };
}

let sharedWriter: TitleWriter | null = null;

/**
 * Писатель заголовка процесса — единственный экземпляр.
 *
 * Синглтон, а не экземпляр на вызов: дебаунс должен склеивать применения
 * контента, пришедшие из разных мест (открытие заметки, префетч окна в E2-S5),
 * иначе «два применения в 300 мс → одна запись» выполнялось бы только внутри
 * одного вызова.
 */
export function getTitleWriter(): TitleWriter {
  sharedWriter ??= createTitleWriter();

  return sharedWriter;
}

/**
 * Подменяет (или сбрасывает) общего писателя.
 *
 * Нужна тестам и полному wipe сессии: после очистки хранилища висящая
 * отложенная запись не должна догнать уже удалённую строку.
 */
export function setTitleWriter(writer: TitleWriter | null): void {
  sharedWriter?.dispose();
  sharedWriter = writer;
}



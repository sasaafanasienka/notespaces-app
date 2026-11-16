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
import {
  DOCUMENT_SCHEMA_VERSION,
  META_ROOT,
  readDocumentShape,
} from '../document/schema';
import { resolveNoteTitle } from '../document/title';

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
   * Документ удерживается до записи: заголовок читается в момент срабатывания, а
   * не в момент планирования (и по правилу `resolveNoteTitle`: у `CHECKLIST` это
   * первый непустой пункт, E9-S4), поэтому последнее применение контента
   * выигрывает.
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

/** Слушатель записи заголовка: `noteId` и записанное значение. */
export type TitleWriteListener = (noteId: string, title: string | null) => void;

const writeListeners = new Set<TitleWriteListener>();

/**
 * Подписка на состоявшиеся записи `notes.title` (E2-S5, AC5, AD-47).
 *
 * Зачем. Заголовок появляется в списке только после того, как контентный слой
 * записал его в базу: строка списка читает `notes.title`, а не Y.Doc. Список не
 * подписан на таблицу (AD-41), поэтому «заголовок записан» — единственный сигнал,
 * по которому он может перечитать строки. Подписка отдаёт только id и значение:
 * ни документа, ни байтов контента наружу не уходит (AD-39).
 *
 * Слушатели живут на уровне модуля, а не экземпляра писателя: писатель
 * процесса — синглтон (`getTitleWriter`), и подписка обязана пережить его
 * подмену в тестах.
 */
export function subscribeTitleWrites(listener: TitleWriteListener): () => void {
  writeListeners.add(listener);

  return () => {
    writeListeners.delete(listener);
  };
}

/** Сообщает о состоявшейся записи; отказ слушателя не ломает писателя. */
function notifyTitleWrite(noteId: string, title: string | null): void {
  for (const listener of Array.from(writeListeners)) {
    try {
      listener(noteId, title);
    } catch {
      // Слушатель — наблюдатель, а не участник записи: его отказ не должен
      // отменять уже применённый контент.
    }
  }
}

/**
 * Можно ли пересчитывать заголовок из этого документа (AD-35, AD-43, AC4).
 *
 * Неизвестная `schemaVersion` и документ вне v1 — «не пересчитывать как
 * получится»: значение в `notes.title` остаётся последним производным, правка и
 * так выключена. Проверка живёт здесь, у владельца колонки, а не в чтении: экран
 * читает документ независимо от схемы (E4), и это не ослабляется.
 *
 * Документ **без** `meta` — исторический случай `TEXT` (и документы тестов):
 * продукт таких не создаёт (`openNoteDocument`/bootstrap всегда пишут `meta`), а
 * поведение E1–E8 не переписывается.
 */
function canRecalculateTitle(doc: Y.Doc): boolean {
  if (!doc.share.has(META_ROOT)) {
    return true;
  }

  try {
    const shape = readDocumentShape(doc);

    return shape !== null && shape.schemaVersion === DOCUMENT_SCHEMA_VERSION;
  } catch {
    // Корни не того типа — документ вне схемы; исключение не имеет права выйти
    // из дебаунс-цикла (AD-38, AD-43).
    return false;
  }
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
  /**
   * Отложенные записи по заметкам.
   *
   * Карта, а не одна ячейка: префетч окна (E2-S5) применяет несколько заметок
   * подряд, и общая ячейка оставляла бы в ней только последнюю — заголовки
   * остальных заметок не записались бы вовсе. Ключ — `noteId`, поэтому дебаунс
   * по-прежнему склеивает применения **одной** заметки в одну запись (AD-26), а
   * разные заметки получают каждая свою.
   */
  const pending = new Map<string, Y.Doc>();
  let inflight: Promise<void> = Promise.resolve();
  let disposed = false;

  function commit(): void {
    if (pending.size === 0) {
      return;
    }

    const batch: PendingTitle[] = [];
    for (const [noteId, doc] of pending) {
      batch.push({ noteId, doc });
    }

    pending.clear();

    for (const scheduled of batch) {
      // Документ вне схемы (неизвестная `schemaVersion`, посторонний корень):
      // заголовок не пересчитывается «как получится» — остаётся последним
      // производным (AD-35, AD-43, AC4).
      if (!canRecalculateTitle(scheduled.doc)) {
        continue;
      }

      // Единая точка «какой заголовок у этого документа» (E9-S4): правило
      // чек-листа (ручной заголовок → первый непустой пункт → `NULL`) живёт в
      // контентном слое, а писатель остаётся один — этот.
      const title = resolveNoteTitle(scheduled.doc);

      // `undefined` — документ не проходит v1 (пункт без `id`, `text` строкой,
      // дубликат `id`): значение не выдумывается, строка не пишется (AD-38).
      if (title === undefined) {
        continue;
      }

      inflight = inflight
        .then(async () => {
          await writeTitle(scheduled.noteId, title);
          // Сигнал «заголовок в базе» — после успешной записи, а не после
          // планирования: список, перечитавший строки раньше, увидел бы прежнее
          // значение и больше не узнал бы об изменении.
          notifyTitleWrite(scheduled.noteId, title);
        })
        .catch((error: unknown) => {
          // Отказ записи не роняет загрузку контента: следующий проход повторит
          // пересчёт (AC6 — «падение в окне дебаунса исправляется при следующей
          // загрузке»). Наружу отдаётся только диагностика.
          onError(error, scheduled.noteId);
        });
    }
  }

  return {
    schedule(noteId: string, doc): void {
      if (disposed) {
        return;
      }

      pending.set(noteId, doc);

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
      }

      commit();
      await inflight;
    },

    dispose(): void {
      disposed = true;

      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }

      pending.clear();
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



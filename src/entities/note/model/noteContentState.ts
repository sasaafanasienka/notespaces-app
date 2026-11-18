/**
 * Состояние контента заметки в срезе `entities/note` (AC7, UX-DR2).
 *
 * Зачем отдельное ядро, а не логика в хуке. Рендерера в тестовом стеке нет
 * (инвариант 3 эпика 2), поэтому вся логика обязана жить в чистом модуле: хук
 * остаётся тонкой привязкой `useSyncExternalStore`, а ядро проверяется без
 * React.
 *
 * Что ядро гарантирует:
 * - **чтение состояния не ходит в сеть.** `refresh` только читает локальную
 *   базу и реестр недоступности; сеть живёт в `load`, который вызывает
 *   контентный слой (`shared/lib/content`), а не экран (AD-50, AC7);
 * - **`missing` и `unavailable` различимы.** `missing` — «ещё не скачано»,
 *   `unavailable` — «сервер ответил `404`/`409` или контент вытеснен». UX-DR2
 *   требует разных подписей, поэтому состояние не сворачивается в один флаг;
 * - **отказ загрузки не стирает уже известное состояние.** Ошибка сети
 *   показывается рядом (`error`), а строка остаётся в том состоянии, в котором
 *   была: список не начинает врать про наличие контента.
 */

import { COPY } from '@/shared/config';
import type {
  NoteContentLoadResult,
  NoteContentState,
  NoteContentUnavailableReason,
} from '@/shared/lib/content';

/** Публичный вид состояния контента одной строки (AC7). */
export interface NoteContentView {
  /** Состояние контента для текущей generation (AC7). */
  readonly contentState: NoteContentState;
  /** Причина недоступности; `null`, если контент доступен или не скачан. */
  readonly unavailableReason: NoteContentUnavailableReason | null;
  /** Загрузка идёт прямо сейчас (индикатор, а не блокировка). */
  readonly isLoading: boolean;
  /** Текст последнего отказа; `null` — отказов не было. */
  readonly error: string | null;
}

/**
 * Состояние по умолчанию: «ещё не скачано», ничего не происходит.
 *
 * Ссылка стабильна: хук возвращает её до первого чтения, и `useSyncExternalStore`
 * не должен видеть новый объект на каждом рендере.
 */
export const EMPTY_NOTE_CONTENT_VIEW: NoteContentView = {
  contentState: 'missing',
  unavailableReason: null,
  isLoading: false,
  error: null,
};

/** Зависимости ядра: всё, что можно подменить в тесте. */
export interface NoteContentControllerDeps {
  /** Читает состояние из локальной базы и реестра; сети не касается. */
  readonly readState: () => Promise<NoteContentState>;
  /** Причина недоступности для той же generation. */
  readonly readUnavailableReason?: () => NoteContentUnavailableReason | null;
  /** Загрузка контента; отсутствует — «только читать состояние». */
  readonly load?: () => Promise<NoteContentLoadResult>;
  /** Подписка на изменения, если состояние меняется вне контроллера. */
  readonly subscribeSource?: (listener: () => void) => () => void;
}

/** Ядро состояния контента: чтение, загрузка, подписка. */
export interface NoteContentController {
  getSnapshot(): NoteContentView;
  subscribe(listener: () => void): () => void;
  /** Перечитывает состояние (без сети). */
  refresh(): Promise<void>;
  /** Скачивает и применяет контент, затем перечитывает состояние. */
  load(): Promise<void>;
  /** Отписывается от источника и забывает подписчиков. */
  dispose(): void;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0
    ? error.message
    : COPY.errors.noteContentLoad;
}

/**
 * Создаёт ядро состояния контента.
 *
 * Контроллер не знает ни `noteId`, ни generation: их замкнули в `readState` и
 * `load` вызывающие. Это позволяет тесту подставить любые входы, а хуку —
 * пересоздавать ядро при смене заметки или её поколения.
 */
export function createNoteContentController(
  deps: NoteContentControllerDeps,
): NoteContentController {
  const listeners = new Set<() => void>();
  let view: NoteContentView = EMPTY_NOTE_CONTENT_VIEW;
  let disposed = false;

  function emit(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function update(changes: Partial<NoteContentView>): void {
    const next: NoteContentView = { ...view, ...changes };

    if (
      next.contentState === view.contentState &&
      next.unavailableReason === view.unavailableReason &&
      next.isLoading === view.isLoading &&
      next.error === view.error
    ) {
      return;
    }

    view = next;
    emit();
  }

  const unsubscribeSource =
    deps.subscribeSource?.(() => {
      void controller.refresh();
    }) ?? (() => undefined);

  const controller: NoteContentController = {
    getSnapshot(): NoteContentView {
      return view;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    async refresh(): Promise<void> {
      if (disposed) return;

      try {
        const contentState = await deps.readState();

        if (disposed) return;

        update({
          contentState,
          unavailableReason:
            contentState === 'unavailable'
              ? (deps.readUnavailableReason?.() ?? view.unavailableReason)
              : null,
        });
      } catch (error) {
        if (disposed) return;

        update({ error: toErrorMessage(error) });
      }
    },

    async load(): Promise<void> {
      if (disposed || deps.load === undefined) {
        await controller.refresh();

        return;
      }

      update({ isLoading: true, error: null });

      try {
        const result = await deps.load();

        if (disposed) return;

        if (result.kind === 'unavailable') {
          update({
            contentState: 'unavailable',
            unavailableReason: result.reason,
            isLoading: false,
          });

          return;
        }

        update({ isLoading: false });
        await controller.refresh();
      } catch (error) {
        if (disposed) return;

        update({ isLoading: false, error: toErrorMessage(error) });
      }
    },

    dispose(): void {
      disposed = true;
      unsubscribeSource();
      listeners.clear();
    },
  };

  return controller;
}

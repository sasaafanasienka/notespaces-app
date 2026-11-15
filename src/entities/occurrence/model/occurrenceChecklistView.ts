/**
 * Секция пунктов чек-листа для выбранной даты (E7-S7, AC3, AC4, AC5; AD-20,
 * AD-41, AD-43, AD-50).
 *
 * Что здесь есть. Чтение одной выбранной occurrence из проекции, пунктов
 * документа и готовых строк для разметки: какой `checked` авторитетен, решает
 * `resolveChecklistAuthority` (E7-S4), набор и порядок строк — документ, а карту
 * overlay приносит `occurrences.checklist_state`.
 *
 * Чего здесь нет и почему:
 * - **Yjs как источник `checked` в recurring.** В режиме `overlay` читатель
 *   `readChecklistItems` даже не вызывает `get('checked')`: `checked` в
 *   документе не авторитетен (AD-20, AD-49). Обратный режим (`ONE_TIME` и
 *   заметка без расписания) зовёт парный ридер — там документ и есть авторитет;
 * - **записи.** Ни `items`, ни `occurrences` этот модуль не меняет: отметка —
 *   команда `PATCH_OCCURRENCE` (AC3), а документ правит только контентный слой
 *   (AD-27);
 * - **решения о запрете overlay.** Его принимает срез действия
 *   (`features/toggle-checklist-item`): здесь только данные строк.
 *
 * Мёртвый ключ overlay (пункт удалён в другом документе) строки не создаёт и из
 * карты не удаляется: карта — данные occurrence, а не список пунктов (AC4).
 * Новый пункт без ключа читается как `false` без записи (AD-20).
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import type * as Y from 'yjs';

import {
  ChecklistReadError,
  openNoteDocument,
  readChecklistItems,
  readChecklistItemsWithChecked,
} from '@/shared/lib/content';
import {
  listByIds,
  openAppDatabase,
  readOccurrence,
  type OccurrenceRecord,
  type SqlDriver,
} from '@/shared/lib/storage';

import {
  resolveChecklistAuthority,
  resolveOccurrenceChecklist,
  type ChecklistAuthority,
  type OccurrenceChecklistItem,
  type OccurrenceChecklistRow,
} from './occurrenceChecklist';

/** Фазы секции пунктов: чтение, готово, значение вне контракта, отказ чтения. */
export const OCCURRENCE_CHECKLIST_PHASES = [
  'idle',
  'loading',
  'ready',
  'unsupported',
  'error',
] as const;

/** Фаза секции пунктов. */
export type OccurrenceChecklistPhase = (typeof OCCURRENCE_CHECKLIST_PHASES)[number];

/** Что видит экран в секции пунктов выбранной даты. */
export interface OccurrenceChecklistView {
  /** Выбранная дата; `null` — ничего не выбрано, секции нет. */
  readonly occurrenceId: string | null;
  readonly phase: OccurrenceChecklistPhase;
  /** Авторитет `checked` для этой пары «тип + вид»; `null` — значение вне контракта. */
  readonly authority: ChecklistAuthority | null;
  readonly rows: readonly OccurrenceChecklistRow[];
  /** `id` пунктов в порядке документа: вход overlay-команды (AC3). */
  readonly itemIds: readonly string[];
  /** Карта overlay выбранной даты — база полной карты следующего изменения. */
  readonly overlay: Readonly<Record<string, boolean>>;
  /** Число ключей overlay: для логов и отчёта вместо самой карты (AD-39). */
  readonly overlayKeyCount: number;
  /** Типизированный код отказа чтения пунктов; `null` — отказа нет (AD-38). */
  readonly errorCode: string | null;
  /** Строка `occurrences` нашлась: без неё overlay брать неоткуда (AD-24). */
  readonly hasOccurrence: boolean;
}

/** Пустая секция: дата не выбрана. Ссылка стабильна. */
export const EMPTY_OCCURRENCE_CHECKLIST_VIEW: OccurrenceChecklistView = {
  occurrenceId: null,
  phase: 'idle',
  authority: null,
  rows: [],
  itemIds: [],
  overlay: {},
  overlayKeyCount: 0,
  errorCode: null,
  hasOccurrence: false,
};

/** Зависимости контроллера: ровно две подменяемые точки чтения. */
export interface OccurrenceChecklistControllerDeps {
  /** Строка `occurrences` по серверному id; `null` — даты в проекции нет. */
  readonly readOccurrence: (occurrenceId: string) => Promise<OccurrenceRecord | null>;
  /**
   * Пункты документа в режиме авторитета `authority`.
   *
   * Режим приходит аргументом, а не вычисляется внутри: путь `overlay` обязан
   * звать ридер без `checked` (AD-20), и выбор виден в одном месте.
   */
  readonly readItems: (
    occurrence: OccurrenceRecord,
    authority: ChecklistAuthority,
  ) => Promise<readonly OccurrenceChecklistItem[]>;
}

/** Контроллер секции пунктов. */
export interface OccurrenceChecklistController {
  getView(): OccurrenceChecklistView;
  subscribe(listener: () => void): () => void;
  /** Загружает пункты выбранной даты; `null` — очищает секцию. */
  load(occurrenceId: string | null): Promise<void>;
  dispose(): void;
}

/** Код отказа чтения пунктов, когда ошибка не типизирована движком контента. */
const CHECKLIST_READ_FAILED = 'CHECKLIST_READ_FAILED';

/** Разбирает отказ чтения в код: `ChecklistReadError` отдаёт свой код как есть. */
function readErrorCodeOf(error: unknown): string {
  return error instanceof ChecklistReadError ? error.code : CHECKLIST_READ_FAILED;
}

/**
 * Создаёт контроллер секции пунктов (AC3, AC4).
 *
 * Ответ, обогнанный новым выбором, не применяется: пользователь мог выбрать
 * другую дату, пока документ читался, и показать пункты прошлой даты под новой
 * было бы прямой ложью.
 */
export function createOccurrenceChecklistController(
  deps: OccurrenceChecklistControllerDeps,
): OccurrenceChecklistController {
  const listeners = new Set<() => void>();
  let view: OccurrenceChecklistView = EMPTY_OCCURRENCE_CHECKLIST_VIEW;
  let requested: string | null = null;
  let disposed = false;

  const emit = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    getView(): OccurrenceChecklistView {
      return view;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    async load(occurrenceId: string | null): Promise<void> {
      if (disposed) return;

      requested = occurrenceId;

      if (occurrenceId === null) {
        view = EMPTY_OCCURRENCE_CHECKLIST_VIEW;
        emit();

        return;
      }

      view = { ...view, occurrenceId, phase: 'loading', errorCode: null };
      emit();

      let occurrence: OccurrenceRecord | null;

      try {
        occurrence = await deps.readOccurrence(occurrenceId);
      } catch {
        if (disposed || requested !== occurrenceId) return;

        view = {
          ...EMPTY_OCCURRENCE_CHECKLIST_VIEW,
          occurrenceId,
          phase: 'error',
          errorCode: CHECKLIST_READ_FAILED,
        };
        emit();

        return;
      }

      if (disposed || requested !== occurrenceId) return;

      if (occurrence === null) {
        // Строки нет — overlay брать неоткуда: это состояние, а не ошибка
        // (AD-24: occurrence существует только после подтверждения сервера).
        view = { ...EMPTY_OCCURRENCE_CHECKLIST_VIEW, occurrenceId };
        emit();

        return;
      }

      const authority = resolveChecklistAuthority(
        occurrence.noteType,
        occurrence.scheduleKind,
      );

      if (authority === null) {
        // Значение вне контракта не подменяется известным (AD-38).
        view = {
          ...EMPTY_OCCURRENCE_CHECKLIST_VIEW,
          occurrenceId,
          phase: 'unsupported',
          hasOccurrence: true,
          overlay: occurrence.checklistState ?? {},
          overlayKeyCount: Object.keys(occurrence.checklistState ?? {}).length,
        };
        emit();

        return;
      }

      let items: readonly OccurrenceChecklistItem[];

      try {
        items = await deps.readItems(occurrence, authority);
      } catch (error) {
        if (disposed || requested !== occurrenceId) return;

        view = {
          ...EMPTY_OCCURRENCE_CHECKLIST_VIEW,
          occurrenceId,
          phase: 'error',
          authority,
          hasOccurrence: true,
          errorCode: readErrorCodeOf(error),
        };
        emit();

        return;
      }

      if (disposed || requested !== occurrenceId) return;

      const overlay = occurrence.checklistState ?? {};

      view = {
        occurrenceId,
        phase: 'ready',
        authority,
        rows: resolveOccurrenceChecklist({ items, overlay, mode: authority }),
        itemIds: items.map((item) => item.id),
        overlay,
        overlayKeyCount: Object.keys(overlay).length,
        errorCode: null,
        hasOccurrence: true,
      };
      emit();
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };
}

/** Открытый документ: наружу нужен только `Y.Doc`, владелец — вызывающий. */
export interface OccurrenceDocumentHandle {
  readonly doc: Y.Doc;
}

/** Открытие документа: `openNoteDocument` контентного слоя (AD-43). */
export type OccurrenceDocumentOpener = (input: {
  readonly noteId: string;
  readonly generation: number;
  readonly noteType: string;
}) => Promise<OccurrenceDocumentHandle>;

/** Зависимости сборки с настоящими точками чтения. */
export interface AppOccurrenceChecklistInput {
  /** Выбранная дата; `null` — секции нет. */
  readonly occurrenceId: string | null;
  /** Точка открытия базы; в приложении — `openAppDatabase`. */
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
  /** Точка открытия документа; по умолчанию — `openNoteDocument` (AD-43). */
  readonly openDocument?: OccurrenceDocumentOpener;
}

/**
 * Собирает контроллер с настоящими портами: SQLite и контентный слой.
 *
 * Отдельная функция, потому что проводку «дата → строка проекции → документ →
 * строки чек-листа» нужно проверять без рендерера: хук и тест зовут одну сборку.
 */
export function createAppOccurrenceChecklistController(
  input: AppOccurrenceChecklistInput,
): OccurrenceChecklistController {
  const openDatabase = input.openDatabase ?? openAppDatabase;
  const openDocument: OccurrenceDocumentOpener =
    input.openDocument ??
    ((documentInput) =>
      openNoteDocument({
        noteId: documentInput.noteId,
        generation: documentInput.generation,
        noteType: documentInput.noteType,
      }));

  return createOccurrenceChecklistController({
    readOccurrence: async (occurrenceId) => {
      const db = await openDatabase();

      return readOccurrence(db.driver, occurrenceId);
    },
    readItems: async (occurrence, authority) => {
      const db = await openDatabase();
      const notes = await listByIds(db.driver, [occurrence.noteId]);
      const note = notes[0];

      if (note === undefined) {
        // Заметки в проекции нет — документа тоже: пунктов нет, и создавать их
        // из «наверное, чек-лист» нельзя (AD-43).
        return [];
      }

      const opened = await openDocument({
        noteId: note.id,
        generation: note.noteGeneration,
        noteType: note.type,
      });

      try {
        // Режим авторитета решает, читается ли `checked` вовсе (AD-20, AD-49).
        return authority === 'overlay'
          ? readChecklistItems(opened.doc)
          : readChecklistItemsWithChecked(opened.doc);
      } finally {
        // Документ принадлежит вызывающему: за собой закрываем (AD-27).
        opened.doc.destroy();
      }
    },
  });
}

/** Параметры хука. */
export interface UseOccurrenceChecklistOptions extends AppOccurrenceChecklistInput {
  /** Версия локальной проекции: рост перечитывает пункты. */
  readonly revision?: number;
}

/** Результат хука: представление плюс перечитывание. */
export interface OccurrenceChecklistResult extends OccurrenceChecklistView {
  /** Перечитывает пункты выбранной даты (например, после подтверждения). */
  reload: () => void;
}

/**
 * Подписывает экран на пункты выбранной даты (AC3, AC4, AC5).
 *
 * Сети нет вовсе: строка проекции и документ читаются из SQLite. Переключение
 * пункта эту секцию не оптимистично не меняет — экран перечитывает её после
 * постановки команды, как и подтверждённое расписание (AD-24).
 */
export function useOccurrenceChecklist(
  options: UseOccurrenceChecklistOptions,
): OccurrenceChecklistResult {
  const { occurrenceId, revision = 0 } = options;

  const controller = useMemo(
    () =>
      createAppOccurrenceChecklistController({
        occurrenceId,
        ...(options.openDatabase === undefined
          ? {}
          : { openDatabase: options.openDatabase }),
        ...(options.openDocument === undefined
          ? {}
          : { openDocument: options.openDocument }),
      }),
    [occurrenceId, options.openDatabase, options.openDocument],
  );

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  useEffect(() => {
    void controller.load(occurrenceId);
  }, [controller, occurrenceId, revision]);

  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const reload = useCallback(() => {
    void controller.load(occurrenceId);
  }, [controller, occurrenceId]);

  return { ...view, reload };
}

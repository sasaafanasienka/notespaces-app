/**
 * `useChecklistEditor` — тонкая композиция порта сессии и чистой модели (E9-S2,
 * AC1–AC6; AD-27, AD-41, AD-50).
 *
 * Почему хук такой маленький. Все решения уже приняты: строки, пустое состояние,
 * доступность действий и отказы — в `checklistEditorState`, запись — в порту
 * `readChecklistDocument()` (`noteSession.ts`), который зовёт единственную дверь
 * `commitChecklistMutation`. Здесь остаётся только связать их с React: модель
 * пересчитывается по идентичности порта, действия — стабильные колбэки.
 *
 * Почему документ приходит портом, а не `Y.Doc`. Владелец документа — контроллер
 * открытой заметки (AD-27), а экран не имеет права ни держать `Y.Doc`, ни
 * импортировать движок (AD-50). Порт пересоздаётся при каждом изменении документа
 * (страница держит его по `checklistRevision`), поэтому модель перечитывает пункты
 * ровно тогда, когда они могли измениться, — и не читает живой документ в обход
 * снимка (AD-41).
 *
 * Чего здесь нет: второго владельца документа, локальной копии пунктов, второго
 * пути записи и второго резолвера `checked` (авторитет режима — S3).
 */

import { useMemo } from 'react';

import type { ChecklistMutation } from '@/shared/lib/content';

import {
  addChecklistItemMutation,
  removeChecklistItemMutation,
  setChecklistItemTextMutation,
} from './checklistMutations';
import {
  resolveChecklistEditorState,
  type ChecklistEditorState,
} from './checklistEditorState';
import type {
  NoteChecklistMutationResult,
  NoteSessionChecklistDocument,
} from './noteSession';

/** Что нужно хуку: порт сессии или `null`, если чек-листа здесь нет (AC1). */
export interface UseChecklistEditorOptions {
  /** Порт чек-листа из `useOpenNote`; `null` — документа/двери записи нет. */
  readonly document: NoteSessionChecklistDocument | null;
  /** `notes.type` из снимка: править пункты можно только у `CHECKLIST`. */
  readonly noteType: string;
}

/** Результат хука: готовое состояние экрана и три действия (AC2–AC4). */
export interface ChecklistEditorResult {
  /** Строки, пустое состояние, доступность и отказы чтения (AC1, AC5). */
  readonly state: ChecklistEditorState;
  /** Добавляет один пункт в конец (AC2). */
  addItem(): Promise<NoteChecklistMutationResult>;
  /** Меняет текст пункта, не пересоздавая его (AC3). */
  setItemText(itemId: string, text: string): Promise<NoteChecklistMutationResult>;
  /** Удаляет пункт по `id` (AC4). */
  removeItem(itemId: string): Promise<NoteChecklistMutationResult>;
}

/**
 * Отказ «документа нет»: действий без порта не существует, и это тот же код, что
 * у закрытой сессии, — строка хвоста не появится, кадра не будет.
 */
function noDocument(): Promise<NoteChecklistMutationResult> {
  return Promise.resolve({ ok: false, code: 'SESSION_CLOSED' });
}

/**
 * Собирает состояние экрана и три действия над пунктами (AC2–AC4).
 *
 * Вынесено из хука, чтобы тот же код можно было проверить без React: рендерера в
 * стеке нет, а «добавить/править/удалить» доказывается на настоящем `Y.Doc` и
 * настоящей SQLite. Хук ниже — только `useMemo` поверх этой функции, поэтому
 * проверенная композиция и работающая в приложении — одна и та же.
 *
 * Модель читает порт в момент вызова, а не в эффекте: чтение синхронное и чистое
 * (документ уже открыт сессией), а эффект дал бы лишний кадр с пустым списком на
 * каждом изменении документа.
 */
export function createChecklistEditor(
  document: NoteSessionChecklistDocument | null,
  noteType: string,
): ChecklistEditorResult {
  const state = resolveChecklistEditorState({
    noteType,
    schemaVersion: document?.schemaVersion ?? null,
    read: document === null ? null : document.readItems(),
  });

  const apply = (
    build: () => ChecklistMutation,
  ): Promise<NoteChecklistMutationResult> =>
    document === null ? noDocument() : document.applyChecklistMutation(build());

  return {
    state,
    addItem: () => apply(addChecklistItemMutation),
    setItemText: (itemId: string, text: string) =>
      apply(() => setChecklistItemTextMutation(itemId, text)),
    removeItem: (itemId: string) => apply(() => removeChecklistItemMutation(itemId)),
  };
}

/**
 * Хук экрана чек-листа: та же композиция, пересобранная по идентичности порта.
 *
 * Порт пересоздаётся страницей на каждое изменение документа (по
 * `checklistRevision`), поэтому `useMemo` даёт новый снимок ровно тогда, когда
 * пункты могли измениться, и не читает живой документ в обход снимка (AD-41).
 */
export function useChecklistEditor(options: UseChecklistEditorOptions): ChecklistEditorResult {
  const { document, noteType } = options;

  return useMemo(() => createChecklistEditor(document, noteType), [document, noteType]);
}

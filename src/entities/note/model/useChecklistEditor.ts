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
 * пути записи и второго резолвера `checked`. Режим авторитета приходит готовым
 * решением (E9-S3: `checklistCheckAction` поверх `resolveChecklistAuthority`), а
 * модель только переводит его в доступность действий и следующее значение.
 */

import { useMemo } from 'react';

import type { ChecklistMutation } from '@/shared/lib/content';

import {
  addChecklistItemMutation,
  removeChecklistItemMutation,
  setChecklistItemCheckedMutation,
  setChecklistItemTextMutation,
} from './checklistMutations';
import {
  resolveChecklistEditorState,
  type ChecklistCheckMode,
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
  /**
   * Режим авторитета `checked` (E9-S3, AC3, AC4).
   *
   * Необязателен: по умолчанию `document` — поведение S2 для вызовов без контекста
   * расписания. Экран всегда передаёт настоящее решение `checklistCheckAction`.
   */
  readonly checkMode?: ChecklistCheckMode;
  /**
   * Есть правка, которую сокет ещё не принял (E9-S5, AC1).
   *
   * Берётся из снимка сессии (`NoteSessionView.pendingSend`): модель не считает
   * строки хвоста и не читает базу, она только показывает состояние «сохранено,
   * ждёт отправки». Необязателен — без него поведение S2–S4.
   */
  readonly pendingSend?: boolean;
  /**
   * Сколько чужих клиентов видит сессия (E10-S3; AD-4).
   *
   * Берётся из снимка сессии (`NoteSessionView.checklistPeers`), а не из движка:
   * экран и модель не знают awareness. `0` (и отсутствие поля) — поведение E9:
   * перестановка доступна по позиции; `> 0` — `canMove*`/`canReorder` ложны, и
   * причина приходит из словаря действий (AC2).
   */
  readonly peerCount?: number;
  /**
   * Код коллизии входящего апдейта (E10-S4, AC4, AC5; AD-43).
   *
   * Берётся из снимка сессии (`NoteSessionView.checklistCollisionCode`), а не
   * считается здесь: решение об отказе принял контентный слой. Заданный код
   * делает экран read-only (строки остаются видны), отсутствие — поведение E9.
   */
  readonly collisionCode?: string | null;
}

/** Результат хука: готовое состояние экрана и действия над пунктами (AC2–AC4). */
export interface ChecklistEditorResult {
  /** Строки, пустое состояние, доступность и отказы чтения (AC1, AC5). */
  readonly state: ChecklistEditorState;
  /** Добавляет один пункт в конец (AC2). */
  addItem(): Promise<NoteChecklistMutationResult>;
  /** Меняет текст пункта, не пересоздавая его (AC3). */
  setItemText(itemId: string, text: string): Promise<NoteChecklistMutationResult>;
  /** Удаляет пункт по `id` (AC4). */
  removeItem(itemId: string): Promise<NoteChecklistMutationResult>;
  /** Ставит отметку в документе — только в документном режиме (E9-S3, AC3). */
  setItemChecked(itemId: string, checked: boolean): Promise<NoteChecklistMutationResult>;
  /** Переставляет пункт на позицию `toIndex` (E9-S3, AC1, AC2). */
  moveItem(itemId: string, toIndex: number): Promise<NoteChecklistMutationResult>;
  /** Поднимает пункт на одну позицию (E9-S3, AC5). */
  moveUp(itemId: string): Promise<NoteChecklistMutationResult>;
  /** Опускает пункт на одну позицию (E9-S3, AC5). */
  moveDown(itemId: string): Promise<NoteChecklistMutationResult>;
}

/**
 * Отказ «документа нет»: действий без порта не существует, и это тот же код, что
 * у закрытой сессии, — строка хвоста не появится, кадра не будет.
 */
function noDocument(): Promise<NoteChecklistMutationResult> {
  return Promise.resolve({ ok: false, code: 'SESSION_CLOSED' });
}

/**
 * Отказ «такого пункта в документе нет» (E9-S3, AC1): позиции взять неоткуда.
 *
 * Возвращается без обращения к двери записи: пункта нет в прочитанных строках
 * (удалён, документ отвергнут чтением), и переставлять нечего. Код — из словаря
 * контентного слоя (AD-38), второй словарь не заводится.
 */
function refuseMissingItem(): Promise<NoteChecklistMutationResult> {
  return Promise.resolve({ ok: false, code: 'CHECKLIST_UNSUPPORTED_ITEM' });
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
  checkMode: ChecklistCheckMode = 'document',
  pendingSend = false,
  peerCount = 0,
  collisionCode: string | null = null,
): ChecklistEditorResult {
  const state = resolveChecklistEditorState({
    noteType,
    schemaVersion: document?.schemaVersion ?? null,
    // Режим авторитета приходит готовым решением (E9-S3, AC3, AC4): в режиме
    // overlay документный `checked` не читается вовсе (AD-20).
    checkMode,
    // «Ещё не передано» — готовый факт сессии, а не измерение модели (E9-S5).
    pendingSend,
    // Число чужих клиентов — факт снимка сессии (E10-S3, AC2): модель умножает на
    // него доступность перестановки, политику не переписывая.
    peerCount,
    // Коллизия входящего апдейта (E10-S4, AC4): тот же способ — готовый факт
    // снимка, а не второй расчёт доступности.
    collisionCode,
    read: document === null ? null : document.readItems(checkMode),
  });

  const apply = (
    build: () => ChecklistMutation,
  ): Promise<NoteChecklistMutationResult> =>
    document === null ? noDocument() : document.applyChecklistMutation(build());

  const positionOf = (itemId: string): number | null => {
    const row = state.rows.find((entry) => entry.id === itemId);

    return row === undefined ? null : row.position;
  };

  const move = (itemId: string, offset: -1 | 1): Promise<NoteChecklistMutationResult> => {
    // Порядок проверок тот же, что у остальных действий: без порта действия нет
    // вовсе (закрытая сессия), и только потом «такого пункта в списке нет».
    if (document === null) return noDocument();

    const position = positionOf(itemId);

    if (position === null) return refuseMissingItem();

    return document.reorderChecklistItem(itemId, position + offset);
  };

  return {
    state,
    addItem: () => apply(addChecklistItemMutation),
    setItemText: (itemId: string, text: string) =>
      apply(() => setChecklistItemTextMutation(itemId, text)),
    removeItem: (itemId: string) => apply(() => removeChecklistItemMutation(itemId)),
    setItemChecked: (itemId: string, checked: boolean) =>
      apply(() => setChecklistItemCheckedMutation(itemId, checked)),
    moveItem: (itemId: string, toIndex: number) =>
      document === null ? noDocument() : document.reorderChecklistItem(itemId, toIndex),
    moveUp: (itemId: string) => move(itemId, -1),
    moveDown: (itemId: string) => move(itemId, 1),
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
  const {
    document,
    noteType,
    checkMode = 'document',
    pendingSend = false,
    peerCount = 0,
    collisionCode = null,
  } = options;

  return useMemo(
    () => createChecklistEditor(document, noteType, checkMode, pendingSend, peerCount, collisionCode),
    [document, noteType, checkMode, pendingSend, peerCount, collisionCode],
  );
}

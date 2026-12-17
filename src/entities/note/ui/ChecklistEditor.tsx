/**
 * Список пунктов чек-листа (E9-S2, AC1, AC2, AC5, AC6; AD-50, AD-52, AD-53).
 *
 * Что решает компонент, а что — нет. Решение «что показать» уже принято чистой
 * моделью (`checklistEditorState`): строки в порядке документа, пустое состояние,
 * код отказа чтения. Здесь только разметка по этому решению: ни одного `if` про
 * схему, версию или коды ошибок — экран не разбирает код отказа, он печатает
 * готовый `refusalText` (это сам код, AD-38). Доступность действий тоже посчитана
 * моделью и уходит в срез действий пропсами.
 *
 * Почему строки приходят функцией. Композиция — на странице (AD-50): срез
 * действий не может импортироваться в `entities`, а словарь `testID` строки живёт
 * здесь, чтобы разметка не разъехалась с проверкой AC6. Страница получает
 * `testID` строки аргументом и передаёт его своему `ChecklistItemRow`.
 *
 * `testID` — из словаря ниже, а не литералами в JSX: страж
 * `src/test/__tests__/checklistBoundary.test.ts` проверяет и словарь, и то, что в
 * разметке литералов нет.
 */

import type { ReactNode } from 'react';

import { COPY } from '@/shared/config';
import { Box, Text } from '@/shared/ui';

import type { ChecklistEditorRow, ChecklistEditorState } from '../model/checklistEditorState';

/**
 * `testID` списка, строки и пустого состояния (AC6).
 *
 * Один словарь на всю разметку списка: элементы ищут по нему на устройстве, и
 * литерал в JSX разошёлся бы с проверкой молча.
 */
export const CHECKLIST_EDITOR_TEST_IDS = {
  editor: 'note-checklist-editor',
  item: 'note-checklist-item',
  empty: 'note-checklist-empty',
  /**
   * Состояние «сохранено, но ещё не передано» (E9-S5, AC1).
   *
   * Отдельный `testID`, а не существующий `empty`/`editor`: на устройстве по нему
   * отличают «правка ждёт соединения» от «пунктов нет», и подпись нельзя спутать
   * с отказом.
   */
  pendingSend: 'note-checklist-pending-send',
} as const;

/** Тексты списка: один словарь, а не литералы в разметке (AD-38). */
export const CHECKLIST_EDITOR_TEXTS = {
  empty: COPY.checklist.empty,
  unavailable: COPY.checklist.unavailable,
  refused: COPY.checklist.refused,
  /**
   * Состояние «не сохранено» как факт, а не потеря (E9-S5, AC1; AD-5, AD-47).
   *
   * Формулировка говорит ровно то, что известно: правка уже durable на
   * устройстве, но сервер её ещё не получил, и переотправка произойдёт сама на
   * ближайшем `connected`. Ни «ошибка», ни обещания кнопки здесь нет.
   */
  pendingSend: COPY.checklist.pendingSend,
} as const;

export type ChecklistEditorProps = {
  /** Готовое решение модели: строки, пустое состояние, отказ чтения (AC1, AC5). */
  readonly state: ChecklistEditorState;
  /** Строка списка: `testID` строки передаётся словарём (AC6). */
  readonly renderRow: (row: ChecklistEditorRow, testID: string) => ReactNode;
  /** Действие «Добавить пункт»: рисуется и в пустом состоянии, и под списком. */
  readonly footer?: ReactNode;
  /**
   * Явный режим 2.0.0 (E11-S2): в просмотре контролов нет.
   *
   * Необязателен и по умолчанию `true` — поведение E9 для старых вызовов.
   * `false` гарантирует отсутствие footer даже если композиция ошиблась.
   */
  readonly interactive?: boolean;
};

export function ChecklistEditor({
  state,
  renderRow,
  footer,
  interactive = true,
}: ChecklistEditorProps) {
  return (
    <Box gap="md" testID={CHECKLIST_EDITOR_TEST_IDS.editor}>
      {state.kind === 'refused' ? (
        <Box gap="sm" padding="sm" radius="md" border="subtle" background="surface">
          <Text variant="caption" tone="muted">
            {CHECKLIST_EDITOR_TEXTS.refused}
          </Text>
          {/*
            Код отказа — как есть (AD-38): экран не выдумывает текст и не
            превращает неизвестное в известное. Документ при этом не «чинится»
            (AD-43), а правка выключена решением модели.
          */}
          <Text variant="caption" tone="danger">
            {state.refusalText}
          </Text>
        </Box>
      ) : null}

      {state.kind === 'unavailable' ? (
        <Text variant="caption" tone="muted">
          {CHECKLIST_EDITOR_TEXTS.unavailable}
        </Text>
      ) : null}

      {state.kind === 'items' && state.empty ? (
        <Text variant="caption" tone="muted" testID={CHECKLIST_EDITOR_TEST_IDS.empty}>
          {CHECKLIST_EDITOR_TEXTS.empty}
        </Text>
      ) : null}

      {/*
        Состояние «сохранено, но ещё не передано» (E9-S5, AC1). Оно не отбирает ни
        строк, ни действий: правка durable и редактирование продолжается, а флаг
        снимает переотправка на `connected`. Ни кнопки, ни второго экрана.
      */}
      {state.pendingSend ? (
        <Text variant="caption" tone="muted" testID={CHECKLIST_EDITOR_TEST_IDS.pendingSend}>
          {CHECKLIST_EDITOR_TEXTS.pendingSend}
        </Text>
      ) : null}

      {state.kind === 'items'
        ? state.rows.map((row) => renderRow(row, CHECKLIST_EDITOR_TEST_IDS.item))
        : null}

      {/*
        Действие «Добавить пункт» есть только там, где правка возможна: у отказа
        чтения документ вне схемы, и кнопка, которая ничего не сделает, была бы
        ложью (AD-38, AD-43).
      */}
      {state.kind === 'items' && interactive ? footer : null}
    </Box>
  );
}

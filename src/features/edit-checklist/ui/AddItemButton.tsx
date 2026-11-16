/**
 * Кнопка «Добавить пункт» (E9-S2, AC2, AC6; AD-41, AD-50, AD-52).
 *
 * Что здесь. Одно нажатие — одно действие: пока запрос в полёте, кнопка выключена
 * (`pending`), поэтому повторное событие или повторный рендер второго пункта не
 * создают. Разрешение на действие даёт модель (`editor.canAdd`): при неизвестной
 * схеме или отказе чтения кнопка выключена, а не «нажмётся и промолчит» (AD-43).
 *
 * Чего здесь нет. Ни документа, ни порта, ни базы: `onAdd` приходит пропсом из
 * страницы и ведёт в порт сессии (`@/entities/note`). `testID` тоже приходит
 * пропсом — литералов в разметке нет (AC6).
 */

import { useCallback, useRef, useState } from 'react';

import type { ChecklistEditorState, NoteChecklistMutationResult } from '@/entities/note';
import { Box, Button, Text } from '@/shared/ui';

import {
  canRunChecklistAction,
  checklistActionStatus,
  resolveChecklistActionState,
  type ChecklistActionStatus,
} from '../model/checklistActionState';

export type AddItemButtonProps = {
  /** `testID` кнопки: словарь ведёт страница (AC6). */
  readonly testID: string;
  /** Готовое состояние экрана: оно решает, доступно ли действие (AC2). */
  readonly editor: ChecklistEditorState;
  /** Добавляет один пункт через порт сессии (AC2). */
  readonly onAdd: () => Promise<NoteChecklistMutationResult>;
};

export function AddItemButton({ testID, editor, onAdd }: AddItemButtonProps) {
  const [status, setStatus] = useState<ChecklistActionStatus>('idle');
  const [code, setCode] = useState<string | null>(null);
  const inFlight = useRef(false);

  const plan = resolveChecklistActionState({ action: 'add', status, code, editor });

  const press = useCallback(() => {
    // Guard до ожидания: два события подряд не создают два пункта.
    if (inFlight.current || !canRunChecklistAction(editor, 'add')) {
      return;
    }

    inFlight.current = true;
    setStatus('pending');
    setCode(null);

    void onAdd().then(
      (result) => {
        const next = checklistActionStatus(result);
        inFlight.current = false;
        setStatus(next.status);
        setCode(next.code);
      },
      () => {
        inFlight.current = false;
        setStatus('failed');
        setCode(null);
      },
    );
  }, [editor, onAdd]);

  return (
    <Box gap="sm">
      <Button
        size="sm"
        onPress={press}
        isDisabled={!plan.enabled}
        testID={testID}
        accessibilityLabel={plan.label}
      >
        {plan.label}
      </Button>
      {plan.failureText === null ? null : (
        <Text variant="caption" tone="danger">
          {plan.failureText}
        </Text>
      )}
    </Box>
  );
}

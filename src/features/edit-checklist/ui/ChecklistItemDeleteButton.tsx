/**
 * Кнопка удаления пункта (E9-S2, AC4, AC6; AD-41, AD-50, AD-52).
 *
 * Одно нажатие — одно удаление: пока запрос в полёте, кнопка выключена, поэтому
 * повторное событие не удаляет второй пункт. Доступность решает модель
 * (`editor.canRemove`), а `testID` приходит пропсом из словаря страницы (AC6).
 *
 * Чего здесь нет: документа, `removeItemById` и базы. Удаление уходит в порт сессии
 * через `onRemove` — ту же дверь записи, что и остальные правки (AD-5, AD-27).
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

export type ChecklistItemDeleteButtonProps = {
  /** `testID` кнопки: словарь ведёт страница (AC6). */
  readonly testID: string;
  /** Готовое состояние экрана: оно решает, доступно ли удаление (AC4). */
  readonly editor: ChecklistEditorState;
  /** Удаляет пункт через порт сессии (AC4). */
  readonly onRemove: () => Promise<NoteChecklistMutationResult>;
};

export function ChecklistItemDeleteButton({
  testID,
  editor,
  onRemove,
}: ChecklistItemDeleteButtonProps) {
  const [status, setStatus] = useState<ChecklistActionStatus>('idle');
  const [code, setCode] = useState<string | null>(null);
  const inFlight = useRef(false);

  const plan = resolveChecklistActionState({ action: 'remove', status, code, editor });

  const press = useCallback(() => {
    if (inFlight.current || !canRunChecklistAction(editor, 'remove')) {
      return;
    }

    inFlight.current = true;
    setStatus('pending');
    setCode(null);

    void onRemove().then(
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
  }, [editor, onRemove]);

  return (
    <Box gap="sm">
      <Button
        size="sm"
        variant="danger"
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

import { useCallback, useEffect, useMemo, useState } from 'react';

import { COPY } from '@/shared/config';
import { Box, Button, Text } from '@/shared/ui';

import {
  CREATE_NOTE_TEST_IDS,
  createAppCreateNoteController,
  type CreateNoteState,
} from '../model/createNoteState';

/**
 * Кнопка «Создать заметку» (E6-S8, AC1, AC6; AD-24, AD-28, AD-50).
 *
 * Единственная точка, где пользователь инициирует создание: страница передаёт
 * только workspace и обработчик перечитывания списка, а транзакцию пишет срез
 * `features/create-note`. Кнопка доступна и в `DEGRADED`: создание офлайн —
 * штатный путь, а не деградация (AD-18, AD-28).
 *
 * Черновик сразу виден в списке, но открывать его не обязательно: обработчик
 * `onCreated` принадлежит странице, и она решает, вести ли пользователя в
 * заметку.
 */
export type CreateNoteButtonProps = {
  /** Workspace намерения; `null` — создавать некуда. */
  readonly workspaceId: string | null;
  /** Список перечитывается после создания (черновик из outbox). */
  readonly onCreated?: (noteId: string) => void;
  /** Дополнительный запрет: например, пока показана корзина. */
  readonly isDisabled?: boolean;
};

export function CreateNoteButton({ workspaceId, onCreated, isDisabled = false }: CreateNoteButtonProps) {
  const controller = useMemo(
    () =>
      workspaceId === null ? null : createAppCreateNoteController({ workspaceId, onCreated }),
    [workspaceId, onCreated],
  );

  const [state, setState] = useState<CreateNoteState>(controller?.getState() ?? {
    status: 'idle',
    noteId: null,
    error: null,
  });

  useEffect(() => {
    if (controller === null) return;

    // Новый контроллер (смена workspace) начинается с собственного состояния, а не
    // с прошлого «создано»: иначе кнопка показывала бы чужой результат.
    setState(controller.getState());

    const unsubscribe = controller.subscribe(() => {
      setState(controller.getState());
    });

    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, [controller]);

  const press = useCallback(() => {
    void controller?.run();
  }, [controller]);

  const busy = state.status === 'creating';

  return (
    <Box gap="sm">
      <Button
        size="sm"
        onPress={press}
        isDisabled={isDisabled || busy || workspaceId === null}
        testID={CREATE_NOTE_TEST_IDS.button}
        accessibilityLabel={COPY.notes.createNote}
      >
        {busy ? COPY.notes.creatingNote : COPY.common.create}
      </Button>
      {state.error === null ? null : (
        <Text variant="caption" tone="danger" testID={CREATE_NOTE_TEST_IDS.error}>
          {state.error}
        </Text>
      )}
    </Box>
  );
}

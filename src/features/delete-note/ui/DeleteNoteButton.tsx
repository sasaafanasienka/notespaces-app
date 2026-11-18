import { useCallback, useState } from 'react';
import { Pressable } from 'react-native';

import { COPY } from '@/shared/config';
import { Box, Button, Text } from '@/shared/ui';

import { deleteNoteAction } from '../model/deleteNoteState';

/**
 * Кнопка «Удалить» в строке обычного списка (E6-S8, AC3, AC6).
 *
 * Среза действия, а не страницы: страница не ходит в движок (AD-50). Версия
 * приходит из проекции — кнопка не придумывает `baseVersion`. После постановки
 * команды строка скрывается из списка (намерение выражено), поэтому обработчик
 * `onChanged` перечитывает список; ошибка остаётся рядом с кнопкой.
 */
export type DeleteNoteButtonProps = {
  /** Заметка, которую убираем в корзину. */
  readonly noteId: string;
  /** `notes.version` строки: `baseVersion` команды (AC3). */
  readonly baseVersion: number;
  /** Список перечитывается после постановки команды. */
  readonly onChanged?: () => void;
  /** `testID` кнопки: разметку задаёт страница (AC6). */
  readonly testID: string;
  /**
   * Как выглядит действие: `button` — отдельная кнопка под строкой (корзина,
   * старые места), `menu` — строка в поповере трёх точек. Логика удаления одна,
   * меняется только оболочка.
   */
  readonly appearance?: 'button' | 'menu';
};

export function DeleteNoteButton({
  noteId,
  baseVersion,
  onChanged,
  testID,
  appearance = 'button',
}: DeleteNoteButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const press = useCallback(() => {
    if (busy) return;

    setBusy(true);
    setError(null);

    void deleteNoteAction(noteId, baseVersion).then(
      () => {
        setBusy(false);
        onChanged?.();
      },
      () => {
        setBusy(false);
        setError(COPY.notes.deleteFailed);
      },
    );
  }, [baseVersion, busy, noteId, onChanged]);

  if (appearance === 'menu') {
    return (
      <Box gap="xs">
        <Pressable
          onPress={press}
          disabled={busy}
          className="rounded-xl px-3 py-3"
          testID={testID}
          accessibilityRole="button"
          accessibilityLabel={COPY.notes.deleteNoteA11y}
          accessibilityState={{ disabled: busy }}
        >
          <Text variant="body" tone="danger">
            {busy ? COPY.notes.deletingNote : COPY.common.delete}
          </Text>
        </Pressable>

        {error === null ? null : (
          <Text variant="caption" tone="danger">
            {error}
          </Text>
        )}
      </Box>
    );
  }

  return (
    <Box className="flex-row justify-end items-center" gap="sm">
      {error === null ? null : (
        <Text variant="caption" tone="danger">
          {error}
        </Text>
      )}
      <Button
        size="sm"
        variant="danger"
        onPress={press}
        isDisabled={busy}
        testID={testID}
        accessibilityLabel={COPY.notes.deleteNoteA11y}
      >
        {busy ? COPY.notes.deletingNote : COPY.common.delete}
      </Button>
    </Box>
  );
}

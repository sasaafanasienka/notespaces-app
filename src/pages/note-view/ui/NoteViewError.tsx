/**
 * Отказ загрузки открытой заметки с повтором (E3-S6, AC2).
 *
 * `error` — это не «контент недоступен»: сеть вернулась — повтор сработает.
 * Поэтому здесь есть кнопка, а у `unavailable` её нет. Текст приходит из ядра
 * экрана; пустого сообщения не бывает (иначе пользователь увидел бы кнопку без
 * причины).
 */

import { COPY } from '@/shared/config';
import { Box, Button, Text } from '@/shared/ui';

export type NoteViewErrorProps = {
  /** Текст отказа из состояния экрана; непустой. */
  readonly message: string;
  /** Повтор загрузки; уже показанный контент не теряется (AC2). */
  readonly onRetry: () => void;
};

/** Сообщение и кнопка повтора (AC2). */
export function NoteViewError({ message, onRetry }: NoteViewErrorProps) {
  return (
    <Box padding="lg" gap="sm" align="center" testID="note-view-error">
      <Text variant="subtitle" align="center">
        {COPY.noteView.errorTitle}
      </Text>
      <Text variant="body" tone="muted" align="center">
        {message}
      </Text>
      <Button onPress={onRetry} testID="note-view-retry">
        {COPY.common.retry}
      </Button>
    </Box>
  );
}

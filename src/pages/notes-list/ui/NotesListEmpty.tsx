import { COPY } from '@/shared/config';
import { Box, Text } from '@/shared/ui';

/**
 * Пустое состояние списка заметок (AC3).
 *
 * Показывается только после того, как первая страница прочитана и строк нет:
 * до этого на экране скелетоны, поэтому «нет заметок» не мигает на старте.
 * Это состояние, а не ошибка: у пустого личного workspace (новый аккаунт) нет ни
 * причины, ни кнопки повтора. Текстом, без кнопки «создать»: создание заметки —
 * вне объёма эпика.
 */
export function NotesListEmpty() {
  return (
    <Box padding="lg" gap="sm" align="center" testID="notes-list-empty">
      <Text variant="subtitle">{COPY.notes.emptyTitle}</Text>
      <Text tone="muted" align="center">
        {COPY.notes.emptyText}
      </Text>
    </Box>
  );
}

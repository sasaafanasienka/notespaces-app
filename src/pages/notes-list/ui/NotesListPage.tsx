import { APP_NAME, APP_VERSION } from '@/shared/config';
import { Box, Button, Screen, Text } from '@/shared/ui';

/**
 * Страница-заглушка списка заметок.
 *
 * Переведена на обёртки `shared/ui` (Story 1.3, AC5): ни hex, ни
 * `StyleSheet`, ни прямого импорта кита. Цвета берутся из семантических
 * токенов, поэтому страница меняет вид вместе с системной темой.
 *
 * `Button` здесь отключён и существует только для того, чтобы спайк
 * проверял все четыре обёртки в рантайме, включая интерактивный путь кита.
 * Само действие появится в Story 1.6 вместе со списком.
 */
export function NotesListPage() {
  return (
    <Screen>
      <Box padding="md" gap="md">
        <Text variant="title">{APP_NAME}</Text>
        <Box background="surface" border="subtle" radius="md" padding="md" gap="sm">
          <Text variant="subtitle">{`Версия ${APP_VERSION}`}</Text>
          <Text tone="muted">Список заметок появится в Story 1.6</Text>
          <Button isDisabled>Создать заметку</Button>
          <Text variant="caption" tone="muted">
            Действие станет доступно в Story 1.6
          </Text>
        </Box>
      </Box>
    </Screen>
  );
}

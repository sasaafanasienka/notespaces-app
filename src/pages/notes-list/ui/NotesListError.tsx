import { COPY } from '@/shared/config';
import { Box, Button, Text } from '@/shared/ui';

/**
 * Состояние «не удалось» с повтором (AC3).
 *
 * Один компонент на три случая — отказ чтения списка, отказ резолва workspace и
 * отказ обновления проекции, — потому что они отличаются только текстом и тем,
 * есть ли что повторять. Вёрстка и токены живут в `shared/ui` (AD-52, AD-53),
 * решение «есть ли повтор» принимает чистое ядро `model/screenState.ts`.
 *
 * `testID` приходит снаружи: проверка на устройстве различает состояния по нему,
 * а не по формулировке текста.
 */
export type NotesListErrorProps = {
  /** `testID` контейнера: `notes-list-error`, `notes-list-workspace-error` и т. п. */
  readonly testID: string;
  /** Заголовок состояния: что именно не удалось. */
  readonly title: string;
  /** Подробность: причина или что делать дальше. */
  readonly message: string;
  /** Повтор; отсутствует — повтор бессмысленен (например, нет личного workspace). */
  readonly onRetry?: () => void;
  /** `testID` кнопки повтора. */
  readonly retryTestID?: string;
  /** Подпись кнопки повтора. */
  readonly retryLabel?: string;
};

export function NotesListError({
  testID,
  title,
  message,
  onRetry,
  retryTestID,
  retryLabel = COPY.common.retry,
}: NotesListErrorProps) {
  return (
    <Box padding="lg" gap="md" align="center" testID={testID}>
      <Text variant="subtitle" tone="danger">
        {title}
      </Text>
      <Text tone="muted" align="center">
        {message}
      </Text>
      {onRetry === undefined ? null : (
        <Button onPress={onRetry} testID={retryTestID} accessibilityLabel={retryLabel}>
          {retryLabel}
        </Button>
      )}
    </Box>
  );
}

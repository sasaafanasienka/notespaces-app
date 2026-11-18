/**
 * Терминальное состояние «контент не загружен» (E3-S6, AC2; AD-55).
 *
 * `unavailable` — не ошибка сети: причина терминальна (`404`/`409`/схема или
 * вытеснение по бюджету), и повторять её автоматически значило бы обещать
 * пользователю то, чего не будет. Поэтому здесь нет кнопки: причина названа, а
 * восстановление возможно только через сеть и следующий успешный `GET`
 * (AD-55).
 */

import { COPY } from '@/shared/config';
import { Box, Text } from '@/shared/ui';

export type NoteViewUnavailableProps = {
  /** Причина человеческим языком из ядра экрана; непустая. */
  readonly reason: string;
};

/** «Контент не загружен» и причина (AC2). */
export function NoteViewUnavailable({ reason }: NoteViewUnavailableProps) {
  return (
    <Box padding="lg" gap="sm" align="center" testID="note-view-unavailable">
      <Text variant="subtitle" align="center">
        {COPY.noteView.unavailableTitle}
      </Text>
      <Text variant="body" tone="muted" align="center" testID="note-view-unavailable-reason">
        {reason}
      </Text>
    </Box>
  );
}

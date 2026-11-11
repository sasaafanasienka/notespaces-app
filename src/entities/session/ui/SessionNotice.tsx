/**
 * Баннер деградированной сессии (AC2, AC8).
 *
 * Показывается только в `DEGRADED`: сеть недоступна, refresh не выполнен, но
 * чтение локальных данных разрешено (AD-36). В `AUTHENTICATED` баннера нет, в
 * `REJECTED`/`LOGGED_OUT` экран и так заменяется экраном входа — поэтому
 * `SessionNotice` не решает, куда идти, а только объясняет состояние.
 *
 * Это UI сущности, а не фичи: он не выполняет действий, поэтому живёт в
 * `entities/session` и переиспользуется списком и экраном входа.
 */

import { Box, Text } from '@/shared/ui';
import { useSession } from '../model/useSession';

export function SessionNotice() {
  const { state } = useSession();

  if (state !== 'DEGRADED') {
    return null;
  }

  return (
    <Box
      background="surface"
      padding="sm"
      radius="md"
      border="subtle"
      testID="session-notice-degraded"
    >
      <Text variant="caption" tone="muted" testID="session-notice-degraded-text">
        Нет сети. Показаны сохранённые данные; изменения недоступны до восстановления связи.
      </Text>
    </Box>
  );
}

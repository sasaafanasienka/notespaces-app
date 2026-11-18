import { useCallback, useState } from 'react';

import { sessionActions } from '@/entities/session';
import { COPY } from '@/shared/config';
import { Box, Button, Text } from '@/shared/ui';

/**
 * Явный выход (AC6, AC9).
 *
 * Подтверждение встроенное, а не системный `Alert`: решение о выходе — обычное
 * состояние компонента, его видно на скриншоте и можно нажать на устройстве,
 * не полагаясь на координаты нативного диалога. Выход только явный: ни один
 * другой путь (истёкший токен, отказ сети, `REJECTED`) не вызывает `signOut`
 * (AD-36, AC6).
 *
 * Ошибка выхода показывается текстом, но состояние сессии уже изменилось:
 * движок чистит данные в `finally` и не оставляет пользователя «наполовину
 * вышедшим».
 */

export function SignOutButton() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startConfirm = useCallback(() => {
    setError(null);
    setConfirming(true);
  }, []);

  const cancel = useCallback(() => {
    setConfirming(false);
  }, []);

  const confirm = useCallback(() => {
    if (busy) return;

    setBusy(true);
    void sessionActions.signOut().then(
      () => {
        setBusy(false);
        setConfirming(false);
      },
      () => {
        setBusy(false);
        setError(COPY.session.signOutError);
      },
    );
  }, [busy]);

  if (!confirming) {
    return (
      <Button
        size="sm"
        onPress={startConfirm}
        testID="sign-out"
        accessibilityLabel={COPY.session.signOut}
      >
        {COPY.session.signOut}
      </Button>
    );
  }

  return (
    <Box gap="sm" testID="sign-out-confirm">
      <Text variant="caption" tone="muted">
        {COPY.session.confirmSignOutQuestion}
      </Text>
      <Box className="flex-row" gap="sm">
        <Button
          size="sm"
          variant="danger"
          onPress={confirm}
          isDisabled={busy}
          testID="sign-out-confirm-submit"
          accessibilityLabel={COPY.session.confirmSignOut}
        >
          {busy ? COPY.session.signingOut : COPY.session.signOut}
        </Button>
        <Button
          size="sm"
          onPress={cancel}
          isDisabled={busy}
          testID="sign-out-cancel"
          accessibilityLabel={COPY.common.cancel}
        >
          {COPY.common.cancel}
        </Button>
      </Box>
      {error === null ? null : (
        <Text variant="caption" tone="danger">
          {error}
        </Text>
      )}
    </Box>
  );
}

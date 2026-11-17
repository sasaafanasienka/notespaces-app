/**
 * Экран входа (AC7, AC8).
 *
 * Страница не знает ни про сеть, ни про движок сессии: форму и действия даёт
 * `features/auth`, состояние деградации — `entities/session`, а вся вёрстка
 * собрана из `shared/ui` (AD-52). Ни движка, ни `StyleSheet`, ни hex здесь нет
 * (AD-50, Steiger).
 */

import { SessionNotice } from '@/entities/session';
import { SignInForm } from '@/features/auth';
import { Box, Screen, Text } from '@/shared/ui';

export function SignInPage() {
  return (
    <Screen testID="sign-in-screen">
      <Box fill paddingX="md" paddingY="lg" gap="lg" justify="center">
        <Box gap="sm">
          <Text variant="title">Вход в NoteSpaces</Text>
          <Text variant="caption" tone="muted">
            Войдите или создайте аккаунт. После входа данные хранятся на устройстве и доступны
            без сети.
          </Text>
        </Box>

        <SessionNotice />

        <SignInForm />
      </Box>
    </Screen>
  );
}

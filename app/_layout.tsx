// Стили Uniwind/Tailwind (AD-52, AD-53): точка входа CSS должна быть импортирована один раз,
// в корневом layout приложения, иначе классы не попадут в бандл.
import '../global.css';

import { Stack } from 'expo-router';

import { useSession, useSessionBootstrap } from '@/entities/session';
import { Box, Screen, Skeleton, Text } from '@/shared/ui';

import { AppProviders } from './providers';

/**
 * Session gate (E2-S2, AC8; нарезка §3.1).
 *
 * Решение о маршруте принимает `app`, а не `entities`: маршруты принадлежат
 * этому слою (AD-50), а сущность только отдаёт состояние. Порядок важнее
 * внешнего вида:
 *
 * 1. `restoring` — заставка/скелетон. Пока движок не прочитал vault и не
 *    выполнил refresh, неизвестно, нужен ли вход; показать стек или `/sign-in`
 *    здесь значило бы «вспышку» экрана входа у валидной сессии.
 * 2. Дальше стек рендерится всегда, а группу экранов выбирает
 *    `Stack.Protected`: при `LOGGED_OUT`/`REJECTED` доступен только
 *    `/sign-in`, при `AUTHENTICATED`/`DEGRADED` — только приложение (AC8).
 *
 * Почему `Stack.Protected`, а не `<Redirect>` в layout. `<Redirect>` — это
 * навигация, а layout находится **над** навигатором: у него ещё нет
 * navigation-контекста, и рендер редиректа на первом кадре приложения — это
 * `Attempted to navigate before mounting the Root Layout`. `Protected` —
 * часть описания навигатора: он не навигирует, а не даёт маршруту существовать,
 * поэтому вспышки экрана входа нет по построению.
 *
 * `DEGRADED` не уводит на вход: офлайн-чтение разрешено, выгрузка запрещена
 * (AD-36). `REJECTED` не чистит данные (AD-37) и остаётся read-only до входа.
 */

function SessionRestoringScreen() {
  return (
    <Screen testID="session-restoring">
      <Box fill padding="lg" gap="md" justify="center" align="center">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-4 w-56" />
        <Text variant="caption" tone="muted">
          Восстанавливаем сессию…
        </Text>
      </Box>
    </Screen>
  );
}

function SessionGate() {
  const { needsSignIn, restoring } = useSession();
  useSessionBootstrap();

  if (restoring) {
    return <SessionRestoringScreen />;
  }

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!needsSignIn}>
        <Stack.Screen name="index" />
        <Stack.Screen name="dev-seed" />
        <Stack.Screen name="dev-content" />
      </Stack.Protected>
      <Stack.Protected guard={needsSignIn}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
    </Stack>
  );
}

export default function RootLayout() {
  return (
    <AppProviders>
      <SessionGate />
    </AppProviders>
  );
}

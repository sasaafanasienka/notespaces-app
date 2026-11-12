// Стили Uniwind/Tailwind (AD-52, AD-53): точка входа CSS должна быть импортирована один раз,
// в корневом layout приложения, иначе классы не попадут в бандл.
import '../global.css';

import { Stack } from 'expo-router';
import { useEffect, useRef } from 'react';

import { useSession, useSessionBootstrap } from '@/entities/session';
import {
  resetProjectionRefresher,
  shouldResetProjection,
} from '@/entities/workspace';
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

/**
 * Сброс состояния проекции на выходе и смене поколения сессии (AD-37).
 *
 * Почему здесь, а не в `useActiveWorkspace`. Проекция принадлежит **процессу**
 * (`getProjectionRefresher` — синглтон), а экран списка на `LOGGED_OUT`/
 * `REJECTED` уже размонтирован gate'ом: его эффекты не выполняются, и
 * `workspaceId` прошлого пользователя переживал бы выход. Наблюдатель на уровне
 * приложения смонтирован всегда, поэтому сброс происходит ровно тогда, когда
 * меняется сессия, а не когда живёт экран.
 *
 * Сброс идемпотентен и не касается строк: данные чистит `signOut` отдельным
 * wipe (E2-S2). Здесь забываются только `workspaceId`, снимок и поколение.
 *
 * Движок страхует себя сам: смена `epoch` в `refresh()` забывает состояние даже
 * если этот наблюдатель почему-то не сработал (см.
 * `shared/lib/sync/projection.ts`).
 */
function ProjectionSessionScope() {
  const { state, epoch } = useSession();
  const previousEpoch = useRef(epoch);

  useEffect(() => {
    const epochChanged = previousEpoch.current !== epoch;
    previousEpoch.current = epoch;

    // `REJECTED` поколение не меняет, а пользователь за ним может войти другим
    // аккаунтом: поэтому сбрасываем и по состоянию, в котором сессии нет.
    if (epochChanged || shouldResetProjection(state)) {
      resetProjectionRefresher();
    }
  }, [state, epoch]);

  return null;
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
        {/* Открытая заметка (E3-S6, AC1): маршрут существует ровно в тех же
            состояниях, что и список — `AUTHENTICATED`/`DEGRADED`, — потому что
            `needsSignIn` истинно только для `REJECTED`/`LOGGED_OUT` (AD-36). */}
        <Stack.Screen name="note/[noteId]" />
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
      <ProjectionSessionScope />
      <SessionGate />
    </AppProviders>
  );
}

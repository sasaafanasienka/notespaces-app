// Стили Uniwind/Tailwind (AD-52, AD-53): точка входа CSS должна быть импортирована один раз,
// в корневом layout приложения, иначе классы не попадут в бандл.
import '../global.css';

import { Stack } from 'expo-router';
import { useEffect, useRef } from 'react';
import { View } from 'react-native';

import { useNotesSync } from '@/entities/note';
import { sessionAuth, useSession, useSessionBootstrap } from '@/entities/session';
import {
  resetProjectionRefresher,
  shouldResetProjection,
} from '@/entities/workspace';
import {
  AppBlurTarget,
  AppBlurTargetProvider,
  AppBottomInsetProvider,
  BrandSplash,
} from '@/shared/ui';

import { AppProviders } from './providers';
import { AppTabBarHost } from './providers/AppTabBarHost';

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
    <View className="flex-1" testID="session-restoring">
      <BrandSplash />
    </View>
  );
}

/**
 * Сброс состояния проекции на выходе и смене поколения сессии (AD-37).
 *
 * Почему здесь, а не в `usePersonalWorkspace`. Проекция принадлежит **процессу**
 * (`getProjectionRefresher` — синглтон), а экран списка на `LOGGED_OUT`/
 * `REJECTED` уже размонтирован gate'ом: его эффекты не выполняются, и
 * `workspaceId` прошлого пользователя переживал бы выход. Наблюдатель на уровне
 * приложения смонтирован всегда, поэтому сброс происходит ровно тогда, когда
 * меняется сессия, а не когда живёт экран.
 *
 * Сброс идемпотентен и не касается строк: данные чистит `signOut` отдельным
 * wipe (E2-S2). Здесь забываются только `workspaceId`, снимок и поколение.
 *
 * С E8-S6 здесь же забывался выбор активного workspace. С E8-S7 выбора нет:
 * папка приходит из маршрута, переживать смену пользователя ей нечем, а
 * «вспомнить» её после перезапуска процесс не может по построению (AD-24,
 * AD-41). Поэтому остаётся только проекция — ровно то, что принадлежит
 * процессу.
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

/**
 * Монтирование оркестратора сессии (E6-S7, AC3; AD-30).
 *
 * Почему на уровне приложения, а не экрана. Триггеры — foreground, вход,
 * локальный коммит — не принадлежат ни одному экрану: экран списка
 * размонтирован на экране входа, а сессия обязана проснуться, когда сессия
 * снова `AUTHENTICATED`. Здесь же живёт единственный оркестратор: второй
 * означал бы два push и два pull (AD-30).
 *
 * `DEGRADED` не запускает сетевой прогон, но и не отменяет подписки: сокеты
 * закрывает realtime, а локальная запись разрешена (AD-36). `requestSync`
 * вернёт `skipped` — сетевых шагов не будет.
 */
function SyncSessionScope() {
  const { userId, epoch, state } = useSession();
  const sync = useNotesSync({ userId, sessionState: state, auth: sessionAuth });

  useEffect(() => {
    // Триггер №3 из AC3: сессия стала `AUTHENTICATED` (в том числе после
    // восстановления `userId` из S1). `epoch` в зависимостях — чтобы новый вход
    // после выхода тоже синхронизировал данные, а не ждал жеста.
    if (state === 'AUTHENTICATED' && userId !== null) {
      void sync.requestSync('authenticated');
    }
  }, [state, userId, epoch, sync]);

  return null;
}

function SessionGate() {  const { needsSignIn, restoring } = useSession();
  useSessionBootstrap();

  if (restoring) {
    return <SessionRestoringScreen />;
  }

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!needsSignIn}>
        {/* Корень — список рабочих областей (CAP-1): приложение открывается на
            «где я работаю», а заметки живут внутри области. Отдельного маршрута
            списка областей нет: точка входа одна, и второй адрес того же экрана
            снова сделал бы «дом» выбираемым из двух мест. */}
        <Stack.Screen name="index" />
        {/* Корзина — отдельный маршрут: нижний бар ведёт на него, а не
            переключает состояние чужой страницы (E6-S8, AC6). */}
        <Stack.Screen name="trash" />
        {/* Календарь — отдельный маршрут (CAP-1): пункт нижнего бара открывает его
            с любого экрана. В той же защищённой группе, что и корзина: без сессии
            маршрута нет, и лента не открывается в обход входа. */}
        <Stack.Screen name="calendar" />
        {/* Открытая заметка (E3-S6, AC1): маршрут существует ровно в тех же
            состояниях, что и список — `AUTHENTICATED`/`DEGRADED`, — потому что
            `needsSignIn` истинно только для `REJECTED`/`LOGGED_OUT` (AD-36). */}
        <Stack.Screen name="note/[noteId]" />
        {/* Расписание заметки (E7-S5, AC6): вложенный маршрут того же экрана,
            в той же защищённой группе и с тем же условием. Имя `note/[noteId]`
            не меняется: файл заметки остаётся `app/note/[noteId].tsx`, а новый
            экран добавлен каталогом, поэтому `Stack.Protected` не ослаблен и
            второй маршрут не открывает доступа без сессии. */}
        <Stack.Screen name="note/[noteId]/schedule" />
        {/* Настройки области (E8-S2, AC9): переименование, сага удаления и
            восстановление. Тот же защищённый список: без сессии маршрут не
            существует, и второй двери к жизненному циклу области нет. */}
        <Stack.Screen name="workspace/[workspaceId]" />
        {/* Заметки папки (E8-S7, AC1–AC3): папка — место, а не режим. Скоуп
            приходит из пути (`/workspace/<id>/notes?name=…`), поэтому второй
            способ войти в ту же область не появляется, а других дверей к
            заметкам в приложении нет. Маршрут в той же защищённой группе:
            без сессии его нет. */}
        <Stack.Screen name="workspace/[workspaceId]/notes" />
        {/* Приём приглашения (E8-S5, AC8): ссылка-приглашение открывается только
            в сессии, потому что клиент не создаёт аккаунт и не подменяет email
            (AD-13). Маршрут в той же защищённой группе, что и остальные: без
            сессии его не существует, и приглашение не становится вторым входом. */}
        <Stack.Screen name="invite" />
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
      <SyncSessionScope />
      {/* Бар — overlay над стеком: контент на всю высоту экрана и скроллится
          под pill. Высоту бара репортит `AppBottomInsetProvider`. */}
      <AppBottomInsetProvider>
        <AppBlurTargetProvider>
          {/*
            Фон `bg-bg` здесь — подложка под навигатором. Сам этот `View` не
            экран: корневой layout лежит выше `Stack`, поэтому своей темы у
            него нет, а `NavigationContainer` красит подложку светлой темой
            `react-navigation`, пока ни один экран не смонтирован. Без своего
            фона эта подложка и была той светлой полосой на переходе (AD-53).
          */}
          <View className="flex-1 bg-bg">
            {/* Контент в BlurTarget: Android BlurView бара блюрит именно его. */}
            <AppBlurTarget style={{ flex: 1 }}>
              <SessionGate />
            </AppBlurTarget>
            <AppTabBarHost />
          </View>
        </AppBlurTargetProvider>
      </AppBottomInsetProvider>
    </AppProviders>
  );
}

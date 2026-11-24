import { ThemeProvider } from 'expo-router';
import { useMemo, type ReactNode } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { UiProvider, useThemeScheme } from '@/shared/ui';

import { buildNavigationTheme } from './navigationTheme';

/**
 * Провайдеры приложения (AD-52), единственное место, где они живут.
 *
 * `GestureHandlerRootView` — требование `react-native-gesture-handler`:
 * он должен оборачивать всё дерево и получать `flex: 1`. Это не стилизация
 * UI, поэтому единственный inline-`style` во всём приложении вне
 * `shared/ui` находится здесь; стилевые таблицы вне `shared/ui`
 * по-прежнему запрещены (AD-52).
 *
 * Провайдер кита (`HeroUINativeProvider`) приходит сюда как `UiProvider` из
 * `@/shared/ui`: сам кит импортируется только внутри `shared/ui` (NFR4),
 * а провайдеры остаются в `app/providers` (AD-52).
 *
 * `ThemeProvider` — второй провайдер и ответ на белую вспышку на переходе.
 * Он стоит **ниже** `NavigationContainer` — тот создаётся `expo-router` над
 * корневым layout, — и это штатное место для Expo Router: тему из контекста
 * читают экраны и сам `NativeStackView`, который красит `colors.background`
 * и `contentStyle` экрана, и `nativeContainerStyle` контейнера. Сам
 * `NavigationContainer` при этом остаётся со своей светлой темой, поэтому
 * подложку под ним закрывает `bg-bg` на корневом `View` в `app/_layout.tsx`.
 * Значение пересчитывается на смене схемы (`useThemeScheme` → `useColorScheme`),
 * поэтому переключение системной темы перерисовывает стек без перезапуска.
 */
const rootStyle = { flex: 1 };

export type AppProvidersProps = {
  children: ReactNode;
};

export function AppProviders({ children }: AppProvidersProps) {
  const scheme = useThemeScheme();
  // Объект темы стабилен, пока стабильна схема: иначе каждая перерисовка корня
  // давала бы новый `value` контекста и перерисовывала весь стек.
  const theme = useMemo(() => buildNavigationTheme(scheme), [scheme]);

  return (
    <GestureHandlerRootView style={rootStyle}>
      <ThemeProvider value={theme}>
        <UiProvider>{children}</UiProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

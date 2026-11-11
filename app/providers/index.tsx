import type { ReactNode } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { UiProvider } from '@/shared/ui';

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
 */
const rootStyle = { flex: 1 };

export type AppProvidersProps = {
  children: ReactNode;
};

export function AppProviders({ children }: AppProvidersProps) {
  return (
    <GestureHandlerRootView style={rootStyle}>
      <UiProvider>{children}</UiProvider>
    </GestureHandlerRootView>
  );
}

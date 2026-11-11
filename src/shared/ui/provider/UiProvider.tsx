import type { ReactNode } from 'react';
import { HeroUINativeProvider } from 'heroui-native/provider';

/**
 * UiProvider — единственная точка, где `app/` получает провайдер кита (AD-52).
 *
 * Требование NFR4 («ни одного импорта `heroui-native` вне `src/shared/ui`»)
 * и AD-52 («провайдеры кита живут в `app/providers`») разрешаются так:
 * сам `HeroUINativeProvider` импортируется здесь, внутри `shared/ui`, а
 * `app/providers` импортирует только наш публичный API. Итог: кит остаётся
 * за границей `shared/ui`, провайдеры остаются в `app/providers`, а
 * grep-проверка NFR4 проходит без исключений.
 */
export type UiProviderProps = {
  children: ReactNode;
};

export function UiProvider({ children }: UiProviderProps) {
  return <HeroUINativeProvider>{children}</HeroUINativeProvider>;
}

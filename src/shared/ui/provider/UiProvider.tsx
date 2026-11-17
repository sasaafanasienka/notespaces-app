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
 *
 * Почему темы остаются `light`/`dark`. Кит HeroUI держит собственный набор
 * цветовых переменных (`--color-accent-hover`, `--color-surface-hover` и ещё
 * десятки) в вариантах `light`/`dark`; переименование тем в `day`/`night`
 * оставило бы их без определения, и кнопка падала бы на `culori.interpolate`.
 * Имена цветов Figma (`light`, `dark`) живут в другом пространстве имён
 * (`--color-light-400`), поэтому темам они не мешают.
 */
export type UiProviderProps = {
  children: ReactNode;
};

export function UiProvider({ children }: UiProviderProps) {
  return <HeroUINativeProvider>{children}</HeroUINativeProvider>;
}

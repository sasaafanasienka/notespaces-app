import { DarkTheme, DefaultTheme, type Theme } from 'expo-router';

import { tokens, type ThemeName } from '@/shared/ui';

/**
 * Тема навигации приложения (AD-53): белая вспышка на переходе — это она.
 *
 * Почему без этой функции переход вспыхивает. `Stack` (`app/_layout.tsx`) не
 * задаёт тему, поэтому `NavigationContainer` из `expo-router` берёт светлую
 * `DefaultTheme`, а `native-stack` кладёт её `colors.background`
 * (`rgb(242, 242, 242)`) сразу в две вещи: в контейнер навигатора и в
 * `contentStyle` каждого экрана. Первый кадр перехода рисуется до того, как
 * смонтируется `Screen` с `bg-bg`, поэтому на тёмной теме между двумя тёмными
 * страницами видна почти белая подложка.
 *
 * Почему спред базовой темы, а не объект с нуля. У `Theme` есть не только
 * `colors`: `fonts`, `dark` и служебные поля приходят из `@react-navigation`
 * вместе с базой. Ручная сборка потеряла бы их и сломала бы типографику
 * заголовков, когда они появятся, поэтому заменяются только цвета — и все они
 * берутся из семантики `tokens` (AD-53), без сырых hex. Соответствие ключей
 * токенам зафиксировано стражем `src/test/__tests__/navigationTheme.test.ts`:
 * без него возврат `background` к базовому светлому прошёл бы все тесты, а
 * вспышка вернулась бы.
 *
 * `card` равен `bg` намеренно: карточка экрана — это и есть страница, второй
 * оттенок между ними дал бы ту же полосу на переходе, только темнее.
 */
export function buildNavigationTheme(scheme: ThemeName): Theme {
  const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
  // `semantic`, а не `palette`: ниже используются семантические ключи, а
  // `palette` в этом же срезе — имя примитивов (`primitivesInternal`).
  const semantic = tokens[scheme];

  return {
    ...base,
    dark: scheme === 'dark',
    colors: {
      ...base.colors,
      primary: semantic.accent,
      background: semantic.bg,
      card: semantic.bg,
      text: semantic.text,
      border: semantic.border,
      notification: semantic.danger,
    },
  };
}

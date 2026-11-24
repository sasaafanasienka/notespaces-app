import { useColorScheme } from 'react-native';

import { themeScheme } from './themeScheme';
import type { ThemeName } from './tokens.generated';

/**
 * Тема приложения для нативного кода (AD-53).
 *
 * Зачем хук, если есть классы Uniwind. Классы (`bg-bg`, `text-text`) разрешает
 * стилевой рантайм из CSS-переменных, а нативные слои — стек навигации, фон
 * контейнера `WebView`, SVG — читают цвет как значение и обязаны получить ровно
 * тот же оттенок. Оба пути сходятся на схеме из `Appearance`
 * (`themeScheme`), поэтому классы и значения не расходятся.
 *
 * Провайдер темы навигации и виджет редактора берут тему здесь, а не считают
 * `useColorScheme() === 'dark'` сами: иначе светлая подложка на переходе
 * вернулась бы через одно забытое место.
 */
export function useThemeScheme(): ThemeName {
  return themeScheme(useColorScheme());
}

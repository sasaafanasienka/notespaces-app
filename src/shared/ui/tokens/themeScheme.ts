import type { ColorSchemeName } from 'react-native';

import type { ThemeName } from './tokens.generated';

/**
 * Какая тема активна — единственный ответ на этот вопрос для нативных значений (AD-53).
 *
 * Почему отдельная функция, а не тернар по месту. Вопрос «тёмная или светлая»
 * задают нативные слои: провайдер навигации (`app/providers`), фон контейнера
 * `WebView` и SVG поповера (`shared/ui/popover`). Копия тернара означала бы
 * несколько способов ответить на один вопрос и столько же шансов разойтись.
 *
 * Почему `null` — это светлая тема, а не третье состояние. `null` приходит
 * только тогда, когда нативного модуля `Appearance` нет вовсе
 * (`react-native/Libraries/Utilities/Appearance.js`: `null` — «out of tree
 * platforms»), то есть это отсутствие ответа, а не отдельная тема. Светлая —
 * ровно тот же fallback, что у резолвера классовых цветов: `uniwind` берёт
 * схему из того же `Appearance.getColorScheme()` и при `null` подставляет
 * `Light` (`uniwind/dist/module/core/native/runtime.js:5`). Так значения
 * `tokens[theme]` и классы `bg-bg`/`text-text` не могут разойтись на этом
 * кадре.
 *
 * Значение приходит извне, поэтому функция чистая и проверяется тестом без
 * рендера.
 */
export function themeScheme(colorScheme: ColorSchemeName | null | undefined): ThemeName {
  return colorScheme === 'dark' ? 'dark' : 'light';
}

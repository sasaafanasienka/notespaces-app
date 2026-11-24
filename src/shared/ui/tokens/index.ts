/**
 * Публичный API среза `shared/ui/tokens` (AD-53: два уровня, один источник).
 *
 * Основной слой — семантика: `tokens[theme][key]`. Имена совпадают с CSS-переменными
 * `--color-<key>` в `global.css`, поэтому один и тот же токен доступен и классом Uniwind
 * (`bg-surface`, `text-text-muted`), и как значение для `StyleSheet`.
 *
 * Примитивы — внутренний слой. Они уходят наружу только под именем
 * `primitivesInternal` и в компонентах использоваться не должны: цвет задаётся
 * семантикой, иначе темы расходятся.
 */
export { themeScheme } from './themeScheme';
export { useThemeScheme } from './useThemeScheme';
export {
  heroUIMap,
  palette as primitivesInternal,
  primitiveHues,
  primitiveSteps,
  semanticKeys,
  themes,
  tokens,
  tokensMeta,
} from './tokens.generated';

export type {
  PrimitiveHue,
  PrimitiveStep,
  SemanticKey,
  ThemeName,
  ThemeTokens,
} from './tokens.generated';

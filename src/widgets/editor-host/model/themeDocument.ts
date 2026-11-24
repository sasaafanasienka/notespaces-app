import type { SemanticKey, ThemeName, ThemeTokens } from '@/shared/ui';

/**
 * Палитра поверхности редактора для страницы WebView (AD-53; E4-S2, AC7, E4-S4).
 *
 * Почему стиль вставляется в сам документ, а не через
 * `injectedJavaScriptBeforeContentLoaded`. Скрипт приходит на кадр позже первого:
 * значения, присвоенные из JS, дали бы ровно ту же светлую полосу на месте
 * текста, ради которой этот кусок и делается. Стиль в `<head>` означает, что
 * первый же кадр страницы уже в палитре приложения, а системные `Canvas` и
 * `CanvasText` остаются только fallback'ом шаблона.
 *
 * Почему маркер, а не поиск `</head>`. Шаблон `editor-web/index.html` объявляет
 * точку подстановки явно (`editor-web:theme`), и страж проверяет, что она ровно
 * одна: поиск закрывающего тега молча промахнулся бы при правке шаблона и
 * оставил страницу в системной палитре.
 *
 * Почему значения приходят аргументом. Срез `widgets` читает тему один раз и
 * передаёт `tokens[theme]`; чистая функция не знает ни о React, ни о WebView, и
 * поэтому проверяется тестом без рендера.
 */

/** Маркер в шаблоне страницы: единственная точка подстановки палитры. */
export const EDITOR_THEME_MARKER = '<!-- editor-web:theme -->';

/**
 * CSS-переменные страницы и семантические ключи, из которых они берутся.
 *
 * Список закрыт: `SemanticKey` не даст сослаться на несуществующий токен, а
 * страж `src/test/editor/surfaceTheme.test.ts` сверяет имена с шаблоном, поэтому
 * забытая в шаблоне переменная падает тестом, а не тишиной.
 */
const THEME_VARIABLES = [
  ['--editor-bg', 'bg'],
  ['--editor-text', 'text'],
  ['--editor-muted', 'text-muted'],
  ['--editor-border', 'border'],
  ['--editor-surface', 'surface'],
  ['--editor-accent', 'accent'],
  ['--editor-on-accent', 'on-accent'],
] as const satisfies ReadonlyArray<readonly [string, SemanticKey]>;

/** Имена переменных: шаблон обязан объявить каждую с системным fallback'ом. */
export const EDITOR_THEME_VARIABLES: readonly string[] = THEME_VARIABLES.map(([name]) => name);

/** Стиль темы для `<head>`: `color-scheme` плюс значения токенов (AD-53). */
export function editorThemeStyle(theme: ThemeName, palette: ThemeTokens): string {
  const variables = THEME_VARIABLES.map(([name, key]) => `${name}:${palette[key]};`).join('');

  // `color-scheme` — не цвет, а режим: по нему WebView рисует каретку, выделение
  // и полосы прокрутки. Без него они остались бы системными при теме приложения.
  return `<style>:root{color-scheme:${theme};${variables}}</style>`;
}

/**
 * Документ страницы с палитрой приложения.
 *
 * Без маркера возвращается исходный HTML: страница остаётся на системных
 * fallback'ах, а не превращается в белую. Страж ассета делает такую деградацию
 * видимой в CI.
 */
export function themeDocument(html: string, theme: ThemeName, palette: ThemeTokens): string {
  const marker = html.indexOf(EDITOR_THEME_MARKER);

  if (marker === -1) return html;

  const before = html.slice(0, marker);
  const after = html.slice(marker + EDITOR_THEME_MARKER.length);

  return `${before}${editorThemeStyle(theme, palette)}${after}`;
}

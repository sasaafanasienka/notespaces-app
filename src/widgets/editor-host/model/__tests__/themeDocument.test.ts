/**
 * Подстановка палитры в страницу редактора (AD-53; E4-S2, AC7).
 *
 * Почему тест на чистой функции, а не на виджете. `EditorHost.tsx` тянет
 * `react-native-webview` и React Native, а `vitest` собирает только node-окружение
 * под `src`: рендерера в закреплённом стеке нет. Здесь проверяется ровно то, что
 * решает задачу — какие значения и в какие переменные попадают, — а связь с
 * настоящими токенами, шаблоном и виджетом держит статический страж
 * `src/test/editor/surfaceTheme.test.ts`.
 *
 * Палитра в тесте — метки, а не оттенки: проверяется соответствие «токен ->
 * переменная», а не значения палитры.
 */

import { describe, expect, it } from 'vitest';

import type { ThemeTokens } from '@/shared/ui';

import {
  EDITOR_THEME_MARKER,
  EDITOR_THEME_VARIABLES,
  editorThemeStyle,
  themeDocument,
} from '../themeDocument';

const DARK: ThemeTokens = {
  accent: 'dark-accent',
  bg: 'dark-bg',
  border: 'dark-border',
  danger: 'dark-danger',
  field: 'dark-field',
  'on-accent': 'dark-on-accent',
  success: 'dark-success',
  surface: 'dark-surface',
  'surface-glass': 'dark-surface-glass',
  'surface-raised': 'dark-surface-raised',
  text: 'dark-text',
  'text-muted': 'dark-text-muted',
};

const LIGHT: ThemeTokens = {
  ...DARK,
  bg: 'light-bg',
  text: 'light-text',
};

/** Минимальный документ с единственной точкой подстановки. */
const DOCUMENT = `<!doctype html><html><head><style>body{background:Canvas}</style>${EDITOR_THEME_MARKER}</head><body></body></html>`;

describe('палитра страницы редактора', () => {
  it('подставляет значения переданной палитры, а не системные цвета', () => {
    const html = themeDocument(DOCUMENT, 'dark', DARK);

    for (const value of [
      DARK.bg,
      DARK.text,
      DARK['text-muted'],
      DARK.border,
      DARK.surface,
      DARK.accent,
      DARK['on-accent'],
    ]) {
      expect(html).toContain(value);
    }

    expect(themeDocument(DOCUMENT, 'light', LIGHT)).toContain('--editor-bg:light-bg;');
    expect(themeDocument(DOCUMENT, 'light', LIGHT)).not.toContain('--editor-bg:dark-bg;');
  });

  it('ставит color-scheme темы: каретка и полосы прокрутки не остаются системными', () => {
    expect(themeDocument(DOCUMENT, 'dark', DARK)).toContain('color-scheme:dark');
    expect(themeDocument(DOCUMENT, 'light', LIGHT)).toContain('color-scheme:light');
  });

  it('объявляет каждую переменную ровно один раз и не оставляет маркер', () => {
    const html = themeDocument(DOCUMENT, 'dark', DARK);

    expect(html).not.toContain(EDITOR_THEME_MARKER);

    for (const name of EDITOR_THEME_VARIABLES) {
      expect(html.split(`${name}:`).length - 1, name).toBe(1);
    }

    // Стиль стоит там, где стоял маркер, то есть последним в `<head>`: иначе
    // переменные `:root` шаблона его бы перекрыли.
    expect(html.indexOf('<style>:root{')).toBeGreaterThan(html.indexOf('background:Canvas'));
  });

  it('пишет ровно те переменные и ровно в том порядке: сдвиг имён виден сразу', () => {
    expect(editorThemeStyle('dark', DARK)).toBe(
      '<style>:root{color-scheme:dark;--editor-bg:dark-bg;--editor-text:dark-text;--editor-muted:dark-text-muted;--editor-border:dark-border;--editor-surface:dark-surface;--editor-accent:dark-accent;--editor-on-accent:dark-on-accent;}</style>',
    );
  });

  it('без маркера возвращает документ как есть — страница остаётся на системных fallback\'ах', () => {
    const withoutMarker = '<!doctype html><html><head></head><body></body></html>';

    expect(themeDocument(withoutMarker, 'dark', DARK)).toBe(withoutMarker);
  });
});

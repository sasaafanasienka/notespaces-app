/**
 * Поверхность редактора берёт палитру из темы приложения (AD-53; E4-S2, AC7).
 *
 * Почему страж, а не только тест чистой функции. Саму подстановку проверяет
 * `widgets/editor-host/model/__tests__/themeDocument.test.ts`, но белое пятно
 * вернётся, если разойдётся любое из трёх мест: шаблон страницы перестанет
 * читать переменные, собираемый ассет потеряет маркер подстановки, или виджет
 * перестанет задавать фон контейнера `WebView` (по умолчанию у пакета он
 * `#ffffff`). Рендерера в стеке нет, `vitest` собирает только `src`, поэтому
 * связь трёх файлов держится сканом — и падает в CI, а не на устройстве.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  EDITOR_WEB_BUNDLE_HTML,
} from '../../../assets/editor/editor-web.bundle';
import { tokens } from '@/shared/ui/tokens/tokens.generated';
import {
  EDITOR_THEME_MARKER,
  EDITOR_THEME_VARIABLES,
  themeDocument,
} from '@/widgets/editor-host/model/themeDocument';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const TEMPLATE = join(PROJECT_ROOT, 'editor-web', 'index.html');
const WIDGET = join(PROJECT_ROOT, 'src', 'widgets', 'editor-host', 'ui', 'EditorHost.tsx');

/** Системные цвета шаблона: fallback'и, а не источник палитры. */
const SYSTEM_COLORS = [
  'Canvas',
  'CanvasText',
  'GrayText',
  'ButtonFace',
  'ButtonText',
  'Highlight',
  'HighlightText',
];

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

/** Комментарии не считаются кодом: пояснения не должны проходить за реализацию. */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('шаблон страницы редактора', () => {
  it('объявляет каждую переменную палитры с системным fallback\'ом', () => {
    const template = read(TEMPLATE);

    for (const name of EDITOR_THEME_VARIABLES) {
      const declarations = [...template.matchAll(new RegExp(`${name}\\s*:\\s*([^;]+);`, 'g'))];

      expect(declarations, name).toHaveLength(1);

      const fallback = declarations[0]?.[1] ?? '';

      // Fallback — системный цвет, а не наш оттенок: иначе страница без
      // нативного слоя дублировала бы палитру и разошлась бы с токенами.
      expect(fallback, name).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(fallback, name).not.toMatch(/\b(?:rgb|hsl)a?\(/);
    }
  });

  it('читает цвета только через переменные', () => {
    const template = code(read(TEMPLATE));
    const rootBlock = /:root\s*\{[\s\S]*?\}/.exec(template)?.[0] ?? '';
    const rest = template.replace(rootBlock, '');

    expect(rootBlock).not.toBe('');
    expect(rest).toContain('background: var(--editor-bg)');
    expect(rest).toContain('color: var(--editor-text)');
    expect(rest).toContain('background: var(--editor-surface)');
    expect(rest).toContain('background: var(--editor-accent)');
    // Рамка панели из `page-layouts.md`: верхняя граница, а не обе. Проверка
    // заменена явно: одна и та же переменная `--editor-border` осталась
    // единственным источником цвета границы.
    expect(rest).toContain('border-top: 1px solid var(--editor-border)');

    for (const color of SYSTEM_COLORS) {
      // Вне блока объявлений системный цвет означал бы, что часть поверхности
      // осталась на палитре WebView, а не на палитре приложения.
      expect(rest, color).not.toContain(color);
    }
  });
});

describe('собранный ассет редактора', () => {
  it('держит маркер подстановки ровно один раз', () => {
    expect(EDITOR_WEB_BUNDLE_HTML.split(EDITOR_THEME_MARKER)).toHaveLength(2);
  });

  it('после подстановки содержит палитру обеих тем и остаётся одним документом', () => {
    for (const [theme, palette] of [
      ['dark', tokens.dark],
      ['light', tokens.light],
    ] as const) {
      const html = themeDocument(EDITOR_WEB_BUNDLE_HTML, theme, palette);

      expect(html).not.toContain(EDITOR_THEME_MARKER);
      expect(html).toContain(`color-scheme:${theme};`);
      expect(html).toContain(`--editor-bg:${palette.bg};`);
      expect(html).toContain(`--editor-text:${palette.text};`);

      // Инварианты ассета не сломаны: один документ, один скрипт, начало — doctype.
      expect(html.startsWith('<!doctype html>')).toBe(true);
      expect(html.match(/<script\b/gi) ?? []).toHaveLength(1);
      expect(html).not.toContain('http://');
      expect(html).not.toContain('https://');
    }
  });
});

describe('виджет editor-host', () => {
  it('красит контейнер WebView базовым цветом темы, а не оставляет белый из пакета', () => {
    const source = code(read(WIDGET));

    expect(source).toContain('useThemeScheme()');
    expect(source).toContain('tokens[theme]');
    // Без `backgroundColor` контейнер наследует `#ffffff` из
    // `react-native-webview/lib/WebView.styles.js`: это и было белое пятно.
    expect(source).toContain('backgroundColor: palette.bg');
    expect(source).toContain('style={webViewStyle}');
  });

  it('подставляет палитру в документ до загрузки страницы', () => {
    const source = code(read(WIDGET));

    expect(source).toContain('themeDocument(html, theme, palette)');
    expect(source).toContain('source={source}');
  });

  it('не пишет цветов руками: только семантика из токенов', () => {
    const source = code(read(WIDGET));

    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(source).not.toMatch(/\b(?:rgb|hsl)a?\(/);
    expect(source).not.toContain('primitivesInternal');
  });
});

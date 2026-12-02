/**
 * Границы слоёв и объявленные зависимости (E4-S1, AC9, AC10; AD-50, AD-52, AD-53).
 *
 * `editor-web/` — сборка, а не слой FSD: из `src/` вне `src/test/` не должно быть
 * ни одного импорта её исходников, наружу идёт только сгенерированный ассет.
 * `react-native-webview` — предмет E4-S2, поэтому его отсутствие в этой стори
 * тоже проверяется тестом, а не обещанием. Панель и шаблон не содержат сырых hex
 * и `StyleSheet` (AD-53), зависимостей сверх AR13 нет.
 *
 * С CAP-5 здесь же граница моста: кнопка даты не пишет в документ, а уходит
 * отдельным UI-сообщением. Поэтому проверяется, что контентный конверт не
 * расширен (`EDITOR_BRIDGE_MESSAGE_TYPES` — те же четыре типа, без `editor-ui`),
 * UI-действие объявлено своим закрытым списком, а собранный ассет содержит и
 * действие, и его кодировщик.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { EDITOR_WEB_BUNDLE_HTML } from '../../../assets/editor/editor-web.bundle';
import {
  EDITOR_BRIDGE_MESSAGE_TYPES,
  EDITOR_UI_ACTIONS,
  EDITOR_UI_MESSAGE_TYPE,
  encodeEditorUiMessage,
  parseEditorUiMessage,
} from '../../shared/config/editor';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const HEX_COLOR = /#[0-9a-fA-F]{3,8}\b/g;

function walk(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;

    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(fullPath));
    else files.push(fullPath);
  }

  return files;
}

function sourceFiles(directory: string, extensions: readonly string[]): string[] {
  return walk(join(PROJECT_ROOT, directory)).filter((file) =>
    extensions.some((extension) => file.endsWith(extension)),
  );
}

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

describe('границы слоёв', () => {
  it('исходники editor-web не импортируются из src, кроме сгенерированного ассета', () => {
    const offenders: string[] = [];

    for (const file of sourceFiles('src', ['.ts', '.tsx'])) {
      // Тестам импорт исходников редактора разрешён (AC9): они и проверяют
      // отображение, а продуктивный код — нет.
      if (relative(join(PROJECT_ROOT, 'src'), file).startsWith('test')) continue;

      const content = read(file);
      const imports = content.matchAll(
        /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]*editor-web[^'"]*)['"]/g,
      );

      for (const match of imports) {
        const specifier = match[1] ?? '';

        // Разрешён ровно один путь — сгенерированный ассет (S1 AC7, S2 AC7):
        // это локальный бандл, а не исходники сборки.
        if (specifier.includes('assets/editor/editor-web.bundle')) continue;

        offenders.push(`${relative(PROJECT_ROOT, file)}: ${specifier}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('editor-web не импортирует приложение и React Native', () => {
    const offenders: string[] = [];
    const forbidden = [
      "from '@/",
      'from "@/',
      "react-native-webview",
      "expo-asset",
      "expo-file-system",
      "heroui",
      "StyleSheet",
      "from 'src/",
      'from "src/',
    ];

    for (const file of sourceFiles('editor-web', ['.ts'])) {
      const content = read(file);
      for (const needle of forbidden) {
        if (content.includes(needle)) offenders.push(`${relative(PROJECT_ROOT, file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('панель и шаблон не содержат сырых hex', () => {
    const offenders: string[] = [];

    for (const file of sourceFiles('editor-web', ['.ts', '.html'])) {
      const matches = read(file).match(HEX_COLOR) ?? [];
      for (const match of matches) offenders.push(`${relative(PROJECT_ROOT, file)}: ${match}`);
    }

    expect(offenders).toEqual([]);
  });

  it('шаблон страницы не тянет внешних ресурсов', () => {
    const html = read(join(PROJECT_ROOT, 'editor-web', 'index.html'));

    expect(html).not.toMatch(/<script\b[^>]*\bsrc=/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/https?:\/\//i);
  });
});

describe('граница моста: дата — жест, а не контент (CAP-5)', () => {
  it('не расширяет контентный конверт: те же четыре типа, без editor-ui', () => {
    expect([...EDITOR_BRIDGE_MESSAGE_TYPES]).toEqual(['ready', 'document', 'update', 'end']);
    expect([...EDITOR_BRIDGE_MESSAGE_TYPES]).not.toContain('editor-ui');
    expect(EDITOR_UI_MESSAGE_TYPE).toBe('editor-ui');
    expect([...EDITOR_UI_ACTIONS]).toEqual(['open-schedule']);
  });

  it('UI-сообщение — ровно два поля, без версии и base64', () => {
    const encoded = encodeEditorUiMessage('open-schedule');
    const parsed = JSON.parse(encoded) as Record<string, unknown>;

    expect(Object.keys(parsed).sort()).toEqual(['action', 'type']);
    expect(parsed.type).toBe(EDITOR_UI_MESSAGE_TYPE);
    expect(parsed.action).toBe('open-schedule');
    // Контентный конверт этим сообщением не притворяется: у него нет ни `v`,
    // ни `b64`, поэтому сессия моста не увидит «похожее» сообщение.
    expect(parsed.v).toBeUndefined();
    expect(parsed.b64).toBeUndefined();
  });

  it('разбор UI-сообщения не выдаёт незнакомое за известное (AD-38)', () => {
    expect(parseEditorUiMessage(encodeEditorUiMessage('open-schedule'))).toBe('open-schedule');
    // Порядок полей и пробелы — детали JSON, а не протокола.
    expect(parseEditorUiMessage('{"action":"open-schedule","type":"editor-ui"}')).toBe(
      'open-schedule',
    );
    expect(parseEditorUiMessage('{ "type" : "editor-ui", "action" : "open-schedule" }')).toBe(
      'open-schedule',
    );
    expect(parseEditorUiMessage('{"type":"editor-ui","action":"delete-note"}')).toBeNull();
    expect(parseEditorUiMessage('{"type":"editor-ui"}')).toBeNull();
    expect(parseEditorUiMessage('{"type":"editor-ui","action":"open-schedule","v":1}')).toBeNull();
    expect(parseEditorUiMessage('{"v":1,"type":"ready","b64":""}')).toBeNull();
    expect(parseEditorUiMessage('{"type":"ready","b64":"editor-ui"}')).toBeNull();
    expect(parseEditorUiMessage(42)).toBeNull();
    expect(parseEditorUiMessage('не json')).toBeNull();
  });

  it('панель отправляет жест, а не транзакцию документа', () => {
    const toolbar = read(join(PROJECT_ROOT, 'editor-web', 'src', 'toolbar.ts'));
    const main = read(join(PROJECT_ROOT, 'editor-web', 'src', 'main.ts'));

    // Ветка даты есть ровно одна, и она зовёт действие, а не `dispatch`.
    expect(toolbar).toContain("item.key === 'date'");
    expect(toolbar).toContain('openSchedule');
    expect(toolbar).toContain('CALENDAR_ICON');
    // Кодировщик один — из `shared/config/editor`: второго литерала протокола
    // в бандле нет.
    expect(main).toContain('encodeEditorUiMessage');
    expect(main).toContain("encodeEditorUiMessage('open-schedule')");
    expect(main).toContain('postToNative');
  });

  it('UI-действие и его кодировщик уехали в собранный ассет', () => {
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('editor-ui');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('open-schedule');
    // Контентные типы в ассете прежние: второго вида сообщений для документа
    // не появилось.
    for (const type of EDITOR_BRIDGE_MESSAGE_TYPES) {
      expect(EDITOR_WEB_BUNDLE_HTML).toContain(`"${type}"`);
    }
  });
});

describe('объявленные зависимости', () => {
  const manifest = JSON.parse(read(join(PROJECT_ROOT, 'package.json'))) as {
    readonly scripts: Record<string, string>;
    readonly dependencies: Record<string, string>;
    readonly devDependencies: Record<string, string>;
  };

  it('содержит ровно зависимости AR13 с точными версиями', () => {
    expect(manifest.dependencies['y-prosemirror']).toBe('1.3.7');
    expect(manifest.dependencies['prosemirror-model']).toBe('1.25.13');
    expect(manifest.dependencies['prosemirror-view']).toBe('1.42.9');
    expect(manifest.dependencies['prosemirror-state']).toBe('1.4.4');
    expect(manifest.devDependencies.vite).toBe('8.3.8');
  });

  it('объявляет react-native-webview 14.0.1 и не добавляет зависимостей OQ2', () => {
    const all = { ...manifest.dependencies, ...manifest.devDependencies };

    // E4-S2 (AR13, AC7): мост требует нативный модуль, версия — точная.
    expect(all['react-native-webview']).toBe('14.0.1');
    expect(all['expo-asset']).toBeUndefined();
    expect(all['expo-file-system']).toBeUndefined();
    expect(all['@react-native-community/netinfo']).toBeUndefined();
    expect(all['prettier']).toBeUndefined();
  });

  it('содержит команду сборки редактора', () => {
    expect(manifest.scripts['editor:build']).toBe('node scripts/build-editor-web.mjs');
  });

  it('ассет лежит в assets, а не в dist', () => {
    const gitignore = read(join(PROJECT_ROOT, '.gitignore'));

    expect(gitignore).toMatch(/^dist\/$/m);
    expect(read(join(PROJECT_ROOT, 'assets', 'editor', 'editor-web.bundle.ts'))).toContain(
      'EDITOR_WEB_BUNDLE_HTML',
    );
  });
});

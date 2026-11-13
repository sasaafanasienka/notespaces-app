/**
 * Границы моста (E4-S2, AC6, AC7; AD-27, AD-33, AD-50).
 *
 * Что доказывается сканом, а не обещанием:
 * - `react-native-webview` импортируется ровно в одном срезе — `widgets/editor-host`;
 * - `pages` и `widgets` не импортируют `shared/lib` (AD-50), а страница получает
 *   мост через публичный API `entities/note`;
 * - мост и порт не знают ни базы, ни сокета, ни кодеков кадра: они не пишут в
 *   базу и не открывают соединений (AC6, AD-33);
 * - зависимость объявлена точной версией `14.0.1` (AR13, AC7).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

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

function sourceFiles(directory: string): string[] {
  return walk(join(PROJECT_ROOT, directory)).filter((file) =>
    SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)),
  );
}

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

/** Проверяет, что файл импортирует модуль по подстроке спецификатора. */
function imports(file: string, needle: string): boolean {
  const pattern = new RegExp(
    `(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*)['"][^'"]*${needle}[^'"]*['"]`,
  );

  return pattern.test(read(file));
}

describe('границы моста', () => {
  it('import react-native-webview есть только в src/widgets/editor-host', () => {
    const offenders = sourceFiles('src')
      .filter((file) => imports(file, 'react-native-webview'))
      .map((file) => relative(PROJECT_ROOT, file))
      .filter((file) => !file.startsWith(join('src', 'widgets', 'editor-host')));

    expect(offenders).toEqual([]);
  });

  it('pages и widgets не импортируют shared/lib', () => {
    const offenders: string[] = [];

    for (const directory of [join('src', 'pages'), join('src', 'widgets')]) {
      for (const file of sourceFiles(directory)) {
        if (imports(file, 'shared/lib')) offenders.push(relative(PROJECT_ROOT, file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('мост не знает ни базы, ни сокета, ни api, ни протокола кадра', () => {
    const files = [
      ...sourceFiles(join('src', 'shared', 'lib', 'content', 'bridge')),
      join(PROJECT_ROOT, 'src', 'entities', 'note', 'model', 'editorBridge.ts'),
    ].filter((file) => !file.includes(`${join('bridge', '__tests__')}`));
    const forbidden = ['shared/lib/storage', 'shared/lib/realtime', 'shared/api', 'src/protocol'];
    const offenders: string[] = [];

    for (const file of files) {
      for (const needle of forbidden) {
        if (imports(file, needle)) offenders.push(`${relative(PROJECT_ROOT, file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('react-native-webview объявлен точной версией 14.0.1', () => {
    const manifest = JSON.parse(read(join(PROJECT_ROOT, 'package.json'))) as {
      readonly dependencies: Record<string, string>;
      readonly devDependencies: Record<string, string>;
    };
    const all = { ...manifest.dependencies, ...manifest.devDependencies };

    expect(all['react-native-webview']).toBe('14.0.1');
    expect(all['@react-native-community/netinfo']).toBeUndefined();
    expect(all['expo-asset']).toBeUndefined();
  });

  it('бандл редактора импортирует только чистый протокол из src', () => {
    for (const name of ['bridge.ts', 'main.ts']) {
      const file = join(PROJECT_ROOT, 'editor-web', 'src', name);

      // React Native, Expo, алиасы приложения и кодек кадра в бандл не тянутся.
      expect(imports(file, 'react-native')).toBe(false);
      expect(imports(file, 'expo')).toBe(false);
      expect(read(file)).not.toMatch(/from\s+['"]@\//);
      expect(imports(file, 'protocol')).toBe(false);
    }

    // Кодек, конверт и константы — общие с нативной стороной, не копия.
    const bridgeFile = read(join(PROJECT_ROOT, 'editor-web', 'src', 'bridge.ts'));

    expect(bridgeFile).toContain('shared/lib/content/bridge');
    expect(bridgeFile).toContain('shared/config/editor');
  });
});

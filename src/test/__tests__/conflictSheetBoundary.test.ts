/**
 * Границы листа конфликта (E6-S6, AC6; AD-8, AD-31, AD-50, AD-52).
 *
 * Рендерера в закреплённом стеке нет, поэтому разметка проверяется статически —
 * так же, как мост редактора в E4-S2. Что доказывается сканом, а не обещанием:
 * - `testID`-контракт листа существует (`conflict-sheet`, `conflict-retry-current`,
 *   `conflict-close`), и кнопка резолюции берёт его из модели, а не пишет литерал;
 * - в срезе нет автоматической резолюции: ни last-write-wins, ни «взять remote»,
 *   ни таймера, решающего за пользователя (AC6);
 * - срез не импортирует движки, `shared/lib` и кит напрямую (AD-50, AD-52);
 * - страница получает лист только через публичный API среза, а не по внутреннему
 *   пути.
 *
 * Тест живёт в `src/test`, потому что смотрит и на срез, и на страницу сразу:
 * граница нарушается появлением импорта в любом из двух файлов.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];
const SHEET_DIRECTORY = join(PROJECT_ROOT, 'src', 'widgets', 'conflict-sheet');
const NOTES_LIST_PAGE = join(
  PROJECT_ROOT,
  'src',
  'pages',
  'notes-list',
  'ui',
  'NotesListPage.tsx',
);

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

/** Продуктовые файлы среза: тесты не являются разметкой и не считаются границей. */
function sheetSources(): string[] {
  return walk(SHEET_DIRECTORY).filter(
    (file) =>
      SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) &&
      !file.includes('__tests__'),
  );
}

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

/** Спецификаторы импортов файла (статические и динамические). */
function importsOf(source: string): string[] {
  const pattern =
    /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
  const specifiers: string[] = [];

  for (const match of source.matchAll(pattern)) {
    const specifier = match[1];
    if (specifier !== undefined) specifiers.push(specifier);
  }

  return specifiers;
}

function projectPath(file: string): string {
  return relative(PROJECT_ROOT, file).replaceAll('\\', '/');
}

describe('границы листа конфликта', () => {
  it('finds the slice and the page it belongs to', () => {
    // Скан не вакуумный: без файлов проверки ниже прошли бы на пустоте.
    expect(sheetSources().length).toBeGreaterThanOrEqual(3);
    expect(read(NOTES_LIST_PAGE).length).toBeGreaterThan(0);
  });

  it('declares the three contract testIDs and uses them from the model', () => {
    const sources = sheetSources().map(read).join('\n');
    const markup = read(join(SHEET_DIRECTORY, 'ui', 'ConflictSheet.tsx'));

    expect(sources).toContain('conflict-sheet');
    expect(sources).toContain('conflict-retry-current');
    expect(sources).toContain('conflict-close');
    // Разметка берёт идентификаторы из модели: литерал в JSX разошёлся бы с
    // моделью, которую проверяет отдельный тест.
    expect(markup).toContain('CONFLICT_SHEET_TEST_IDS');
    expect(markup).toContain('view.retry.testID');
    expect(markup).toContain('view.close.testID');
  });

  it('has no automatic resolution, no last-write-wins and no timer', () => {
    const forbidden = ['lastWriteWins', 'autoResolve', 'takeRemote', 'setTimeout', 'setInterval'];
    const offenders: string[] = [];

    for (const file of sheetSources()) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('does not import engines, the layer below or the kit (AD-50, AD-52)', () => {
    const forbidden = [
      'shared/lib',
      'heroui-native',
      '@/shared/api',
      '@/shared/lib',
      '@/entities',
      '@/pages',
      '@/features',
    ];
    const offenders: string[] = [];

    for (const file of sheetSources()) {
      for (const specifier of importsOf(read(file))) {
        for (const needle of forbidden) {
          if (specifier.includes(needle)) {
            offenders.push(`${projectPath(file)}: ${specifier}`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it('imports only the shared/ui layer inside the widget markup', () => {
    const markup = read(join(SHEET_DIRECTORY, 'ui', 'ConflictSheet.tsx'));
    const external = importsOf(markup).filter(
      (specifier) => specifier.startsWith('@/') || specifier === 'react',
    );

    // Единственная внешняя зависимость разметки — наши обёртки: кит, движки и
    // React Native напрямую в лист не протекают (AD-50, AD-52).
    expect(external).toContain('@/shared/ui');
    expect(external.filter((specifier) => specifier !== 'react' && specifier !== '@/shared/ui')).toEqual(
      [],
    );
  });

  it('lets the page reach the slice only through its public API', () => {
    const page = read(NOTES_LIST_PAGE);
    const specifiers = importsOf(page)
      .filter((specifier) => specifier.includes('widgets'))
      .sort();

    // Два виджета и оба — с публичного API среза: лист конфликта и нижний
    // таб-бар. Глубоких импортов (`/ui/`, `/model/`) в странице нет.
    expect(specifiers).toEqual(['@/widgets/app-tab-bar', '@/widgets/conflict-sheet']);
  });

  it('keeps pages and widgets free of engine imports (AD-50)', () => {
    const offenders: string[] = [];

    for (const directory of [join('src', 'pages'), join('src', 'widgets')]) {
      for (const file of walk(join(PROJECT_ROOT, directory))) {
        if (!SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension))) continue;

        if (importsOf(read(file)).some((specifier) => specifier.includes('shared/lib'))) {
          offenders.push(projectPath(file));
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});

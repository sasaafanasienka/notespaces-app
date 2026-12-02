/**
 * Границы экрана списка и корзины (E6-S8, AC6; AD-46, AD-50, AD-52).
 *
 * Рендерера в закреплённом стеке нет, поэтому разметка проверяется статически —
 * так же, как лист конфликта в E6-S6. Что доказывается сканом, а не обещанием:
 * - `testID`-контракт существует в разметке страницы: `notes-trash-open`,
 *   `notes-trash-list`, `note-restore`, `notes-trash-empty`;
 * - страница не импортирует `shared/lib` и не создаёт команды сама: создание и
 *   удаление идут только через публичные API `features/*`;
 * - в срезах действий нет таймеров и `NetInfo`, а контент не логируется;
 * - `pages`/`widgets` не импортируют движки (AD-50), правило Steiger не ослаблено.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];
const NOTES_LIST_PAGE = join(PROJECT_ROOT, 'src', 'pages', 'notes-list', 'ui', 'NotesListPage.tsx');
const PAGE_HEADER = join(PROJECT_ROOT, 'src', 'shared', 'ui', 'page-header', 'PageHeader.tsx');
const APP_TAB_BAR_HOST = join(PROJECT_ROOT, 'app', 'providers', 'AppTabBarHost.tsx');
const SYNC_NOTES = join(PROJECT_ROOT, 'src', 'shared', 'lib', 'sync', 'notes.ts');
const CREATE_NOTE = join(PROJECT_ROOT, 'src', 'features', 'create-note');
const DELETE_NOTE = join(PROJECT_ROOT, 'src', 'features', 'delete-note');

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

function sources(directory: string): string[] {
  return walk(directory).filter(
    (file) =>
      SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) &&
      !file.includes('__tests__'),
  );
}

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

function importsOf(source: string): string[] {
  const pattern = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g;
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

describe('разметка корзины и шапки папки (AC6; E8-S7, AC2)', () => {
  it('объявляет контрактные testID в странице', () => {
    const page = read(NOTES_LIST_PAGE);
    const host = read(APP_TAB_BAR_HOST);

    // Корзина теперь маршрут и пункт нижнего бара: её кнопка объявлена в
    // layout-хосте, а список, восстановление и пустое состояние — на странице.
    for (const testID of ['notes-trash-list', 'note-restore', 'notes-trash-empty']) {
      expect(page).toContain(testID);
    }

    // Бейдж папки стал подзаголовком общей шапки (header-contract.md): прежние
    // `notes-folder`/`notes-folder-label` заменены `page-header-subtitle` — сам
    // `testID` объявлен в срезе шапки, а страница передаёт в него имя папки и
    // подпись для скринридера. Это явная замена, а не потеря контракта.
    expect(page).toContain('<PageHeader');
    expect(page).toContain('subtitle={headerSubtitle}');
    expect(page).toContain('subtitleAccessibilityLabel={headerSubtitleAccessibilityLabel}');
    expect(read(PAGE_HEADER)).toContain("subtitle: 'page-header-subtitle'");

    // Старые идентификаторы бейджа не возвращаются: папка больше не отдельный
    // бейдж, и второй способ её подписать разошёлся бы с шапкой.
    for (const oldTestID of ['notes-folder', 'notes-folder-label']) {
      expect(page).not.toContain(`'${oldTestID}'`);
    }

    // Старых идентификаторов «активной области» нет: их возврат не должен
    // проходить молча мимо стража (E8-S7).
    for (const oldTestID of ['notes-active-workspace', 'notes-active-workspace-label']) {
      expect(page).not.toContain(oldTestID);
    }

    expect(host).toContain('notes-trash-open');
  });

  it('решает состояние чистой функцией, а не JSX', () => {
    const page = read(NOTES_LIST_PAGE);

    // Страница не сравнивает lifecycle и не считает «пусто ли»: решение приходит
    // из `resolveNotesListScreen`, а `trash-empty` — его вид.
    expect(page).toContain('resolveNotesListScreen');
    expect(page).toContain('trash-empty');
    expect(page).not.toContain("lifecycle === 'TOMBSTONED'");
  });

  it('не импортирует движок и берёт действия из публичных API срезов', () => {
    const page = read(NOTES_LIST_PAGE);
    const specifiers = importsOf(page);

    expect(specifiers.filter((specifier) => specifier.includes('shared/lib'))).toEqual([]);
    // Создание переехало в общий нижний бар (layout): страница больше не
    // инициирует его сама, но удаление остаётся её действием.
    expect(specifiers).not.toContain('@/features/create-note');
    expect(importsOf(read(APP_TAB_BAR_HOST))).toContain('@/features/create-note');
    expect(specifiers).toContain('@/features/delete-note');
    expect(
      specifiers.filter(
        (specifier) =>
          specifier.includes('features/') && !/^@\/features\/[^/]+$/.test(specifier),
      ),
    ).toEqual([]);
  });

  it('держит pages и widgets без импортов shared/lib (AD-50)', () => {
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

  it('не тянет heroui-native вне shared/ui (AD-52)', () => {
    const offenders: string[] = [];

    for (const directory of [
      join('src', 'pages'),
      join('src', 'widgets'),
      join('src', 'features'),
      join('src', 'entities'),
    ]) {
      for (const file of walk(join(PROJECT_ROOT, directory))) {
        if (!SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension))) continue;
        if (importsOf(read(file)).some((specifier) => specifier.includes('heroui-native'))) {
          offenders.push(projectPath(file));
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('действия и движок без таймеров и логирования контента (AC5, AC8; AD-39)', () => {
  it('не заводят своего retention-таймера и не тянут NetInfo', () => {
    const files = [SYNC_NOTES, ...sources(CREATE_NOTE), ...sources(DELETE_NOTE)];
    const forbidden = ['setTimeout', 'setInterval', 'NetInfo', 'netinfo'];
    const offenders: string[] = [];

    for (const file of files) {
      const source = read(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('не логируют payload, контент и base64', () => {
    const files = [SYNC_NOTES, ...sources(CREATE_NOTE), ...sources(DELETE_NOTE)];
    const offenders = files.filter((file) => read(file).includes('console.'));

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('не импортируют репозиторий снапшота в обход контентного слоя', () => {
    const source = read(SYNC_NOTES);

    expect(source).not.toContain('snapshot/snapshotRepository');
    expect(source).not.toContain('from \'../content/snapshot');
  });
});

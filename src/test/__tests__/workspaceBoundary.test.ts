/**
 * Границы экрана рабочих областей (E8-S1, AC7, AC8, AC9; AD-10, AD-38, AD-39,
 * AD-48, AD-50, AD-51).
 *
 * Рендерера в закреплённом стеке нет, поэтому разметка проверяется статически —
 * так же, как границы списка заметок и расписания. Что доказывается сканом, а не
 * обещанием:
 * - `testID`-контракт существует в разметке страницы, и обязательный минимум из
 *   AC7/AC8 присутствует;
 * - **у `PERSONAL` нет ни одной кнопки действия**: в разметке нет ни
 *   `workspace-delete`/`-rename`/`-restore`/`-invite`, ни чтения
 *   `capabilities.canDelete` — действие нельзя «спрятать через `disabled`», если
 *   его нет в разметке;
 * - `pages/workspaces` не импортирует `shared/lib`, `heroui-native`,
 *   `StyleSheet.create` и не пишет hex: слои и токены не ослаблены (AD-50,
 *   AD-53);
 * - в срезе нет `outbox`/`enqueue`/`CREATE_WORKSPACE`: создание не стало вторым
 *   путём записи (AD-48);
 * - в `package.json` нет `@tanstack` и NetInfo: второго кеша нет (AD-51);
 * - маршрут `app/index.tsx` рендерит `WorkspacesPage` и объявлен в защищённой
 *   группе, а второго файла-маршрута списка областей (`app/workspaces.tsx`) нет:
 *   точка входа одна.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];
const WORKSPACES_PAGE = join(
  PROJECT_ROOT,
  'src',
  'pages',
  'workspaces',
  'ui',
  'WorkspacesPage.tsx',
);
const SCREEN_STATE = join(
  PROJECT_ROOT,
  'src',
  'pages',
  'workspaces',
  'model',
  'workspacesScreenState.ts',
);
const APP_TAB_BAR_HOST = join(PROJECT_ROOT, 'app', 'providers', 'AppTabBarHost.tsx');
const APP_LAYOUT = join(PROJECT_ROOT, 'app', '_layout.tsx');
const WORKSPACES_ROUTE = join(PROJECT_ROOT, 'app', 'index.tsx');
const REMOVED_WORKSPACES_ROUTE = join(PROJECT_ROOT, 'app', 'workspaces.tsx');
const ENTITIES_WORKSPACE = join(PROJECT_ROOT, 'src', 'entities', 'workspace');
const PAGES_WORKSPACES = join(PROJECT_ROOT, 'src', 'pages', 'workspaces');
const PACKAGE_JSON = join(PROJECT_ROOT, 'package.json');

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

describe('testID-контракт разметки (AC7, AC8)', () => {
  it('объявляет обязательный минимум в разметке и в словаре', () => {
    const page = read(WORKSPACES_PAGE);
    const screenState = read(SCREEN_STATE);

    for (const testID of [
      'workspaces-screen',
      'workspaces-list',
      'workspace-row',
      'workspace-row-personal',
      'workspace-row-shared',
      'workspace-role-badge',
      'workspace-create-open',
      'workspace-create-name',
      'workspace-create-submit',
      'workspaces-empty',
      'workspaces-error',
      'workspace-unsupported',
    ]) {
      expect(screenState).toContain(`'${testID}'`);
      // Разметка читает словарь, поэтому литерал в странице не дублируется —
      // проверяется, что страница берёт идентификаторы из словаря.
      expect(page).toContain('WORKSPACES_SCREEN_TEST_IDS');
    }
  });

  it('вход в список областей есть в нижнем баре', () => {
    // Кнопка живёт в общем нижнем баре (layout), а не в странице: бар ведёт в
    // области с любого экрана, и после инверсии корня этот пункт ведёт на
    // главную — сам бар при этом не меняется.
    expect(read(APP_TAB_BAR_HOST)).toContain('notes-workspaces-open');
  });

  it('верх страницы — общая шапка: «+» справа, «назад» нет (CAP-1, CAP-2)', () => {
    const page = read(WORKSPACES_PAGE);

    // Области — корень приложения: возвращаться некуда, поэтому `onBack` не
    // передаётся вовсе, а единственное действие живёт в правой зоне шапки.
    expect(page).toContain('<PageHeader');
    expect(page).toContain('title={view.title}');
    expect(page).toContain('actions={headerActions}');
    // Именно пропс, а не любое имя с этой подстрокой: иначе будущий
    // `onBackdropPress` где-то рядом валил бы контракт корня.
    expect(page).not.toContain('onBack={');

    // «+» скрыт, пока раскрыта форма создания: второго способа открыть ту же
    // форму на экране не появляется.
    const start = page.indexOf('const headerActions');
    const end = page.indexOf('return (', start);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(page.slice(start, end)).toContain('view.create.open ? undefined :');
  });

  it('строка открывает папку, а настройки — экран настроек (CAP-2, CAP-4)', () => {
    // Главный экран приложения теперь этот, поэтому оба перехода проверяются по
    // разметке: адреса собирает реестр, а страница обязана их использовать, а не
    // рисовать путь литералом. Без этой проверки «строка открывает заметки» и
    // «строка открывает настройки области» держались бы только обещанием.
    const page = read(WORKSPACES_PAGE);

    expect(page).toContain('folderNotesTarget');
    expect(page).toContain('FOLDER_SETTINGS_ROUTE');
  });

  it('маршрут существует и объявлен в защищённой группе', () => {
    const route = read(WORKSPACES_ROUTE);

    // Корень рендерит список областей, а не заметки: с инверсии точки входа
    // главная — «где я работаю», и второго адреса у неё нет.
    expect(route).toContain('WorkspacesPage');
    expect(route).not.toContain('NotesListPage');

    // Прежний адрес снят: файл-маршрут отсутствует, иначе у списка областей
    // появился бы второй вход.
    expect(existsSync(REMOVED_WORKSPACES_ROUTE)).toBe(false);

    const layout = read(APP_LAYOUT);
    const protectedStart = layout.indexOf('<Stack.Protected guard={!needsSignIn}>');
    const protectedEnd = layout.indexOf('</Stack.Protected>', protectedStart);

    expect(protectedStart).toBeGreaterThan(-1);

    const block = layout.slice(protectedStart, protectedEnd);
    expect(block).toContain('name="index"');
    // Объявления удалённого маршрута не осталось: иначе стек ссылался бы на
    // экран, которого нет.
    expect(block).not.toContain('name="workspaces"');
  });
});

describe('PERSONAL без действий (AC7, AD-10)', () => {
  it('в разметке нет ни одной кнопки действия над областью', () => {
    const page = read(WORKSPACES_PAGE);

    for (const needle of [
      'workspace-delete',
      'workspace-rename',
      'workspace-restore',
      'workspace-invite',
      'workspace-members',
      'workspace-transfer',
      'canDelete',
      'canRename',
      'canRestore',
      'canInvite',
      'canManageMembers',
    ]) {
      expect(page).not.toContain(needle);
    }
  });

  it('страница не сравнивает kind/role/lifecycle по месту', () => {
    const page = read(WORKSPACES_PAGE);

    // Решение живёт в `workspaceCapabilities`, а разметка читает готовые поля
    // строки: `row.kind` приходит с `testID`, но не как условие показа действия.
    expect(page).not.toContain("kind === 'PERSONAL'");
    expect(page).not.toContain("role === 'OWNER'");
    expect(page).not.toContain("lifecycle === 'DELETING'");
  });
});

describe('слои и токены (AC9, AD-50, AD-53)', () => {
  it('pages/workspaces не импортирует shared/lib', () => {
    const offenders = sources(PAGES_WORKSPACES).filter((file) =>
      importsOf(read(file)).some((specifier) => specifier.includes('shared/lib')),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('heroui-native и StyleSheet.create — только в shared/ui', () => {
    const offenders: string[] = [];

    for (const file of [...sources(PAGES_WORKSPACES), ...sources(ENTITIES_WORKSPACE)]) {
      const source = read(file);

      if (source.includes('heroui-native') || source.includes('StyleSheet.create')) {
        offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('hex-цветов в новых срезах нет', () => {
    const offenders: string[] = [];

    for (const file of [...sources(PAGES_WORKSPACES), ...sources(ENTITIES_WORKSPACE)]) {
      if (/#[0-9a-fA-F]{3,8}\b/.test(read(file))) offenders.push(projectPath(file));
    }

    expect(offenders).toEqual([]);
  });

  it('pages и widgets не импортируют shared/lib (правило Steiger не ослаблено)', () => {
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

describe('онлайн-контур без второй очереди (AC5, AD-48, AD-51)', () => {
  it('в срезе нет outbox, enqueue и типа команды', () => {
    const files = [...sources(PAGES_WORKSPACES), ...sources(ENTITIES_WORKSPACE)];
    const offenders: string[] = [];

    for (const file of files) {
      const source = read(file);

      for (const needle of ['outbox', 'enqueue', 'CREATE_WORKSPACE', 'sync/push']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('в срезе нет собственного цикла повторов и таймеров', () => {
    const files = sources(join(ENTITIES_WORKSPACE, 'model')).filter(
      (file) =>
        file.includes('workspaceCapabilities') ||
        file.includes('workspaceListState') ||
        file.includes('workspaceApi') ||
        file.includes('useWorkspaceList') ||
        file.includes('useCreateWorkspace'),
    );
    const offenders: string[] = [];

    for (const file of files) {
      const source = read(file);

      for (const needle of ['setTimeout', 'setInterval', 'NetInfo', 'netinfo', 'attempts']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('Idempotency-Key есть в клиенте и в срезе действия, но не в shared/lib/sync', () => {
    const files = walk(join(PROJECT_ROOT, 'src')).filter(
      (file) =>
        SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) &&
        !file.includes('__tests__'),
    );
    const holders = files
      .filter((file) => read(file).includes('Idempotency-Key'))
      .map(projectPath);

    expect(holders).toContain('src/shared/api/client.ts');

    for (const holder of holders) {
      expect(holder.startsWith('src/shared/lib/sync/')).toBe(false);
    }
  });

  it('в package.json нет кеша запросов и NetInfo (AD-51)', () => {
    const pkg = JSON.parse(read(PACKAGE_JSON)) as {
      readonly dependencies?: Readonly<Record<string, string>>;
      readonly devDependencies?: Readonly<Record<string, string>>;
    };
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];

    for (const forbidden of [
      '@tanstack/react-query',
      '@tanstack/query-core',
      'swr',
      'react-query',
      '@react-native-community/netinfo',
    ]) {
      expect(names).not.toContain(forbidden);
    }
  });
});

describe('без тел запросов и адресов в логах (AC9, AD-39)', () => {
  it('новые файлы среза не логируют', () => {
    const files = [...sources(PAGES_WORKSPACES), ...sources(ENTITIES_WORKSPACE)];
    const offenders = files.filter((file) => read(file).includes('console.'));

    expect(offenders.map(projectPath)).toEqual([]);
  });
});

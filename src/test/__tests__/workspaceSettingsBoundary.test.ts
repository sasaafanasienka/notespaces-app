/**
 * Границы экрана настроек рабочей области (E8-S2, AC3, AC4, AC6, AC7, AC9;
 * AD-10, AD-11, AD-32, AD-38, AD-46, AD-50).
 *
 * Рендерера в закреплённом стеке нет, поэтому разметка проверяется статически —
 * так же, как границы списка заметок и расписания. Что доказывается сканом, а не
 * обещанием:
 * - `testID`-контракт существует в словаре и в разметке, обязательный минимум
 *   из AC9 присутствует;
 * - в срезе нет ни одной операции отмены саги и ни одного таймера: `cancel`,
 *   `undelete`, `setInterval` и `setTimeout` не встречаются ни в модели, ни в
 *   разметке (AC3, AC4, AC6);
 * - `pages/workspace-settings` не импортирует `shared/lib`, `heroui-native`,
 *   `StyleSheet.create` и не пишет hex: слои и токены не ослаблены (AD-50,
 *   AD-53);
 * - маршрут `app/workspace/[workspaceId].tsx` существует и объявлен в
 *   защищённой группе, а список областей ведёт в настройки только общих
 *   областей;
 * - `applyAccessRevoked` остаётся единственным путём чистки: продуктовый
 *   вызывающий ровно один (изменение `ACCESS_REVOKED`), а порядок `PURGE_STEPS`
 *   не переставлен (AC7, AD-32).
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const SETTINGS_PAGE = join(
  PROJECT_ROOT,
  'src',
  'pages',
  'workspace-settings',
  'ui',
  'WorkspaceSettingsPage.tsx',
);
const SETTINGS_SLICE = join(PROJECT_ROOT, 'src', 'pages', 'workspace-settings');
const PAGE_HEADER = join(
  PROJECT_ROOT,
  'src',
  'shared',
  'ui',
  'page-header',
  'PageHeader.tsx',
);
const SETTINGS_STATE = join(
  SETTINGS_SLICE,
  'model',
  'workspaceSettingsScreenState.ts',
);
const ENTITY_SLICE = join(PROJECT_ROOT, 'src', 'entities', 'workspace');
const WORKSPACES_SLICE = join(PROJECT_ROOT, 'src', 'pages', 'workspaces');
const APP_LAYOUT = join(PROJECT_ROOT, 'app', '_layout.tsx');
const SETTINGS_ROUTE = join(PROJECT_ROOT, 'app', 'workspace', '[workspaceId].tsx');
const CLIENT = join(PROJECT_ROOT, 'src', 'shared', 'api', 'client.ts');
const PURGE = join(PROJECT_ROOT, 'src', 'shared', 'lib', 'sync', 'purge.ts');
const CHANGES = join(PROJECT_ROOT, 'src', 'shared', 'lib', 'sync', 'changes.ts');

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

describe('testID-контракт разметки (AC9)', () => {
  it('объявляет обязательный минимум из AC9 в словаре и в разметке', () => {
    const page = read(SETTINGS_PAGE);
    const screenState = read(SETTINGS_STATE);

    for (const testID of [
      'workspace-settings-screen',
      'workspace-rename-open',
      'workspace-rename-submit',
      'workspace-delete-open',
      'workspace-delete-confirm',
      'workspace-delete-pending',
      'workspace-restore',
      'workspace-tombstoned',
      'workspace-gone',
      'workspace-deletion-in-progress',
      'workspace-forbidden',
      'workspace-settings-error',
    ]) {
      expect(screenState).toContain(`'${testID}'`);
      // Разметка читает словарь: литерал в странице не дублируется.
      expect(page).toContain('WORKSPACE_SETTINGS_SCREEN_TEST_IDS');
    }
  });

  it('имя области стало заголовком общей шапки: явная замена testID (CAP-1)', () => {
    const page = read(SETTINGS_PAGE);
    const screenState = read(SETTINGS_STATE);
    const header = read(PAGE_HEADER);

    // Прежний `workspace-settings-name` не пропал молча: его место — контрактный
    // `page-header-title`, объявленный в срезе шапки. Имя приходит пропсом
    // `title`, поэтому второй заголовок в контенте не рисуется.
    expect(screenState).not.toContain("'workspace-settings-name'");
    expect(page).not.toContain('IDS.name');
    expect(header).toContain("title: 'page-header-title'");
    expect(page).toContain('title={view.nameText}');
    expect(page).toContain('subtitle={COPY.notes.workspaceSettings}');

    // Самодельной верхней строки и своего `router.back()` у экрана больше нет:
    // верх и возврат рисует общая шапка (CAP-1, CAP-2).
    expect(page).toContain('<PageHeader');
    expect(page).toContain('onBack={goBack}');
    expect(page).toContain('usePageBack({ fallback: ROUTES.workspaces })');
    expect(page).not.toContain('router.back()');
    expect(page).not.toContain('workspace-settings-back');
    expect(screenState).not.toContain("'workspace-settings-back'");
  });

  it('разметка ссылается на словарь, а состояния — на вычисленный testID (AC9)', () => {
    const page = read(SETTINGS_PAGE);

    // Прямые ссылки на словарь: экран, формы и кнопка восстановления. Имени
    // `IDS.name` здесь больше нет — оно в шапке (`page-header-title`).
    for (const reference of [
      'IDS.screen',
      'IDS.renameOpen',
      'IDS.renameSubmit',
      'IDS.deleteOpen',
      'IDS.deleteConfirm',
      'IDS.deletePending',
      'IDS.restore',
      'IDS.failure',
    ]) {
      expect(page).toContain(reference);
    }

    // Состояния и отказы рисуются по идентификатору, который выбрала модель:
    // `deleting`/`tombstoned`/`gone`/`forbidden`/`error` — не литералы в JSX.
    expect(page).toContain('view.statusTestID');
    expect(page).toContain('view.errorTestID');
  });

  it('маршрут существует и объявлен в защищённой группе (AC9)', () => {
    expect(read(SETTINGS_ROUTE)).toContain('WorkspaceSettingsPage');

    const layout = read(APP_LAYOUT);
    const protectedStart = layout.indexOf('<Stack.Protected guard={!needsSignIn}>');
    const protectedEnd = layout.indexOf('</Stack.Protected>', protectedStart);

    expect(protectedStart).toBeGreaterThan(-1);

    const block = layout.slice(protectedStart, protectedEnd);
    expect(block).toContain('name="workspace/[workspaceId]"');
  });

  it('вход в настройки есть у общей области и отсутствует у личной (AC8)', () => {
    const screenState = read(join(WORKSPACES_SLICE, 'model', 'workspacesScreenState.ts'));

    expect(screenState).toContain("settings: 'workspace-row-settings-open'");
    // Строка списка вынесена в компонент: действие настроек там, а страница
    // только передаёт идентификатор из модели.
    const row = read(join(WORKSPACES_SLICE, 'ui', 'WorkspaceRowItem.tsx'));
    expect(row).toContain('row.settingsTestID');
    expect(row).not.toContain('workspace-row-settings-open');
  });
});

describe('сага не отменяется, таймера нет (AC3, AC4, AC6)', () => {
  it('в модели и разметке нет операции отмены саги', () => {
    const offenders: string[] = [];

    for (const file of [...sources(ENTITY_SLICE), ...sources(SETTINGS_SLICE)]) {
      const source = read(file);

      for (const needle of ['cancel', 'undelete']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('периодического опроса нет: ни setInterval, ни setTimeout-цикла', () => {
    const offenders: string[] = [];

    for (const file of [...sources(ENTITY_SLICE), ...sources(SETTINGS_SLICE)]) {
      const source = read(file);

      for (const needle of ['setInterval', 'setTimeout']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('слои и токены (AC9, AD-50, AD-53)', () => {
  it('pages/workspace-settings не импортирует shared/lib', () => {
    const offenders = sources(SETTINGS_SLICE).filter((file) =>
      importsOf(read(file)).some((specifier) => specifier.includes('shared/lib')),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('heroui-native и StyleSheet.create — только в shared/ui', () => {
    const offenders: string[] = [];

    for (const file of [...sources(SETTINGS_SLICE), ...sources(ENTITY_SLICE)]) {
      const source = read(file);

      if (source.includes('heroui-native') || source.includes('StyleSheet.create')) {
        offenders.push(projectPath(file));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('hex-цветов в новых срезах нет', () => {
    const offenders: string[] = [];

    for (const file of [...sources(SETTINGS_SLICE), ...sources(ENTITY_SLICE)]) {
      if (/#[0-9a-fA-F]{3,8}\b/.test(read(file))) offenders.push(projectPath(file));
    }

    expect(offenders).toEqual([]);
  });

  it('страница не сравнивает kind/role/lifecycle и не логирует (AD-39)', () => {
    const page = read(SETTINGS_PAGE);

    expect(page).not.toContain("kind === 'PERSONAL'");
    expect(page).not.toContain("role === 'OWNER'");
    expect(page).not.toContain("lifecycle === 'DELETING'");
    expect(page).not.toContain('console.');
  });
});

describe('онлайн-контур и контракт (AC1, AD-38, AD-48)', () => {
  it('клиент знает тип содержимого merge-patch', () => {
    const client = read(CLIENT);

    expect(client).toContain('application/merge-patch+json');
    expect(client).toContain('contentType');
    expect(client).toContain('versionQuery');
  });

  it('в срезе нет outbox, enqueue и второго пути записи', () => {
    const files = [...sources(SETTINGS_SLICE), ...sources(ENTITY_SLICE)];
    const offenders: string[] = [];

    for (const file of files) {
      const source = read(file);

      for (const needle of ['outbox', 'enqueue', 'sync/push']) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('ни один файл среза не пишет медленные таймеры и не логирует', () => {
    const files = [...sources(SETTINGS_SLICE), ...sources(ENTITY_SLICE)];
    const offenders = files.filter((file) => read(file).includes('console.'));

    expect(offenders.map(projectPath)).toEqual([]);
  });
});

describe('барьер AD-32 не переставлен (AC7)', () => {
  it('applyAccessRevoked — объявление, определение и один продуктовый вызывающий', () => {
    const productFiles = walk(join(PROJECT_ROOT, 'src')).filter(
      (file) =>
        SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)) &&
        !file.includes('__tests__'),
    );

    const holders = productFiles
      .filter((file) => read(file).includes('applyAccessRevoked'))
      .map(projectPath)
      .sort();

    // `purge.ts` объявляет оба входа, `index.ts` ре-экспортирует, `changes.ts`
    // вызывает транзакционный вход ровно из изменения `ACCESS_REVOKED`. Второго
    // пути чистки нет — и этот список его отсутствие фиксирует.
    expect(holders).toEqual([
      'src/shared/lib/sync/changes.ts',
      'src/shared/lib/sync/index.ts',
      'src/shared/lib/sync/purge.ts',
    ]);

    const changes = read(CHANGES);
    expect(changes.split('applyAccessRevokedInTransaction(').length - 1).toBe(1);
    expect(read(PURGE)).toContain('export async function applyAccessRevoked');
  });

  it('порядок шагов барьера тот же: fence → сокеты → вычищение → команды → маркер', () => {
    // В коде «вычищение» — два шага (`purge-content` и `purge-projection`):
    // проекция и контент в одном хранилище, но разных таблицах. Порядок AD-32
    // сохраняется: fence → close-sockets → purge-* → drop-commands → marker.
    const source = read(PURGE);
    const block = source.slice(
      source.indexOf('export const PURGE_STEPS'),
      source.indexOf('];', source.indexOf('export const PURGE_STEPS')),
    );
    const order = [...block.matchAll(/'([a-z-]+)'/g)].map((match) => match[1]);

    expect(order).toEqual([
      'fence',
      'close-sockets',
      'purge-content',
      'purge-projection',
      'drop-commands',
      'marker',
    ]);
  });
});

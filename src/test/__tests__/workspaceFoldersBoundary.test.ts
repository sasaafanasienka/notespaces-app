/**
 * Границы скоупа-из-маршрута (E8-S7, AC1–AC7; AD-24, AD-25, AD-36, AD-37,
 * AD-41, AD-50, AD-51).
 *
 * Рендерера в закреплённом стеке нет, поэтому половина AC доказывается
 * статически — тем же приёмом, что границы списка заметок (E6-S8), расписания
 * (E7) и областей (E8-S1). Что доказывается сканом, а не обещанием:
 * - маршрут папки объявлен (`app/workspace/[workspaceId]/notes.tsx`) и внесён в
 *   защищённую группу `Stack.Protected`;
 * - `/trash` папку не несёт: и страница корзины, и нижний бар дают `null`;
 * - страницы не импортируют стор выбора, а функций выбора папки не существует ни
 *   в одном файле `src/` и `app/` — папка не «вспоминается» после перезапуска,
 *   потому что её негде хранить (AC6);
 * - схема остаётся v8: под выбор папки не появилось ни таблицы, ни колонки.
 *
 * Имена удалённых функций собраны из частей намеренно: страж обязан знать, что
 * ищет, но сами имена не должны встречаться в коде — проверка спеки
 * (`rg` по `src` и `app`) обязана возвращать пустой список.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { LATEST_SCHEMA_VERSION } from '@/shared/lib/storage/migrations';
import { SESSION_SCOPED_TABLES } from '@/shared/lib/session/wipe';

import {
  resolveBarFolderId,
  resolveCreateFolderId,
  resolveNotesScopeId,
  showsCreateAction,
} from '@/pages/notes-list/model/folderRoute';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const SRC = join(PROJECT_ROOT, 'src');
const APP = join(PROJECT_ROOT, 'app');
const NOTES_LIST_PAGE = join(SRC, 'pages', 'notes-list', 'ui', 'NotesListPage.tsx');
const NOTES_ROUTE = join(APP, 'workspace', '[workspaceId]', 'notes.tsx');
const TRASH_ROUTE = join(APP, 'trash.tsx');
const APP_LAYOUT = join(APP, '_layout.tsx');
const APP_TAB_BAR_HOST = join(APP, 'providers', 'AppTabBarHost.tsx');
const WORKSPACES_PAGE = join(SRC, 'pages', 'workspaces', 'ui', 'WorkspacesPage.tsx');
const WORKSPACES_STATE = join(SRC, 'pages', 'workspaces', 'model', 'workspacesScreenState.ts');
const NOTES_LIST_SLICE = join(SRC, 'pages', 'notes-list');
const WORKSPACES_SLICE = join(SRC, 'pages', 'workspaces');
const PAGES = join(SRC, 'pages');
const WIDGETS = join(SRC, 'widgets');
const ENTITY_MODEL = join(SRC, 'entities', 'workspace', 'model');

/** Сборка имени из частей: искомое имя не должно попадать в код целиком. */
const name = (...parts: readonly string[]): string => parts.join('');

/** Имена функций выбора папки, которых больше не должно быть (AC7). */
const REMOVED_FUNCTIONS = [
  name('select', 'Workspace'),
  name('resolve', 'Active', 'Workspace'),
  name('use', 'Workspace', 'Selection'),
  name('reset', 'Workspace', 'Selection'),
  name('get', 'Workspace', 'Selection'),
  name('subscribe', 'Workspace', 'Selection'),
  name('known', 'Workspace', 'Candidates'),
  name('reconcile', 'Workspace', 'Selection'),
  name('personal', 'Workspace', 'CandidateId'),
  name('workspace', 'Candidates'),
] as const;

/** Модули выбора папки, которых больше не должно быть на диске (AC6). */
const REMOVED_MODULES = [
  name('active', 'Workspace', 'Selection'),
  name('active', 'Workspace', 'Resolve'),
  name('use', 'Workspace', 'Selection'),
] as const;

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
      !file.includes('__tests__') &&
      !file.includes(join('src', 'test')),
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

describe('маршрут папки (AC1–AC3)', () => {
  it('существует и монтирует страницу списка с папкой из пути', () => {
    expect(existsSync(NOTES_ROUTE)).toBe(true);

    const route = read(NOTES_ROUTE);

    // Идентификатор — только из пути: параметр `?workspaceId=` подделывается.
    expect(route).toContain('usePathname');
    expect(route).not.toContain('params.workspaceId');
    expect(route).toContain('NotesListPage');
    expect(route).toContain('folder=');
    // Перевод «путь и параметры → папка» живёт в модели и проверяется тестом.
    expect(route).toContain('folderFromRouteParams');
  });

  it('объявлен в защищённой группе, а не рядом с экраном входа', () => {
    const layout = read(APP_LAYOUT);
    const protectedStart = layout.indexOf('<Stack.Protected guard={!needsSignIn}>');
    const protectedEnd = layout.indexOf('</Stack.Protected>', protectedStart);

    expect(protectedStart).toBeGreaterThan(-1);

    const block = layout.slice(protectedStart, protectedEnd);

    expect(block).toContain('name="workspace/[workspaceId]/notes"');
  });

  it('страница списка объявляет бейдж папки и читает папку пропсом', () => {
    const page = read(NOTES_LIST_PAGE);

    for (const testID of ['notes-folder', 'notes-folder-label']) {
      expect(page).toContain(`'${testID}'`);
    }

    expect(page).toContain('folder?: NotesFolder');
    expect(page).toContain('resolveNotesScopeId');
    expect(page).toContain('resolveNotesWorkspaceStatus');
    expect(page).toContain('resolveNotesFolderBadge');
  });

  it('список областей открывает папку маршрутом с именем и видом', () => {
    const page = read(WORKSPACES_PAGE);

    expect(page).toContain("pathname: '/workspace/[workspaceId]/notes'");
    expect(page).toContain('workspaceId: row.id');
    expect(page).toContain('name: row.name');
    expect(page).toContain("kind: row.kind === 'personal' ? 'PERSONAL' : 'SHARED'");
    expect(page).not.toContain(name('select', 'Workspace'));
    expect(page).not.toContain('onActivate');
  });

  it('у строки области нет «активного» состояния и есть открытие', () => {
    const state = read(WORKSPACES_STATE);

    for (const removed of ['workspace-active-badge', 'workspace-activate']) {
      expect(state).not.toContain(`'${removed}'`);
    }

    for (const removed of ['isActive', 'activeBadgeTestID', 'activateTestID', 'activateLabel']) {
      expect(state).not.toContain(removed);
    }

    expect(state).toContain('canOpen');
    // Открытие — состояние области, а не право писать в неё.
    expect(state).toContain("row.lifecycle === 'READY'");
  });

  it('старых идентификаторов «активной области» нет ни в одной странице', () => {
    const files = [...sources(NOTES_LIST_SLICE), ...sources(WORKSPACES_SLICE)];
    const oldIDs = [
      'notes-active-workspace',
      'notes-active-workspace-label',
      'workspace-activate',
      'workspace-active-badge',
    ];
    const offenders: string[] = [];

    for (const file of files) {
      const source = read(file);

      for (const oldID of oldIDs) {
        if (source.includes(oldID)) offenders.push(`${projectPath(file)}: ${oldID}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('/trash не несёт папку (AC4, AC5)', () => {
  it('страница корзины не передаёт папку', () => {
    expect(read(TRASH_ROUTE)).not.toContain('folder');
  });

  it('нижний бар не открывает настройки папки в корзине', () => {
    expect(
      resolveBarFolderId({
        pathname: '/trash',
        personalWorkspaceId: '01JPERSONAL000000000000001',
      }),
    ).toBeNull();
  });

  it('в корзине создания нет вовсе: кнопка не показывается, а не «мертвеет»', () => {
    expect(showsCreateAction('/trash')).toBe(false);
    expect(read(APP_TAB_BAR_HOST)).toContain('showCreate={showsCreateAction(pathname)}');
  });

  it('«+» берёт папку из того же правила, что и чтение строк', () => {
    const host = read(APP_TAB_BAR_HOST);

    expect(host).toContain('resolveCreateFolderId');
    expect(host).toContain('createAppCreateNoteController({ workspaceId: createFolderId })');
    // Бар не помнит папку: `null` — создания нет вовсе.
    expect(host).toContain('if (createFolderId === null) return;');
    // Ключ пункта меню разбирается, а не игнорируется.
    expect(host).toContain("if (key !== 'note') return;");
  });

  it('настройки области папкой создания не считаются', () => {
    expect(
      resolveCreateFolderId({
        pathname: '/workspace/01JSHAREDA0000000000000001',
        personalWorkspaceId: '01JPERSONAL000000000000001',
      }),
    ).toBe('01JPERSONAL000000000000001');
  });
});

describe('строка и бар согласны о папке маршрута (AC1, AC2)', () => {
  const FOLDER = '01JSHAREDA0000000000000001';
  const PERSONAL = '01JPERSONAL000000000000001';

  it('маршрут папки читает именно её', () => {
    expect(
      resolveNotesScopeId({ folderId: FOLDER, personalWorkspaceId: PERSONAL, mode: 'list' }),
    ).toBe(FOLDER);
    expect(
      resolveBarFolderId({
        pathname: `/workspace/${FOLDER}/notes`,
        personalWorkspaceId: PERSONAL,
      }),
    ).toBe(FOLDER);
  });

  it('корень `/` — личная папка для обоих', () => {
    expect(
      resolveNotesScopeId({ folderId: null, personalWorkspaceId: PERSONAL, mode: 'list' }),
    ).toBe(PERSONAL);
    expect(
      resolveBarFolderId({
        pathname: '/',
        personalWorkspaceId: PERSONAL,
      }),
    ).toBe(PERSONAL);
  });
});

describe('выбора папки больше нет (AC6, AC7; AD-24, AD-37, AD-41)', () => {
  it('модулей выбора нет на диске', () => {
    for (const moduleName of REMOVED_MODULES) {
      const file = join(ENTITY_MODEL, `${moduleName}.ts`);

      expect(existsSync(file), projectPath(file)).toBe(false);
    }
  });

  it('идентификаторов выбора нет ни в одном файле src и app', () => {
    const files = [...sources(SRC), ...sources(APP)];
    const offenders: string[] = [];

    for (const file of files) {
      const source = read(file);

      for (const symbol of REMOVED_FUNCTIONS) {
        if (source.includes(symbol)) offenders.push(`${projectPath(file)}: ${symbol}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('страницы и бар не импортируют стор выбора', () => {
    const files = [
      ...sources(NOTES_LIST_SLICE),
      ...sources(WORKSPACES_SLICE),
      ...sources(PAGES),
      ...sources(WIDGETS),
      APP_TAB_BAR_HOST,
      NOTES_ROUTE,
      TRASH_ROUTE,
    ];
    const offenders = files.filter((file) =>
      importsOf(read(file)).some((specifier) =>
        REMOVED_MODULES.some((moduleName) => specifier.includes(moduleName)),
      ),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('схема остаётся v8: под выбор папки нет ни таблицы, ни колонки', () => {
    expect(LATEST_SCHEMA_VERSION).toBe(8);
    expect(SESSION_SCOPED_TABLES).not.toContain('workspace_selection');
    expect(SESSION_SCOPED_TABLES).toEqual([
      'notes',
      'yjs_snapshot',
      'yjs_updates',
      'sync_state',
      'outbox',
      'access_revocations',
      'schedules',
      'occurrences',
      'workspaces',
    ]);
  });

  it('сброса выбора нет, а сброс проекции остался единственным', () => {
    expect(read(APP_LAYOUT)).not.toContain('resetWorkspaceSelection');

    const callPattern = /^[ \t]*resetProjectionRefresher\(\);/m;
    const holders = [...sources(SRC), ...sources(APP)]
      .filter((file) => callPattern.test(read(file)))
      .map(projectPath);

    expect(holders).toEqual(['app/_layout.tsx']);
  });
});

describe('слои и токены (AD-50, AD-52)', () => {
  it('pages/notes-list и pages/workspaces не импортируют shared/lib', () => {
    const offenders = [...sources(NOTES_LIST_SLICE), ...sources(WORKSPACES_SLICE)].filter((file) =>
      importsOf(read(file)).some((specifier) => specifier.includes('shared/lib')),
    );

    expect(offenders.map(projectPath)).toEqual([]);
  });

  it('heroui-native, StyleSheet.create и hex в новых частях не появляются', () => {
    const offenders: string[] = [];

    for (const file of [...sources(NOTES_LIST_SLICE), ...sources(WORKSPACES_SLICE)]) {
      const source = read(file);

      if (source.includes('heroui-native') || source.includes('StyleSheet.create')) {
        offenders.push(projectPath(file));
      }

      if (/#[0-9a-fA-F]{3,8}\b/.test(source)) offenders.push(projectPath(file));
    }

    expect(offenders).toEqual([]);
  });
});

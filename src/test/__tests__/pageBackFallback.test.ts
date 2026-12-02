/**
 * Таблица «история или fallback» и общая шапка (CAP-1, CAP-2;
 * header-contract.md, page-layouts.md).
 *
 * Рендерера в закреплённом стеке нет, поэтому правило проверяется по исходникам
 * — **без комментариев**: строка в прозе не доказывает ни вызов, ни `testID`.
 * Что доказывается сканом:
 * - правило живёт ровно в одном месте (`shared/ui/page-header`) и звучит как
 *   `canGoBack()` → `back()` / `replace(fallback)`;
 * - список заметок уводит без истории в области, открытая заметка — в список
 *   своей папки, а при неизвестной папке (черновик) — в корень;
 * - на корне (экран областей) кнопки «назад» нет;
 * - системный возврат не отключён и не подменён: ни `BackHandler`, ни
 *   `gestureEnabled: false`, ни `headerBackVisible` в дереве нет;
 * - шапка остаётся тупой: `PageHeader` не импортирует ни базу, ни маршруты.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

const SHARED_ROOT = join(PROJECT_ROOT, 'src');
const PAGE_HEADER_DIR = join(SHARED_ROOT, 'shared', 'ui', 'page-header');
const PAGE_HEADER = join(PAGE_HEADER_DIR, 'PageHeader.tsx');
const USE_PAGE_BACK = join(PAGE_HEADER_DIR, 'usePageBack.ts');
const PAGE_HEADER_INDEX = join(PAGE_HEADER_DIR, 'index.ts');

const NOTES_LIST_PAGE = join(SHARED_ROOT, 'pages', 'notes-list', 'ui', 'NotesListPage.tsx');
const NOTE_VIEW_PAGE = join(SHARED_ROOT, 'pages', 'note-view', 'ui', 'NoteViewPage.tsx');
const WORKSPACES_PAGE = join(SHARED_ROOT, 'pages', 'workspaces', 'ui', 'WorkspacesPage.tsx');
const CALENDAR_PAGE = join(SHARED_ROOT, 'pages', 'calendar', 'ui', 'CalendarPage.tsx');
const SETTINGS_PAGE = join(
  SHARED_ROOT,
  'pages',
  'workspace-settings',
  'ui',
  'WorkspaceSettingsPage.tsx',
);
const SCHEDULE_PAGE = join(
  SHARED_ROOT,
  'pages',
  'note-schedule',
  'ui',
  'NoteSchedulePage.tsx',
);
const INVITATION_PAGE = join(
  SHARED_ROOT,
  'pages',
  'invitation-accept',
  'ui',
  'InvitationAcceptPage.tsx',
);
const APP_LAYOUT = join(PROJECT_ROOT, 'app', '_layout.tsx');

/**
 * Экраны таблицы `header-contract.md`, у которых есть история.
 *
 * Вход и dev-экраны вне контракта, корень (`WorkspacesPage`) — без «назад».
 */
const SCREENS_WITH_BACK = {
  notesList: NOTES_LIST_PAGE,
  noteView: NOTE_VIEW_PAGE,
  calendar: CALENDAR_PAGE,
  workspaceSettings: SETTINGS_PAGE,
  noteSchedule: SCHEDULE_PAGE,
  invitation: INVITATION_PAGE,
} as const;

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

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

/**
 * Исходник без комментариев: страж смотрит на код.
 *
 * Комментарии в этом репозитории называют функции и `testID` по имени, поэтому
 * поиск подстроки по сырому файлу доказывал бы только грамотность автора.
 */
function codeOf(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function code(file: string): string {
  return codeOf(read(file));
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

describe('правило «история или fallback» живёт в одном месте (CAP-2)', () => {
  it('срез шапки существует и отдаётся наружу публичным API', () => {
    // Анти-вакуум: без файлов проверки ниже прошли бы на пустоте.
    for (const file of [PAGE_HEADER, USE_PAGE_BACK, PAGE_HEADER_INDEX]) {
      expect(read(file).length, projectPath(file)).toBeGreaterThan(0);
    }

    const barrel = code(join(SHARED_ROOT, 'shared', 'ui', 'index.ts'));

    expect(barrel).toContain("export * from './page-header';");
  });

  it('хук зовёт back() при истории и replace(fallback) без неё', () => {
    const hook = code(USE_PAGE_BACK);

    expect(hook).toContain('router.canGoBack()');
    expect(hook).toContain('router.back()');
    expect(hook).toContain('router.replace(fallback)');
    // Порядок правила — часть контракта: `back()` только под условием истории.
    expect(hook.indexOf('router.canGoBack()')).toBeLessThan(hook.indexOf('router.back()'));
    expect(hook.indexOf('router.back()')).toBeLessThan(hook.indexOf('router.replace(fallback)'));
  });

  it('правило не переехало в shared/lib и не продублировано в страницах', () => {
    const offenders = walk(SHARED_ROOT)
      .filter((file) => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)))
      .filter((file) => !file.includes('__tests__'))
      .filter((file) => code(file).includes('canGoBack()'))
      .map(projectPath);

    // Единственный вызов — в хуке среза шапки: второй экземпляр правила
    // разошёлся бы с первым (и `pages` не имеют права импортировать движки).
    expect(offenders).toEqual(['src/shared/ui/page-header/usePageBack.ts']);
  });

  it('шапка остаётся тупой: ни базы, ни маршрутов, ни сессии', () => {
    const specifiers = importsOf(code(PAGE_HEADER));

    for (const specifier of specifiers) {
      expect(specifier, specifier).not.toContain('shared/lib');
      expect(specifier, specifier).not.toContain('expo-router');
      expect(specifier, specifier).not.toContain('entities/');
      expect(specifier, specifier).not.toContain('features/');
    }

    // `onBack` приходит пропсом: сама шапка навигацию не инициирует.
    expect(code(PAGE_HEADER)).toContain('onBack');
    expect(code(PAGE_HEADER)).not.toContain('router.');
  });
});

describe('таблица fallback по экранам (CAP-2)', () => {
  it('список заметок и корзина без истории уходят в области', () => {
    const page = code(NOTES_LIST_PAGE);

    expect(page).toContain('usePageBack({ fallback: ROUTES.workspaces })');
    expect(page).toContain('onBack={goBack}');
  });

  it('статус синхронизации и настройки папки стоят в правой зоне шапки', () => {
    const page = code(NOTES_LIST_PAGE);

    // Правая зона — пропс шапки, а не блок под ней: иначе статус вернулся бы
    // над списком, и шапка перестала бы быть единственным верхом страницы.
    expect(page).toContain('actions={headerActions}');

    const start = page.indexOf('const headerActions');
    const end = page.indexOf('return (', start);

    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);

    const actions = page.slice(start, end);

    expect(actions).toContain('NOTES_SYNC_STATUS_TEST_ID');
    expect(actions).toContain('NOTES_FOLDER_SETTINGS_TEST_ID');
  });

  it('открытая заметка без истории уходит в список своей папки', () => {
    const page = code(NOTE_VIEW_PAGE);

    expect(page).toContain('usePageBack({ fallback: backFallback })');
    // Адрес папки собирает реестр маршрутов, а не литерал в странице.
    expect(page).toContain('folderNotesTarget({ id: note.workspaceId })');
    expect(page).not.toContain("'/workspace/");
  });

  it('открытая заметка перешла на общую шапку и не собирает верх сама', () => {
    const page = code(NOTE_VIEW_PAGE);

    // Шапка есть, а прежней самодельной верхней строки «`Schedule` + статус»
    // больше нет: текстовая кнопка с подписью `COPY.noteView.schedule` ушла,
    // расписание открывается действием в правой зоне.
    expect(page).toContain('<PageHeader');
    expect(page).not.toContain('COPY.noteView.schedule');
    expect(page).toContain('view.connectionTestID');
    expect(page).toContain('NOTE_SCHEDULE_ROUTE');
  });

  it('черновик без известной папки всё равно получает fallback', () => {
    const page = code(NOTE_VIEW_PAGE);

    // «Назад» без fallback молча нельзя: у черновика строки `notes` ещё нет, и
    // папка неизвестна — тогда родитель места корень приложения.
    expect(page).toContain('note.workspaceId === null');
    expect(page).toContain('ROUTES.workspaces');
  });

  it('на корне кнопки «назад» нет', () => {
    const page = code(WORKSPACES_PAGE);

    expect(page).not.toContain('page-header-back');
    expect(page).not.toContain('usePageBack');
    expect(page).not.toContain('router.back()');
  });

  it('календарь, настройки области и приглашение без истории уходят в области', () => {
    for (const file of [CALENDAR_PAGE, SETTINGS_PAGE, INVITATION_PAGE]) {
      const page = code(file);

      expect(page, projectPath(file)).toContain('usePageBack({ fallback: ROUTES.workspaces })');
      expect(page, projectPath(file)).toContain('onBack={goBack}');
      expect(page, projectPath(file)).not.toContain('router.back()');
    }
  });

  it('расписание без истории уходит в заметку', () => {
    const page = code(SCHEDULE_PAGE);

    // Родитель места — заметка: расписание вложено в `/note/<id>/schedule`.
    expect(page).toContain('usePageBack({ fallback: noteFallback })');
    expect(page).toContain('pathname: NOTE_ROUTE');
    expect(page).toContain('params: { noteId }');
    expect(page).not.toContain('router.back()');
  });

  it('каждый экран таблицы рисует ровно одну общую шапку', () => {
    // Один `<PageHeader` на файл: второго верха (самодельной строки) после
    // раскатки нет ни на одном экране с историей.
    for (const file of Object.values(SCREENS_WITH_BACK)) {
      const page = code(file);

      expect(page.split('<PageHeader').length - 1, projectPath(file)).toBe(1);
    }

    // Корень тоже на общей шапке, но без «назад».
    expect(code(WORKSPACES_PAGE)).toContain('<PageHeader');
  });

  it('ни одна страница не зовёт router.back(): правило живёт только в хуке', () => {
    const offenders = walk(join(SHARED_ROOT, 'pages'))
      .filter((file) => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)))
      .filter((file) => code(file).includes('router.back()'))
      .map(projectPath);

    expect(offenders).toEqual([]);
  });
});

describe('системный возврат не отключён и не подменён (CAP-2)', () => {
  it('ни в layout, ни в страницах нет BackHandler и запрета жеста', () => {
    const forbidden = ['BackHandler', 'gestureEnabled', 'headerBackVisible', 'headerLeft'];
    const offenders: string[] = [];

    const files = [
      APP_LAYOUT,
      ...walk(join(SHARED_ROOT, 'pages')),
      ...walk(join(SHARED_ROOT, 'widgets')),
    ].filter((file) => SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension)));

    for (const file of files) {
      const source = code(file);

      for (const needle of forbidden) {
        if (source.includes(needle)) offenders.push(`${projectPath(file)}: ${needle}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('навигатор по-прежнему рисует свой заголовок сам: шапка не вторая', () => {
    const layout = code(APP_LAYOUT);

    expect(layout).toContain('headerShown: false');
    // Новых экранов и ослабления gate стори не добавляет.
    expect(layout).toContain('Stack.Protected');
  });
});

describe('шапка: контракт разметки (CAP-1; header-contract.md)', () => {
  it('объявляет контрактные testID', () => {
    const header = code(PAGE_HEADER);

    for (const testID of [
      'page-header',
      'page-header-back',
      'page-header-title',
      'page-header-subtitle',
      'page-header-actions',
    ]) {
      expect(header, testID).toContain(`'${testID}'`);
    }
  });

  it('рисует ровно один accessibilityRole="header" на экран', () => {
    const header = code(PAGE_HEADER);

    expect(header.split('accessibilityRole="header"').length - 1).toBe(1);
  });

  it('держит высоту 56 и обрезает заголовок одной строкой', () => {
    const header = code(PAGE_HEADER);

    expect(header).toContain('h-14');
    // Заголовок и подзаголовок — по одной строке, поэтому высота не растёт.
    expect(header.split('numberOfLines={1}').length - 1).toBe(2);
    expect(header).toContain('variant="title"');
    expect(header).toContain('variant="hint"');
    expect(header).toContain('tone="muted"');
  });

  it('заголовок и подзаголовок не рендерятся, когда их нет', () => {
    const header = code(PAGE_HEADER);

    // Открытая заметка передаёт только действия: пустых элементов шапка не
    // рисует, и второй заголовок на экране не появляется.
    expect(header).toContain('hasTitle || hasSubtitle');
    expect(header).toContain('hasTitle ?');
    expect(header).toContain('hasSubtitle ?');
  });

  it('иконка «назад» — через Icon с зоной нажатия 44', () => {
    const header = code(PAGE_HEADER);
    const actionIcon = code(join(SHARED_ROOT, 'shared', 'ui', 'action-icon', 'ActionIcon.tsx'));

    expect(header).toContain('chevron-back');
    expect(header).toContain('ActionIcon');
    // Область нажатия `md` — 44×44 (`h-11 w-11`), иконка шапки — 24.
    expect(actionIcon).toContain('h-11 w-11');
    expect(header).toContain('iconSize={24}');
  });
});

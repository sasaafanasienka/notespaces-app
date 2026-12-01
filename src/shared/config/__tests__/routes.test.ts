/**
 * Реестр маршрутов (AD-50).
 *
 * Три обещания, которые нельзя удержать рендером (рендерера в закреплённом
 * стеке нет) и которые поэтому проверяются на входах и выходах чистых функций и
 * по исходникам:
 *
 * 1. **Сборка и разбор сходятся.** Реестр отдаёт готовый аргумент `router.push`,
 *    а разбор пути возвращает идентификатор только для маршрутов папки и только
 *    для идентификатора формы Ulid.
 * 2. **Шаблоны совпадают с файлами маршрутов.** Проверяется существование файла
 *    `app/**`, а не сравнение константы с такой же строкой.
 * 3. **Литералы не расползаются.** В местах навигации (`router.push`,
 *    `router.replace`, `pathname:`) адрес берётся из реестра, а не пишется
 *    строкой или шаблоном. Комментарии вырезаются: строка в прозе не доказывает
 *    ни вызов, ни литерал.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  FOLDER_NOTES_ROUTE,
  FOLDER_SETTINGS_ROUTE,
  NOTE_ROUTE,
  NOTE_SCHEDULE_ROUTE,
  ROUTES,
  folderIdFromPath,
  folderNotesTarget,
  isFolderId,
  isFolderNotesPath,
  routePathname,
} from '../routes';

const PROJECT_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SOURCE_EXTENSIONS = ['.ts', '.tsx'];
const ROUTES_MODULE = 'src/shared/config/routes.ts';

/** Папка с идентификатором формы Ulid (26 символов Crockford base32). */
const FOLDER = '01J8E8SHARED00000000000001';

/** Все продовые исходники `src` и `app`: тесты и их инфраструктура исключены. */
function collectSources(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      // `__tests__` — тесты, `test` — инфраструктура тестов (`src/test`): обе
      // папки держат фикстуры и не являются продовым кодом.
      if (entry.name === '__tests__' || entry.name === 'test' || entry.name === 'node_modules') {
        continue;
      }

      files.push(...collectSources(path));
      continue;
    }

    if (SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      files.push(path);
    }
  }

  return files;
}

/**
 * Исходник без комментариев: страж смотрит на код, а не на прозу.
 *
 * Комментарии в этом репозитории объясняют маршруты и называют пути по имени,
 * поэтому поиск подстроки по сырому файлу доказывал бы только то, что автор
 * умеет писать комментарии.
 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function relativeToRoot(path: string): string {
  return relative(PROJECT_ROOT, path).split('\\').join('/');
}

/**
 * Места навигации: вызов перехода или поле `pathname` объекта ссылки.
 *
 * Ищется литерал, начинающийся со слеша, — в кавычках, двойных кавычках **и в
 * шаблоне**: `router.push(\`/workspace/${id}\`)` — такой же литерал пути, как
 * `'/trash'`.
 */
const NAVIGATION_LITERAL = [
  /router\.(?:push|replace|navigate)\s*\([^)]*?(['"`])\/(?!\/)/,
  /pathname\s*:\s*(['"`])\/(?!\/)/,
];

/** Путь маршрута, выведенный из файла: `app/trash.tsx` → `/trash`. */
function routeOf(file: string): string {
  const withoutApp = file.replace(/^app/, '').replace(/\.tsx$/, '');
  const withoutIndex = withoutApp.endsWith('/index')
    ? withoutApp.slice(0, -'/index'.length)
    : withoutApp;

  return withoutIndex === '' ? '/' : withoutIndex;
}

describe('адреса в одном месте (AD-50)', () => {
  it('корень — список областей, корзина и календарь отдельными адресами', () => {
    expect(ROUTES.notes).toBe('/');
    expect(ROUTES.trash).toBe('/trash');
    // Календарь — отдельный экран (CAP-1), а не режим списка заметок.
    expect(ROUTES.calendar).toBe('/calendar');
    expect(ROUTES.calendar).not.toBe(ROUTES.trash);
    expect(ROUTES.workspaces).toBe('/');
  });

  it('у списка областей одна точка входа, а не два адреса', () => {
    // Два литерала дали бы второй вход в тот же экран, а бар, берущий адреса
    // отсюда, повёл бы человека на переставленный маршрут. Два имени на один
    // адрес — одна дверь и две роли: `workspaces` называет экран, `notes` —
    // возврат из корзины и правило бара «корень — личная папка».
    expect(ROUTES.workspaces).toBe(ROUTES.notes);
    expect(routePathname(ROUTES.workspaces)).toBe(ROUTES.notes);
  });

  it('шаблоны маршрутов совпадают с настоящими файлами в `app`', () => {
    // Сравнение константы с такой же строкой ничего не доказывает: проверяется
    // соответствие файлу маршрута, и переименование файла роняет тест.
    const routes = [
      { file: 'app/index.tsx', template: ROUTES.notes },
      { file: 'app/trash.tsx', template: ROUTES.trash },
      // Календарь — отдельный адрес нижнего бара (CAP-1): пункт «назад» снят, его
      // место занял пункт, ведущий сюда, поэтому шаблон обязан совпадать с файлом.
      { file: 'app/calendar.tsx', template: ROUTES.calendar },
      // Тот же файл: у списка областей нет второго маршрута, и имя `workspaces`
      // адресует корень наравне с `notes`.
      { file: 'app/index.tsx', template: ROUTES.workspaces },
      { file: 'app/workspace/[workspaceId]/notes.tsx', template: FOLDER_NOTES_ROUTE },
      { file: 'app/workspace/[workspaceId].tsx', template: FOLDER_SETTINGS_ROUTE },
      { file: 'app/note/[noteId].tsx', template: NOTE_ROUTE },
      { file: 'app/note/[noteId]/schedule.tsx', template: NOTE_SCHEDULE_ROUTE },
    ];

    for (const { file, template } of routes) {
      expect(existsSync(join(PROJECT_ROOT, file)), file).toBe(true);
      expect(routeOf(file), file).toBe(template);
    }
  });

  it('второго файла-маршрута списка областей нет', () => {
    // Прежний адрес `/workspaces` снят: второй вход в тот же экран означал бы,
    // что «дом» выбирается из двух мест. Проверяется отсутствие файла, а не
    // отсутствие строки в реестре: маршрут объявляет `app`, а не константа.
    expect(existsSync(join(PROJECT_ROOT, 'app', 'workspaces.tsx'))).toBe(false);
  });
});

/*
 * Сборка адреса папки (ROUTE_BUILD).
 *
 * Наружу уходит готовый аргумент `router.push`: шаблон пути и параметры. Имя
 * остаётся сырым — кодирует маршрутизатор, и второго кодировщика нет.
 */
describe('сборка адреса папки (ROUTE_BUILD)', () => {
  it('идентификатор, имя и вид дают шаблон пути и параметры', () => {
    expect(folderNotesTarget({ id: FOLDER, name: 'Дача', kind: 'SHARED' })).toEqual({
      pathname: FOLDER_NOTES_ROUTE,
      params: { workspaceId: FOLDER, name: 'Дача', kind: 'SHARED' },
    });
  });

  it('имя не кодируется заранее: процент остаётся делом маршрутизатора', () => {
    const target = folderNotesTarget({ id: FOLDER, name: 'Дача и офис' });

    // Предварительное кодирование в билдере дало бы `%25` после кодирования
    // маршрутизатором, то есть `%D0%94...` в адресной строке вместо имени.
    expect(target.params.name).toBe('Дача и офис');
    expect(target.params.name).not.toContain('%');
  });

  it('без подсказок в параметрах только идентификатор', () => {
    expect(folderNotesTarget({ id: FOLDER }).params).toEqual({ workspaceId: FOLDER });
    expect(folderNotesTarget({ id: FOLDER, name: null, kind: null }).params).toEqual({
      workspaceId: FOLDER,
    });
    expect(folderNotesTarget({ id: FOLDER, name: '' }).params).toEqual({ workspaceId: FOLDER });
  });

  it('шаблон пути разворачивается в путь, который разбирается обратно', () => {
    const target = folderNotesTarget({ id: FOLDER, name: 'Дача' });
    const concrete = target.pathname.replace('[workspaceId]', target.params.workspaceId);

    expect(folderIdFromPath(concrete)).toBe(FOLDER);
  });
});

/*
 * Форма идентификатора (AC: Ulid из контракта).
 */
describe('форма идентификатора папки', () => {
  it('принимается Ulid из 26 символов Crockford base32', () => {
    expect(isFolderId(FOLDER)).toBe(true);
    expect(isFolderId('01J8E8SHARED0000000000000Z')).toBe(true);
    // Строчные буквы — тот же идентификатор: контракт не требует регистра.
    expect(isFolderId(FOLDER.toLowerCase())).toBe(true);
  });

  it('короткое, длинное и не-алфавитное значение не принимается', () => {
    for (const value of [
      'notes',
      'workspace',
      '01J8E8SHARED0000000000000', // 25
      '01J8E8SHARED000000000000011', // 27
      '01J8E8SHARED0000000000000I', // I нет в Crockford
      '01J8E8SHARED0000000000000L', // L нет в Crockford
      '01J8E8SHARED0000000000000O', // O нет в Crockford
      '01J8E8SHARED0000000000000U', // U нет в Crockford
      '01J8E8SHARED-0000000000001',
      '',
    ]) {
      expect(isFolderId(value), value).toBe(false);
    }
  });
});

/*
 * Разбор пути на идентификатор папки (ROUTE_PARSE).
 */
describe('разбор пути на идентификатор папки (ROUTE_PARSE)', () => {
  it('папка читается и из `/workspace/<id>/notes`, и из настроек области', () => {
    expect(folderIdFromPath(`/workspace/${FOLDER}/notes`)).toBe(FOLDER);
    expect(folderIdFromPath(`/workspace/${FOLDER}`)).toBe(FOLDER);
  });

  it('пустой идентификатор — `null`, а не «папка с именем notes»', () => {
    for (const pathname of ['/workspace//notes', '/workspace/', '/workspace']) {
      expect(folderIdFromPath(pathname), pathname).toBeNull();
    }
  });

  it('не-идентификатор в сегменте пути — `null`: `/workspace/notes` не папка', () => {
    for (const pathname of [
      '/workspace/notes',
      '/workspace/notes/notes',
      `/workspace/${FOLDER.slice(0, 20)}/notes`,
    ]) {
      expect(folderIdFromPath(pathname), pathname).toBeNull();
    }
  });

  it('лишний сегмент — не папка: `/workspace/<id>/notes/extra` ею не становится', () => {
    for (const pathname of [`/workspace/${FOLDER}/notes/extra`, `/workspace/${FOLDER}/details`]) {
      expect(folderIdFromPath(pathname), pathname).toBeNull();
    }
  });

  it('непапочные маршруты папки не дают', () => {
    for (const pathname of [
      ROUTES.notes,
      ROUTES.trash,
      ROUTES.workspaces,
      `/note/${FOLDER}`,
      '/workspace-notes',
    ]) {
      expect(folderIdFromPath(pathname), pathname).toBeNull();
    }
  });

  it('строка запроса и якорь не сегменты: `?name=` не мешает разбору', () => {
    expect(folderIdFromPath(`/workspace/${FOLDER}/notes?name=Дача`)).toBe(FOLDER);
    expect(folderIdFromPath(`/workspace/${FOLDER}/notes#top`)).toBe(FOLDER);
    expect(routePathname(`${ROUTES.trash}?from=note`)).toBe(ROUTES.trash);
    expect(routePathname(ROUTES.notes)).toBe(ROUTES.notes);
  });

  it('хвостовой слеш — тот же маршрут, а не другой экран', () => {
    // Без нормализации `/trash/` перестал бы быть корзиной и получил бы «+».
    expect(routePathname('/trash/')).toBe(ROUTES.trash);
    expect(routePathname('//workspace/')).toBe('//workspace');
    expect(folderIdFromPath(`/workspace/${FOLDER}/notes/`)).toBe(FOLDER);
    expect(folderIdFromPath(`/workspace/${FOLDER}/`)).toBe(FOLDER);
    expect(isFolderNotesPath(`/workspace/${FOLDER}/notes/`)).toBe(true);
  });
});

describe('экран заметок папки', () => {
  it('только `/workspace/<id>/notes` считается папочным экраном заметок', () => {
    expect(isFolderNotesPath(`/workspace/${FOLDER}/notes`)).toBe(true);
    expect(isFolderNotesPath(`/workspace/${FOLDER}/notes?name=Дача`)).toBe(true);
  });

  it('настройки области, лишний сегмент и чужие маршруты — не он', () => {
    for (const pathname of [
      `/workspace/${FOLDER}`,
      `/workspace/${FOLDER}/details`,
      '/workspace/notes',
      ROUTES.notes,
      ROUTES.trash,
      ROUTES.workspaces,
      `/note/${FOLDER}`,
    ]) {
      expect(isFolderNotesPath(pathname), pathname).toBe(false);
    }
  });
});

/*
 * Литералы маршрутов не расползаются (AC5).
 *
 * Проверяются места навигации в `src` и `app`: адрес там берётся из реестра —
 * идентификатором, а не литералом в кавычках или в шаблоне. Исключение одно —
 * сам реестр: это и есть место, где строки объявлены.
 */
describe('литералы маршрутов в навигации не появляются (AC5)', () => {
  it('страж ловит литерал в кавычках, в шаблоне и в поле `pathname`', () => {
    // Самопроверка стража: обещание «падает на литерале» обязано падать на
    // каждом виде литерала, иначе зелёный тест ничего не значит.
    const samples = [
      "router.push('/trash');",
      '  router.replace(`/workspaces`);',
      "router.push({ pathname: '/note/[noteId]', params: { noteId } });",
      '  pathname: `/workspace/${id}/notes`,',
    ];

    for (const sample of samples) {
      expect(
        NAVIGATION_LITERAL.some((pattern) => pattern.test(sample)),
        sample,
      ).toBe(true);
    }
  });

  it('адрес из реестра, параметры и объявление типа литералом не считаются', () => {
    const samples = [
      'router.push(ROUTES.trash);',
      'router.push(inTrash ? ROUTES.notes : ROUTES.trash);',
      'router.push({ pathname: FOLDER_NOTES_ROUTE, params: { workspaceId } });',
      "router.push(folderNotesTarget({ id, kind: 'SHARED' }));",
      'readonly pathname: string;',
    ];

    for (const sample of samples) {
      expect(
        NAVIGATION_LITERAL.some((pattern) => pattern.test(sample)),
        sample,
      ).toBe(false);
    }
  });

  it('ни один переход не пишет адрес литералом', () => {
    const sources = [
      ...collectSources(join(PROJECT_ROOT, 'src')),
      ...collectSources(join(PROJECT_ROOT, 'app')),
    ].filter((path) => relativeToRoot(path) !== ROUTES_MODULE);

    const offenders: string[] = [];

    for (const path of sources) {
      const code = stripComments(readFileSync(path, 'utf8'));

      for (const pattern of NAVIGATION_LITERAL) {
        if (pattern.test(code)) offenders.push(relativeToRoot(path));
      }
    }

    expect(offenders).toEqual([]);
  });

  it('страж не вакуумен: места навигации существуют и реестр их покрывает', () => {
    const host = stripComments(
      readFileSync(join(PROJECT_ROOT, 'app/providers/AppTabBarHost.tsx'), 'utf8'),
    );

    expect(host).toContain('router.push(ROUTES.workspaces)');
    expect(host).toContain('router.push(inTrash ? ROUTES.notes : ROUTES.trash)');

    // Навигация есть не в одном файле, иначе страж ничего не проверял бы.
    const navigationSites = [
      ...collectSources(join(PROJECT_ROOT, 'src')),
      ...collectSources(join(PROJECT_ROOT, 'app')),
    ].filter((path) => stripComments(readFileSync(path, 'utf8')).includes('router.push('));

    expect(navigationSites.length).toBeGreaterThan(3);
  });
});

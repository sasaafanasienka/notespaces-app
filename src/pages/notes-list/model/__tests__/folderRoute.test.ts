/**
 * Скоуп из маршрута (E8-S7; AD-24, AD-36, AD-41).
 *
 * Рендерера в закреплённом стеке нет, поэтому «какая папка читается», «что
 * подписано в шапке», «где создаётся заметка» и «какой статус у экрана»
 * доказываются на входах и выходах чистых функций: матрица I/O из спеки
 * проходит по этим тестам, а не по обещанию разметки.
 */

import { describe, expect, it } from 'vitest';

import {
  FOLDER_NAME_MAX_LENGTH,
  folderFromRouteParams,
  folderKindFromDirectory,
  isNotesFolderPath,
  resolveBarFolderId,
  resolveCreateFolderAvailability,
  resolveCreateFolderId,
  resolveFolderState,
  resolveNotesScopeId,
  resolveNotesWorkspaceStatus,
  resolveScreenFolderState,
  routeParamValue,
  showsCreateAction,
  workspaceIdFromPath,
} from '../folderRoute';

const PERSONAL = '01JPERSONAL000000000000001';
const SHARED = '01JSHAREDA0000000000000001';
const NOTES_PATH = `/workspace/${SHARED}/notes`;

describe('параметр маршрута (AD-25)', () => {
  it('одиночное значение возвращается как есть', () => {
    expect(routeParamValue('Дача')).toBe('Дача');
  });

  it('одинаковые значения массива — не конфликт', () => {
    expect(routeParamValue(['Дача', 'Дача'])).toBe('Дача');
  });

  it('разные значения — конфликт: «первый победил» был бы произволом', () => {
    expect(routeParamValue(['Дача', 'Офис'])).toBeNull();
    // Подделанная ссылка `?name=A&name=B`: какое из значений настоящее — неизвестно.
    expect(routeParamValue(['A', 'B', 'C'])).toBeNull();
  });

  it('пустая строка и отсутствие параметра — одно состояние: значения нет', () => {
    expect(routeParamValue(undefined)).toBeNull();
    expect(routeParamValue('')).toBeNull();
    expect(routeParamValue([])).toBeNull();
  });
});

describe('путь → идентификатор папки (AC1, AC2)', () => {
  it('берётся динамический сегмент `/workspace/<id>…`', () => {
    expect(workspaceIdFromPath(NOTES_PATH)).toBe(SHARED);
    expect(workspaceIdFromPath(`/workspace/${SHARED}`)).toBe(SHARED);
  });

  it('непапочные пути и пустой сегмент — `null`', () => {
    for (const pathname of ['/', '/trash', '/workspaces', `/note/${SHARED}`, '/workspace/', '/workspace//notes']) {
      expect(workspaceIdFromPath(pathname), pathname).toBeNull();
    }
  });
});

describe('папка маршрута из пути и параметров (AC1–AC3)', () => {
  it('идентификатор — из пути, имя и вид — из параметров', () => {
    expect(
      folderFromRouteParams({
        pathname: NOTES_PATH,
        name: 'Дача',
        kind: 'SHARED',
      }),
    ).toEqual({ id: SHARED, name: 'Дача', kind: 'SHARED' });
  });

  it('имя приходит массивом: повторный push с тем же именем — не конфликт', () => {
    expect(folderFromRouteParams({ pathname: NOTES_PATH, name: ['Дача', 'Дача'] })?.name).toBe(
      'Дача',
    );
  });

  it('конфликт имени в ссылке не выбирает папку наугад: имени нет', () => {
    expect(
      folderFromRouteParams({ pathname: NOTES_PATH, name: ['Дача', 'Офис'] })?.name,
    ).toBeNull();
  });

  it('имя обрезается по краям и по длине: параметр — не доверенный текст', () => {
    expect(folderFromRouteParams({ pathname: NOTES_PATH, name: '  Дача  ' })?.name).toBe('Дача');

    const long = 'Я'.repeat(FOLDER_NAME_MAX_LENGTH + 25);
    const name = folderFromRouteParams({ pathname: NOTES_PATH, name: long })?.name;

    expect(name).toHaveLength(FOLDER_NAME_MAX_LENGTH);
  });

  it('пустое или пробельное имя — не имя', () => {
    expect(folderFromRouteParams({ pathname: NOTES_PATH })?.name).toBeNull();
    expect(folderFromRouteParams({ pathname: NOTES_PATH, name: '   ' })?.name).toBeNull();
  });

  it('вид принимается только из значений контракта', () => {
    expect(folderFromRouteParams({ pathname: NOTES_PATH, kind: 'personal' })?.kind).toBe(
      'PERSONAL',
    );
    expect(folderFromRouteParams({ pathname: NOTES_PATH, kind: 'SHARED' })?.kind).toBe('SHARED');
    expect(folderFromRouteParams({ pathname: NOTES_PATH, kind: 'OWNER' })?.kind).toBeNull();
  });

  it('непапочный путь папки не даёт', () => {
    expect(folderFromRouteParams({ pathname: '/', name: 'Дача' })).toBeNull();
    expect(folderFromRouteParams({ pathname: '/trash', name: 'Дача' })).toBeNull();
  });
});

describe('скоуп списка заметок (AC1, AC2, AC4)', () => {
  it('HOME: `/` читает личную папку из проекции', () => {
    expect(
      resolveNotesScopeId({
        folderId: null,
        personalWorkspaceId: PERSONAL,
        mode: 'list',
      }),
    ).toBe(PERSONAL);
  });

  it('FOLDER: маршрут папки важнее личной', () => {
    expect(
      resolveNotesScopeId({
        folderId: SHARED,
        personalWorkspaceId: PERSONAL,
        mode: 'list',
      }),
    ).toBe(SHARED);
  });

  it('CREATE_IN_TRASH: корзина не читает папку, даже если её передали', () => {
    expect(
      resolveNotesScopeId({
        folderId: SHARED,
        personalWorkspaceId: PERSONAL,
        mode: 'trash',
      }),
    ).toBeNull();
  });

  it('папка не определена — `null`, а не «первая из списка»', () => {
    expect(
      resolveNotesScopeId({ folderId: null, personalWorkspaceId: null, mode: 'list' }),
    ).toBeNull();
  });
});

describe('статус экрана (AC1, AC4)', () => {
  it('папка задана: экран `ready`, даже когда проекция не резолвит личную', () => {
    for (const status of ['missing', 'error', 'resolving'] as const) {
      expect(resolveNotesWorkspaceStatus({ folderId: SHARED, status })).toBe('ready');
    }
  });

  it('`/` пропускает статус проекции как есть', () => {
    for (const status of ['resolving', 'ready', 'missing', 'error'] as const) {
      expect(resolveNotesWorkspaceStatus({ folderId: null, status })).toBe(status);
    }
  });
});

describe('папка нижнего бара (AC4–AC6)', () => {
  it('FOLDER: экран заметок папки — её папка', () => {
    expect(
      resolveBarFolderId({ pathname: NOTES_PATH, personalWorkspaceId: PERSONAL }),
    ).toBe(SHARED);
  });

  it('экран настроек — тот же маршрут папки (меню открывает его настройки)', () => {
    expect(
      resolveBarFolderId({ pathname: `/workspace/${SHARED}`, personalWorkspaceId: PERSONAL }),
    ).toBe(SHARED);
  });

  it('HOME: `/` — личная папка', () => {
    expect(resolveBarFolderId({ pathname: '/', personalWorkspaceId: PERSONAL })).toBe(PERSONAL);
  });

  it('вне папки настроек области нет', () => {
    for (const pathname of ['/trash', '/workspaces', `/note/${SHARED}`]) {
      expect(
        resolveBarFolderId({ pathname, personalWorkspaceId: PERSONAL }),
        pathname,
      ).toBeNull();
    }
  });

  it('личная папка неизвестна — настроек нет и на `/`', () => {
    expect(resolveBarFolderId({ pathname: '/', personalWorkspaceId: null })).toBeNull();
  });
});

describe('папка создания заметки (AC4, AC5)', () => {
  it('CREATE_IN_FOLDER: «+» создаёт заметку в папке экрана заметок', () => {
    expect(
      resolveCreateFolderId({ pathname: NOTES_PATH, personalWorkspaceId: PERSONAL }),
    ).toBe(SHARED);
  });

  it('настройки области папкой создания не считаются: там возможен `DELETING`', () => {
    expect(
      resolveCreateFolderId({ pathname: `/workspace/${SHARED}`, personalWorkspaceId: PERSONAL }),
    ).toBe(PERSONAL);
  });

  it('вне папки создание идёт в личную — кнопка не мертвеет', () => {
    for (const pathname of ['/workspaces', `/note/${SHARED}`, `/note/${SHARED}/schedule`, '/invite']) {
      expect(
        resolveCreateFolderId({ pathname, personalWorkspaceId: PERSONAL }),
        pathname,
      ).toBe(PERSONAL);
    }
  });

  it('личная папка не найдена — создавать некуда', () => {
    expect(
      resolveCreateFolderId({ pathname: '/workspaces', personalWorkspaceId: null }),
    ).toBeNull();
  });

  it('CREATE_IN_TRASH: на `/trash` создания нет вовсе', () => {
    expect(showsCreateAction('/trash')).toBe(false);
  });

  it('на остальных экранах создание показывается', () => {
    for (const pathname of ['/', '/workspaces', NOTES_PATH, `/workspace/${SHARED}`, `/note/${SHARED}`]) {
      expect(showsCreateAction(pathname), pathname).toBe(true);
    }
  });
});

describe('RESTART: папка не «вспоминается» (AC6)', () => {
  it('результат зависит только от входа: разные входы — разные папки', () => {
    const fromFolder = resolveNotesScopeId({
      folderId: SHARED,
      personalWorkspaceId: PERSONAL,
      mode: 'list',
    });
    const fromHome = resolveNotesScopeId({
      folderId: null,
      personalWorkspaceId: PERSONAL,
      mode: 'list',
    });

    // Различие есть: функция не возвращает всегда одно и то же.
    expect(fromFolder).toBe(SHARED);
    expect(fromHome).toBe(PERSONAL);
    expect(fromFolder).not.toBe(fromHome);
  });

  it('память отсутствует: повторный вызов с прежним входом даёт прежний ответ', () => {
    const home = () =>
      resolveNotesScopeId({ folderId: null, personalWorkspaceId: PERSONAL, mode: 'list' });

    // Новый «процесс» на `/` снова читает личную папку, хотя до этого заходили
    // в общую: у чистой функции нет состояния, которое пережило бы рестарт.
    expect(home()).toBe(PERSONAL);
    expect(
      resolveNotesScopeId({ folderId: SHARED, personalWorkspaceId: PERSONAL, mode: 'list' }),
    ).toBe(SHARED);
    expect(home()).toBe(PERSONAL);
  });
});

/*
 * Состояние папки по справочнику (AC1, AC2; AD-24, AD-36, AD-38).
 *
 * Матрица I/O проходит по этим тестам: `ready` — обычный список, `gone` — явный
 * терминальный цикл папки, `unknown` — справочник пуст, строки нет или цикл
 * незнаком. «Папки нет» по кешу — это ложь о данных, которые пользователь ещё
 * может прочитать, поэтому приговора по отсутствию строки нет.
 */
describe('состояние папки по справочнику (AC1, AC2)', () => {
  const directoryEntry = (lifecycle: string) => ({
    name: 'Дача',
    kind: 'SHARED',
    lifecycle,
  });

  it('READY в справочнике — `ready`: читать и писать можно', () => {
    expect(
      resolveFolderState({ directoryEntry: directoryEntry('READY'), directoryRead: true }),
    ).toBe('ready');
  });

  it('цикл нормализуется: ` ready ` с пробелами и в нижнем регистре — не удаление', () => {
    for (const lifecycle of [' ready ', 'Ready', '\tREADY\n']) {
      expect(
        resolveFolderState({ directoryEntry: directoryEntry(lifecycle), directoryRead: true }),
        lifecycle,
      ).toBe('ready');
    }
  });

  it('терминальные циклы — `gone`: папка уже не работает по контракту', () => {
    for (const lifecycle of ['DELETING', 'PURGING', 'TOMBSTONED', ' tombstoned ']) {
      expect(
        resolveFolderState({ directoryEntry: directoryEntry(lifecycle), directoryRead: true }),
        lifecycle,
      ).toBe('gone');
    }
  });

  it('незнакомый цикл — `unknown`: незнание не выдаётся за «папки нет» (AD-38)', () => {
    for (const lifecycle of ['', 'PURGED', 'removed', 'ARCHIVED']) {
      expect(
        resolveFolderState({ directoryEntry: directoryEntry(lifecycle), directoryRead: true }),
        lifecycle,
      ).toBe('unknown');
    }
  });

  it('пустой справочник — `unknown`, а не «папки нет»: холодный старт офлайн', () => {
    // Справочник не прочитан вовсе — судить нечем, даже если запись «пришла».
    expect(
      resolveFolderState({ directoryEntry: null, directoryRead: false }),
    ).toBe('unknown');
    expect(
      resolveFolderState({ directoryEntry: undefined, directoryRead: false }),
    ).toBe('unknown');
    expect(
      resolveFolderState({ directoryEntry: directoryEntry('READY'), directoryRead: false }),
    ).toBe('unknown');
    expect(
      resolveFolderState({ directoryEntry: directoryEntry('TOMBSTONED'), directoryRead: false }),
    ).toBe('unknown');
  });

  it('строки нет в справочнике — `unknown`: справочник кеш, строка могла не приехать', () => {
    // Порченая ссылка и ещё не скачанная папка выглядят одинаково, и приговора
    // «удалена» ни одна из них не заслуживает.
    for (const entry of [null, undefined]) {
      expect(resolveFolderState({ directoryEntry: entry, directoryRead: true })).toBe('unknown');
    }
  });

  it('не зависит от имени и вида: решает только цикл', () => {
    // Запись справочника целиком (имя + вид + цикл) — тот же вход: имя пустое, а
    // вид «личный», но состояние решает цикл.
    const entry = { name: '', kind: 'PERSONAL', lifecycle: 'READY' };

    expect(resolveFolderState({ directoryEntry: entry, directoryRead: true })).toBe('ready');
  });
});

/*
 * Правило экрана: «режим + папка + карта → состояние» (AC1, AC2).
 *
 * Проверяется отдельно, потому что именно это правило зовёт страница: подмена
 * «пустая карта» на «карта прочитана» здесь падает, а не проходит молча.
 */
describe('состояние папки для экрана (AC1, AC2)', () => {
  const folders = new Map([['ws-b', { lifecycle: 'TOMBSTONED' }]]);

  it('корзина папку не читает — `unknown` при любой карте', () => {
    for (const directoryRead of [true, false]) {
      expect(
        resolveScreenFolderState({
          mode: 'trash',
          folderId: 'ws-b',
          folders,
          directoryRead,
        }),
      ).toBe('unknown');
    }
  });

  it('пустая карта на `/` — `unknown`, а не «папка удалена»: холодный старт', () => {
    expect(
      resolveScreenFolderState({
        mode: 'list',
        folderId: PERSONAL,
        folders: new Map(),
        directoryRead: false,
      }),
    ).toBe('unknown');
  });

  it('нет идентификатора папки — `unknown`: судить не о чем', () => {
    expect(
      resolveScreenFolderState({ mode: 'list', folderId: null, folders, directoryRead: true }),
    ).toBe('unknown');
  });

  it('TOMBSTONED в карте — `gone`', () => {
    expect(
      resolveScreenFolderState({
        mode: 'list',
        folderId: 'ws-b',
        folders,
        directoryRead: true,
      }),
    ).toBe('gone');
  });

  it('READY в карте — `ready`', () => {
    expect(
      resolveScreenFolderState({
        mode: 'list',
        folderId: 'ws-a',
        folders: new Map([['ws-a', { lifecycle: 'READY' }]]),
        directoryRead: true,
      }),
    ).toBe('ready');
  });
});

/*
 * Правило бара: «маршрут + личная папка + карта → можно ли создавать» (AC4, AC5).
 */
describe('доступность создания заметки (AC4, AC5)', () => {
  const folders = new Map([
    ['ws-dying', { lifecycle: 'DELETING' }],
    [PERSONAL, { lifecycle: 'READY' }],
  ]);

  it('на экране заметок живой папки создание доступно', () => {
    const view = resolveCreateFolderAvailability({
      pathname: NOTES_PATH,
      personalWorkspaceId: PERSONAL,
      folders: new Map([[SHARED, { lifecycle: 'READY' }]]),
    });

    expect(view.folderId).toBe(SHARED);
    expect(view.folderState).toBe('ready');
    expect(view.canCreate).toBe(true);
  });

  it('на экране заметок удаляемой папки создания нет', () => {
    const view = resolveCreateFolderAvailability({
      pathname: `/workspace/ws-dying/notes`,
      personalWorkspaceId: PERSONAL,
      folders,
    });

    expect(view.folderId).toBe('ws-dying');
    expect(view.folderState).toBe('gone');
    expect(view.canCreate).toBe(false);
  });

  it('неприехавшая строка создание не блокирует: `unknown` — не приговор', () => {
    const view = resolveCreateFolderAvailability({
      pathname: NOTES_PATH,
      personalWorkspaceId: PERSONAL,
      folders,
    });

    expect(view.folderId).toBe(SHARED);
    expect(view.folderState).toBe('unknown');
    expect(view.canCreate).toBe(true);
  });

  it('настройки области создают в личную папку, а не в папку маршрута', () => {
    const view = resolveCreateFolderAvailability({
      pathname: `/workspace/ws-dying`,
      personalWorkspaceId: PERSONAL,
      folders,
    });

    expect(view.folderId).toBe(PERSONAL);
    expect(view.folderState).toBe('ready');
    expect(view.canCreate).toBe(true);
  });

  it('в корзине создания нет вовсе', () => {
    const view = resolveCreateFolderAvailability({
      pathname: '/trash',
      personalWorkspaceId: PERSONAL,
      folders,
    });

    expect(view.canCreate).toBe(false);
  });

  it('личная папка не найдена — создавать некуда', () => {
    const view = resolveCreateFolderAvailability({
      pathname: '/workspaces',
      personalWorkspaceId: null,
      folders,
    });

    expect(view.folderId).toBeNull();
    expect(view.canCreate).toBe(false);
  });
});

describe('вид папки из справочника (AC3, AD-38)', () => {
  it('принимаются только значения контракта', () => {
    expect(folderKindFromDirectory('PERSONAL')).toBe('PERSONAL');
    expect(folderKindFromDirectory(' shared ')).toBe('SHARED');
  });

  it('неизвестное значение — «вида не знаем», а не догадка', () => {
    for (const kind of ['OWNER', '', null, undefined]) {
      expect(folderKindFromDirectory(kind), String(kind)).toBeNull();
    }
  });
});

describe('путь экрана заметок папки (AC4, AC5)', () => {
  it('`/workspace/<id>/notes` — папочный путь', () => {
    expect(isNotesFolderPath(NOTES_PATH)).toBe(true);
  });

  it('настройки области и чужие маршруты — не он', () => {
    for (const pathname of [
      '/',
      '/trash',
      '/workspaces',
      `/workspace/${SHARED}`,
      `/workspace/${SHARED}/notes/`,
      `/note/${SHARED}`,
    ]) {
      expect(isNotesFolderPath(pathname), pathname).toBe(false);
    }
  });

  it('пустой идентификатор и лишний сегмент — не папка', () => {
    for (const pathname of [
      '/workspace//notes',
      `/workspace/${SHARED}/notes/extra`,
      '/workspace/notes',
    ]) {
      expect(isNotesFolderPath(pathname), pathname).toBe(false);
    }
  });
});

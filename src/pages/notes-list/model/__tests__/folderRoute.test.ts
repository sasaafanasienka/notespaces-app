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
  resolveBarFolderId,
  resolveCreateFolderId,
  resolveNotesScopeId,
  resolveNotesWorkspaceStatus,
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

/**
 * Скоуп экрана — из маршрута, а не из процесса (AD-24, AD-36, AD-41).
 *
 * Папка — место, в которое зашли, а не «активная область»: `/` читает личную
 * папку, `/workspace/<id>/notes` — ту, что назвал путь, корзина не читает папку
 * вовсе. Модуль держит ровно этот перевод — «путь и параметры → папка», — чтобы
 * правило проверялось без рендера: рендерера в закреплённом стеке нет.
 *
 * Откуда берётся подпись папки. Источник — справочник папок в SQLite
 * (`workspaces`, миграция v8), который читает `useWorkspaceDirectory`;
 * параметры маршрута (`?name=`, `?kind=`) — запасной вариант для холодного
 * перехода из списка областей и ссылки. Сети для подписи не нужно (AD-36),
 * поэтому и здесь нет ни одного обращения к `GET /workspaces`.
 *
 * Почему здесь нет хуков и состояния: выбор папки негде хранить. Модульная
 * переменная «переживала» бы перезапуск процесса и делала `/` не личной папкой,
 * а последней выбранной (AD-24, AD-41).
 */

import type { PersonalWorkspaceStatus } from '@/entities/workspace';

/** Режим того же экрана: обычный список или корзина (E6-S8, AC6). */
export type NotesScopeMode = 'list' | 'trash';

/**
 * Предел длины подписи папки.
 *
 * То же число, что `WORKSPACE_NAME_MAX_LENGTH` у имени области: подпись — это и
 * есть имя области, и обрезать его иначе, чем принимает сервер, значило бы
 * показывать разное. Своя константа, а не импорт значения из
 * `entities/workspace`: публичный API среза тянет `react-native`
 * (`deviceAppState`), а перевод маршрута обязан проверяться в тестах без RN.
 */
export const FOLDER_NAME_MAX_LENGTH = 120;

/** Вид папки — значения контракта, а не локальное переименование (AD-38). */
export type NotesFolderKind = 'PERSONAL' | 'SHARED';

/** Папка экрана: идентификатор из пути и подсказки для шапки. */
export interface NotesFolder {
  /** Идентификатор папки из пути: единственный вход чтения строк. */
  readonly id: string;
  /** Имя из параметра маршрута; `null` — параметра не было. */
  readonly name: string | null;
  /** Вид из параметра маршрута; `null` — параметра не было. */
  readonly kind: NotesFolderKind | null;
}

/**
 * Значение параметра маршрута.
 *
 * `expo-router` отдаёт `string | string[]`: повторный `push` с тем же именем
 * приходит массивом. Одинаковые значения — не конфликт, берётся любое; **разные**
 * (`?name=A&name=B`, подделанная ссылка) — конфликт: неизвестно, какое из них
 * настоящее, и «первый победил» был бы произволом (список читал бы одну папку, а
 * бар создавал в другой). Конфликт и пустое значение дают `null` — «параметра
 * нет» остаётся одним состоянием, а не тремя.
 */
export function routeParamValue(value: string | string[] | undefined): string | null {
  if (value === undefined) {
    return null;
  }

  const values = Array.isArray(value) ? value : [value];
  const [first] = values;

  if (first === undefined || first === '') {
    return null;
  }

  return values.every((entry) => entry === first) ? first : null;
}

/**
 * Имя папки из параметра маршрута (AD-39, AD-24).
 *
 * Параметр приходит из ссылки и не является доверенным текстом: пробелы по
 * краям не должны становиться частью подписи, пустое имя — не имя вовсе, а
 * слишком длинное обрезается до `FOLDER_NAME_MAX_LENGTH`, чтобы `?name=` не мог
 * раздуть шапку и бейдж.
 */
function folderNameFromParam(value: string | string[] | undefined): string | null {
  const raw = routeParamValue(value);
  const name = raw === null ? '' : raw.trim();

  if (name === '') {
    return null;
  }

  return name.length > FOLDER_NAME_MAX_LENGTH
    ? name.slice(0, FOLDER_NAME_MAX_LENGTH)
    : name;
}

/** Вид папки из параметра: только значения контракта, остальное — «не знаем». */
function folderKindFromParam(value: string | string[] | undefined): NotesFolderKind | null {
  const raw = routeParamValue(value)?.trim().toUpperCase();

  return raw === 'PERSONAL' || raw === 'SHARED' ? raw : null;
}

/**
 * Папка маршрута `/workspace/<id>/notes` из пути и параметров (AC1–AC3).
 *
 * Идентификатор берётся **только из пути**: динамический сегмент — часть
 * маршрута, а `?workspaceId=` в ссылке можно подделать, и два источника разошлись
 * бы. Имя и вид — из параметров, но лишь как подсказка: полное имя всё равно
 * приходит из справочника, а параметр нужен холодному переходу до его чтения.
 *
 * `null` — путь не папочный: страницу в этом случае не рендерим вовсе.
 */
export function folderFromRouteParams(input: {
  readonly pathname: string;
  readonly name?: string | string[];
  readonly kind?: string | string[];
}): NotesFolder | null {
  const id = workspaceIdFromPath(input.pathname);

  if (id === null) {
    return null;
  }

  return {
    id,
    name: folderNameFromParam(input.name),
    kind: folderKindFromParam(input.kind),
  };
}

/**
 * Идентификатор папки, который читает экран (AC1, AC2; AD-24).
 *
 * Правило ровно одно: папка маршрута, иначе личная папка из проекции, иначе
 * `null` — и тогда экран показывает существующее состояние
 * `notes-list-workspace-missing`, а не чужую папку. Корзина папку не читает
 * вовсе: она общая и приходит из `TOMBSTONED` всех папок (E6-S8, AC6).
 */
export function resolveNotesScopeId(input: {
  /** Идентификатор папки из маршрута; `null` — маршрут `/`. */
  readonly folderId: string | null;
  /** Личная папка из проекции (`usePersonalWorkspace`); `null` — ещё не найдена. */
  readonly personalWorkspaceId: string | null;
  readonly mode: NotesScopeMode;
}): string | null {
  if (input.mode === 'trash') {
    return null;
  }

  return input.folderId ?? input.personalWorkspaceId;
}

/**
 * Состояние резолва workspace для экрана (AC1, AC4).
 *
 * Папка маршрута известна по построению — `ready`, даже когда личная папка не
 * резолвится (`missing`/`error`/`resolving`). Корень `/` остаётся единственным
 * местом, где состояние проекции ещё показывается: там выбор папки и есть резолв
 * личной. Правило живёт здесь, а не в разметке: у экрана нет рендерера, поэтому
 * оно обязано проверяться на входах и выходах.
 */
export function resolveNotesWorkspaceStatus(input: {
  readonly folderId: string | null;
  readonly status: PersonalWorkspaceStatus;
}): PersonalWorkspaceStatus {
  return input.folderId === null ? input.status : 'ready';
}

/**
 * Папка, которую открывают «Настройки области» нижнего бара (AC4).
 *
 * `/workspace/<id>…` — папка этого маршрута (`/workspace/<id>` и
 * `/workspace/<id>/notes` одинаково), `/` — личная папка, остальное (`/trash`,
 * `/workspaces`, открытая заметка) — `null`: настроек области там нет, а бар не
 * помнит, где пользователь был до этого.
 */
export function resolveBarFolderId(input: {
  readonly pathname: string;
  readonly personalWorkspaceId: string | null;
}): string | null {
  const fromPath = workspaceIdFromPath(input.pathname);

  if (fromPath !== null) {
    return fromPath;
  }

  return input.pathname === '/' ? input.personalWorkspaceId : null;
}

/**
 * Папка, в которой нижний бар создаёт заметку (AC4, AC5).
 *
 * `/workspace/<id>/notes` — папка маршрута; настройки области (`/workspace/<id>`)
 * её не дают: настройки открываются и у `DELETING`/`TOMBSTONED`, а создавать там
 * нечего. На любом другом маршруте (список областей, открытая заметка, `/`) —
 * личная папка: «плюс» остаётся работающим, а не мёртвой кнопкой. В корзине
 * создания нет вовсе — это решает `showsCreateAction`.
 */
export function resolveCreateFolderId(input: {
  readonly pathname: string;
  readonly personalWorkspaceId: string | null;
}): string | null {
  return isNotesFolderPath(input.pathname)
    ? workspaceIdFromPath(input.pathname)
    : input.personalWorkspaceId;
}

/**
 * Показывать ли действие создания в баре (AC5).
 *
 * Корзина — единственный экран без создания: там читаются `TOMBSTONED` всех
 * папок, и заметка, созданная «в корзине», попала бы в папку, которой на этом
 * экране нет.
 */
export function showsCreateAction(pathname: string): boolean {
  return pathname !== '/trash';
}

/**
 * Идентификатор папки из пути `/workspace/<id>…`; `null` — путь не папочный.
 *
 * Путь разбирается здесь, а не угадывается по параметрам: `/workspace/<id>`
 * объявлен каталогом `app/workspace`, и второй способ понять, «где мы»,
 * разошёлся бы с файловой системой маршрутов. Идентификатор уже декодирован
 * маршрутизатором, поэтому `decodeURIComponent` не нужен.
 */
export function workspaceIdFromPath(pathname: string): string | null {
  const segments = pathname.split('/');

  if (segments[1] !== 'workspace') {
    return null;
  }

  const raw = segments[2];

  return raw === undefined || raw === '' ? null : raw;
}

/** Путь именно экрана заметок папки: `/workspace/<id>/notes`. */
function isNotesFolderPath(pathname: string): boolean {
  const segments = pathname.split('/');

  return segments.length === 4 && segments[1] === 'workspace' && segments[3] === 'notes';
}

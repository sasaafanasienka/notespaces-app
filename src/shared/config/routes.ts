/**
 * Реестр маршрутов приложения (AD-50).
 *
 * Зачем отдельный модуль. Строки путей (`/`, `/trash`, `/workspace/<id>/notes`)
 * и разбор пути на идентификатор папки были размазаны по нижнему бару, экрану
 * областей и переводу маршрута: переименование маршрута искали по всему `app`, а
 * два разбора пути давали два словаря. Теперь адрес собирается и разбирается
 * здесь одним способом — и наружу уходит не строка, а готовый объект для
 * `router.push`.
 *
 * Почему `shared/config`, а не `app`. Адрес папки зовёт и срез страницы (бар
 * получает его как данные), и маршрут; `app` нельзя импортировать из `pages` по
 * AD-50, поэтому единственное место, доступное всем, — `shared/config`.
 *
 * Чего здесь нет: React, базы и сети — включая типы `expo-router`. Модуль знает
 * только строки и форму объекта, поэтому проверяется в тестах без рендера.
 */

/**
 * Шаблон маршрута экрана заметок папки.
 *
 * Единственное место, где объявлен путь папки: `folderNotesTarget` подставляет
 * его в `pathname`, а параметры уходят объектом, чтобы их кодировал
 * маршрутизатор, а не второй кодировщик.
 */
export const FOLDER_NOTES_ROUTE = '/workspace/[workspaceId]/notes';

/** Шаблон маршрута настроек области: тот же путь папки без `/notes`. */
export const FOLDER_SETTINGS_ROUTE = '/workspace/[workspaceId]';

/** Шаблон маршрута открытой заметки: бар ведёт в редактор сразу после создания. */
export const NOTE_ROUTE = '/note/[noteId]';

/** Шаблон маршрута расписания заметки. */
export const NOTE_SCHEDULE_ROUTE = '/note/[noteId]/schedule';

/**
 * Адреса, на которые приложение ведёт и которые сравнивает.
 *
 * Только строки — без параметров: подстановка живёт в `folderNotesTarget`, чтобы
 * «как называется маршрут» отвечал один модуль.
 */
export const ROUTES = {
  /** Личная папка: она же корень списка заметок. */
  notes: '/',
  /** Корзина. Создания там нет: читаются `TOMBSTONED` всех папок (E6-S8, AC6). */
  trash: '/trash',
  /** Список областей. */
  workspaces: '/workspaces',
} as const;

/** Вид папки в параметрах маршрута — значения контракта (AD-38). */
export type FolderKindParam = 'PERSONAL' | 'SHARED';

/** Вход сборки адреса папки: идентификатор обязателен, подсказки — нет. */
export interface FolderNotesTargetInput {
  /** Идентификатор папки (Ulid из контракта). */
  readonly id: string;
  /** Подсказка имени для первого кадра; полное имя всё равно из справочника. */
  readonly name?: string | null;
  /** Подсказка вида папки: `PERSONAL`/`SHARED`, иного не бывает. */
  readonly kind?: FolderKindParam | null;
}

/**
 * Готовый аргумент `router.push` для экрана заметок папки.
 *
 * `pathname` — шаблон, `params` — значения. Имя уходит **сырым**: кодирует
 * маршрутизатор, и второе кодирование показало бы `%D0%94...` вместо имени.
 * Отсутствующая подсказка не попадает в параметры вовсе, а не пустой строкой:
 * пустое имя — не имя.
 */
export function folderNotesTarget(input: FolderNotesTargetInput): {
  readonly pathname: typeof FOLDER_NOTES_ROUTE;
  readonly params: {
    readonly workspaceId: string;
    readonly name?: string;
    readonly kind?: FolderKindParam;
  };
} {
  const name = input.name ?? null;
  const kind = input.kind ?? null;

  return {
    pathname: FOLDER_NOTES_ROUTE,
    params: {
      workspaceId: input.id,
      ...(name === null || name === '' ? {} : { name }),
      ...(kind === null ? {} : { kind }),
    },
  };
}

/**
 * Путь без строки запроса, якоря и хвостового слеша.
 *
 * Параметры — не сегменты маршрута, а хвостовой слеш — тот же экран:
 * `/trash/` обязан сравниться с `/trash`, иначе корзина с завершающим слешем
 * считалась бы папкой и получала «+».
 */
export function routePathname(pathname: string): string {
  const path = pathname.split('?')[0]?.split('#')[0] ?? '';

  if (path === '') {
    return '';
  }

  const withoutTrailingSlash = path.replace(/\/+$/, '');

  return withoutTrailingSlash === '' ? '/' : withoutTrailingSlash;
}

/**
 * Форма идентификатора папки: Ulid из контракта.
 *
 * 26 символов алфавита Crockford base32 (`I`, `L`, `O`, `U` не используются).
 * Проверка нужна разбору пути: `/workspace/notes` — это не «папка с именем
 * notes», а недособранный адрес, и принимать его за идентификатор значило бы
 * открыть экран несуществующей папки.
 */
const FOLDER_ID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/i;

/** Идентификатор папки ли это по форме контракта (Ulid). */
export function isFolderId(value: string): boolean {
  return FOLDER_ID_PATTERN.test(value);
}

/**
 * Идентификатор папки из пути `/workspace/<id>` или `/workspace/<id>/notes`.
 *
 * Разбирается здесь, а не угадывается по параметрам: каталог `app/workspace`
 * объявляет маршрут, и второй способ понять, «где мы», разошёлся бы с файловой
 * системой маршрутов. `null` — путь не папочный: `/`, корзина, список областей,
 * открытая заметка.
 *
 * Пустой сегмент (`/workspace//notes`) и лишний сегмент
 * (`/workspace/<id>/notes/extra`) дают `null`: первый иначе стал бы «папкой с
 * именем notes», второй — папкой, которой в маршрутах нет. Сегмент, не похожий
 * на Ulid (`/workspace/notes`), тоже даёт `null` — иначе опечатка в ссылке
 * открывала бы папку с идентификатором «notes».
 *
 * Идентификатор уже декодирован маршрутизатором, поэтому `decodeURIComponent`
 * здесь не нужен.
 */
export function folderIdFromPath(pathname: string): string | null {
  const segments = routePathname(pathname).split('/');

  if (segments[1] !== 'workspace') {
    return null;
  }

  const tail = segments.slice(3);

  if (tail.length > 1 || (tail.length === 1 && tail[0] !== 'notes')) {
    return null;
  }

  const raw = segments[2];

  return raw === undefined || !isFolderId(raw) ? null : raw;
}

/**
 * Путь именно экрана заметок папки: `/workspace/<id>/notes`.
 *
 * Отдельный предикат, потому что «где создаётся заметка в папку маршрута» —
 * вопрос не об идентификаторе, а о конкретном экране: настройки области дают тот
 * же идентификатор, но создавать там нечего (возможен
 * `DELETING`/`TOMBSTONED`).
 */
export function isFolderNotesPath(pathname: string): boolean {
  return folderIdFromPath(pathname) !== null && routePathname(pathname).split('/').length === 4;
}

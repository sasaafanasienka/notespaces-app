/**
 * Справочник папок на экране: чтение офлайн и запись свежего списка
 * (AD-24, AD-37, AD-41, AD-50).
 *
 * Зачем отдельный срез модели. Имя папки нужно **строке списка**, а не экрану
 * областей: корзина одна на устройство, её строки приходят из разных областей, и
 * подписывать их приходится по `workspace_id`. Читать ради этого `GET
 * /workspaces` из экрана корзины запрещено (AD-36: сеть — не условие показа
 * данных), поэтому источник — локальная таблица `workspaces` (миграция v8), а
 * этот модуль — единственная дверь к ней на слое сущностей.
 *
 * Почему в карте папка целиком, а не одно имя. Справочник пишет `name`, `kind` и
 * `lifecycle`, и решение «рисовать ли бейдж» зависит от жизненного цикла: имя
 * папки, которая уже удаляется или удалена, обещало бы `Restore` в папку, куда
 * вернуться нельзя. Поэтому наружу уходит запись целиком (имя + вид + цикл), а
 * не одна строка: спрашивать таблицу второй раз ради `lifecycle` значило бы
 * завести второе чтение того же справочника.
 *
 * Почему контроллер без React. Рендерера в закреплённом стеке нет, поэтому всё,
 * что можно проверить без него, живёт в контроллере: чтение справочника, сборка
 * карты папок и запись прочитанного списка областей. Хук — тонкая обвязка
 * `useSyncExternalStore`, как у снимка расписания
 * (`entities/schedule/model/useNoteSchedule.ts`).
 *
 * Чего здесь нет и почему:
 * - сети: проход проекции читает `GET /workspaces` сам (`shared/lib/sync`), а
 *   экран областей пишет справочник своим успешным чтением;
 * - второго кэша: карта папок — это и есть прочитанная таблица (AD-51);
 * - перевода строк: «контрактная папка → вход справочника» живёт в хранилище
 *   (`shared/lib/storage`, `toDirectoryInputs`), а экран областей отдаёт сюда
 *   контрактные строки, а не своё представление;
 * - прав, ролей и участников: справочник отвечает ровно на вопрос «как
 *   называется папка и можно ли в неё вернуться» (AD-11 не расширяется);
 * - собственного таймера очистки: удаление строк — дело wipe сессии (AD-37) и
 *   барьера авторизации (AD-32), а не чтения. Прунинг покинутых папок — дело
 *   прохода проекции: у него полный авторитетный список и гарды эпохи/прохода,
 *   поэтому экран только дописывает и не соревнуется с ним за удаление.
 */

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import type { Workspace } from '@/shared/api';
import {
  listWorkspaceDirectory,
  openAppDatabase,
  replaceWorkspaceDirectory,
  toDirectoryInputs,
  upsertWorkspaceDirectory,
  type SqlDriver,
  type WorkspaceDirectoryRecord,
} from '@/shared/lib/storage';

/** Папка справочника в том виде, в каком её видит решение о бейдже. */
export interface WorkspaceFolder {
  /** Имя области последним известным ответом сервера. */
  readonly name: string;
  /** `PERSONAL`/`SHARED` контракта; неизвестное значение доезжает как есть (AD-38). */
  readonly kind: string;
  /** `READY`/`DELETING`/`TOMBSTONED`; неизвестное значение — как есть (AD-38). */
  readonly lifecycle: string;
}

/** Папки по их идентификатору. */
export type WorkspaceFolders = ReadonlyMap<string, WorkspaceFolder>;

/** Что видит строка списка: карта папок. */
export interface WorkspaceDirectoryView {
  /** `workspaceId → папка`; папки, которой здесь нет, бейдж не получит. */
  readonly folders: WorkspaceFolders;
}

/**
 * Пустая карта: внутренняя константа, а не публичный синглтон.
 *
 * `Map` нельзя защитить `Object.freeze` (заморозка не мешает `set`), поэтому
 * наружу она не отдаётся вовсе: подписчик, поменявший карту, поменял бы
 * состояние движка в обход `refresh`.
 */
const NO_FOLDERS: WorkspaceFolders = new Map<string, WorkspaceFolder>();

/** Начальное представление; тоже внутреннее — наружу уходит только снимок. */
const EMPTY_VIEW: WorkspaceDirectoryView = { folders: NO_FOLDERS };

/** Карта папок из прочитанных строк справочника. */
export function toWorkspaceFolders(
  records: readonly WorkspaceDirectoryRecord[],
): WorkspaceFolders {
  const folders = new Map<string, WorkspaceFolder>();

  for (const record of records) {
    folders.set(record.id, {
      name: record.name,
      kind: record.kind,
      lifecycle: record.lifecycle,
    });
  }

  return folders;
}

/** Зависимости контроллера: ровно две подменяемые точки. */
export interface WorkspaceDirectoryControllerDeps {
  /** Читает весь справочник из локальной базы; сети не касается. */
  readonly read: () => Promise<readonly WorkspaceDirectoryRecord[]>;
  /**
   * Дописывает справочник авторитетным списком областей.
   *
   * `null` — «списка нет» (`loading`/`error`/`unsupported`): справочник не
   * трогается. Непустой список дописывается (`upsertMany`): удаление по разнице
   * списков принадлежит проходу проекции, у которого полный ответ и гарды
   * эпохи/прохода на месте. Пустой список — «папок не осталось»: единственный
   * случай, когда экран обязан вычистить справочник, и он это делает заменой.
   */
  readonly write: (workspaces: readonly Workspace[]) => Promise<void>;
}

/** Контроллер справочника; React не нужен. */
export interface WorkspaceDirectoryController {
  getView(): WorkspaceDirectoryView;
  subscribe(listener: () => void): () => void;
  /** Перечитывает справочник (после записи, роста версии проекции, входа). */
  refresh(): Promise<void>;
  /**
   * Дописывает прочитанный список областей и перечитывает карту папок.
   *
   * `null`/`undefined` — «данных нет»: список не читался, справочник не
   * трогается. `[]` — «папок не осталось»: справочник вычищается. Разница
   * значима: первое — не факт об областях, второе — факт.
   */
  remember(workspaces: readonly Workspace[] | null | undefined): Promise<void>;
  /**
   * Сбрасывает карту в памяти (смена пользователя, AD-37).
   *
   * Wipe чистит таблицу, но карта живёт в контроллере до размонтирования экрана:
   * без сброса она ещё какое-то время отдавала бы папки прошлого пользователя, и
   * новый личный id выглядел бы «папкой, которой нет». `reset` обнуляет карту
   * сразу и делает все недочитанные ответы старого поколения недействительными.
   */
  reset(): void;
  dispose(): void;
}

/**
 * Создаёт контроллер справочника.
 *
 * Контроллер не знает ни базы, ни страницы: он получает чтение и запись портами,
 * поэтому тест проверяет «две папки → две записи в карте» без рендера и без сети.
 *
 * Отказ записи не стирает прочитанную карту: справочник — кеш имён (AD-24), и
 * неудавшаяся запись означает «новое имя не сохранилось», а не «имён больше
 * нет». Отказ чтения так же не обнуляет карту — показывать «имени нет» вместо
 * уже прочитанного имени было бы ложью о локальных данных. Текста ошибки у
 * справочника нет намеренно: бейдж папки — не то место, где пользователю
 * говорят про диск, а решения о показе ошибки у потребителей не было.
 */
export function createWorkspaceDirectoryController(
  deps: WorkspaceDirectoryControllerDeps,
): WorkspaceDirectoryController {
  const listeners = new Set<() => void>();
  let records: readonly WorkspaceDirectoryRecord[] = [];
  let disposed = false;
  /**
   * Поколение чтений: растёт на каждый `refresh`.
   *
   * Чтения могут перекрыться (рост версии проекции и `remember` подряд), и без
   * счётчика более старое чтение, завершившись позже, перезаписало бы свежее имя
   * старым. Применяется только результат последнего запуска.
   */
  let generation = 0;

  let view: WorkspaceDirectoryView = EMPTY_VIEW;

  const emit = (): void => {
    view = { folders: toWorkspaceFolders(records) };

    for (const listener of listeners) {
      listener();
    }
  };

  const controller: WorkspaceDirectoryController = {
    getView(): WorkspaceDirectoryView {
      return view;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    async refresh(): Promise<void> {
      if (disposed) return;

      const seq = ++generation;

      try {
        const next = await deps.read();

        if (disposed || seq !== generation) return;

        records = next;
      } catch {
        // Отказ чтения оставляет карту как была: она — последнее, что справочник
        // действительно узнал, а не догадка о том, что папок нет.
        return;
      }

      emit();
    },

    async remember(workspaces: readonly Workspace[] | null | undefined): Promise<void> {
      // `null`/`undefined` — «данных нет», а не «папок нет»: стереть справочник
      // по непрочитанному списку значило бы потерять имена, которые сервер
      // подтверждал. Пустой массив до записи доходит: это авторитетный ответ.
      if (disposed || workspaces === null || workspaces === undefined) return;

      try {
        await deps.write(workspaces);
      } catch {
        // Справочник остаётся прежним: имена — кеш, а не истина.
        return;
      }

      await controller.refresh();
    },

    reset(): void {
      // Поколение растёт до очистки: чтение, начатое до смены пользователя, уже
      // не совпадёт с `generation` и не вернёт чужие папки обратно в карту.
      generation += 1;
      records = [];
      emit();
    },

    dispose(): void {
      disposed = true;
      listeners.clear();
    },
  };

  return controller;
}

/**
 * Сборка контроллера с настоящими точками чтения и записи.
 *
 * Отдельная функция, потому что проводку «карта папок из таблицы, запись —
 * дописывание авторитетного списка» нужно проверять без рендерера: хук и тест
 * зовут одну сборку, а не её копию.
 */
export function createAppWorkspaceDirectoryController(input: {
  readonly openDatabase?: () => Promise<{ readonly driver: SqlDriver }>;
} = {}): WorkspaceDirectoryController {
  const openDatabase = input.openDatabase ?? openAppDatabase;

  return createWorkspaceDirectoryController({
    read: async () => {
      const db = await openDatabase();

      return listWorkspaceDirectory(db.driver);
    },
    write: async (workspaces) => {
      const db = await openDatabase();
      // Метку сверки ставит вызывающий: часов у хранилища нет, а у одного
      // снятого списка обязана быть одна метка на все строки.
      const inputs = toDirectoryInputs(workspaces, new Date().toISOString());

      // Непустой список только дописывается: прунинг по разнице списков —
      // дело прохода проекции, а второй удаляющий писатель гонялся бы с ним за
      // одни и те же строки. Пустой список — «папок не осталось», и это
      // единственный случай, когда экран обязан вычистить справочник.
      if (inputs.length === 0) {
        await replaceWorkspaceDirectory(db.driver, inputs);

        return;
      }

      await upsertWorkspaceDirectory(db.driver, inputs);
    },
  });
}

/** Параметры хука. */
export interface UseWorkspaceDirectoryOptions {
  /**
   * Версия локальной проекции: рост перезапускает чтение.
   *
   * Тот же приём, что у `useNotesList`: массив зависимостей эффекта React
   * Compiler сохраняет как написан, а ключи `useMemo` выводит из значения.
   */
  readonly revision?: number;
  /**
   * Нужно ли читать справочник на этом экране.
   *
   * Папки нужны корзине; корень списка заметок живёт без них и не должен платить
   * запросом на каждый рост версии проекции. `false` — карта остаётся пустой,
   * бейджа папки нет.
   */
  readonly enabled?: boolean;
  /**
   * Поколение сессии (`SessionView.epoch`), как у проекции (AD-37).
   *
   * Явный выход и новый вход поднимают epoch: справочник чужого пользователя уже
   * стёрт wipe'ом, и карта в памяти обязана обнулиться вместе с ним — иначе новый
   * личный id отсутствует в старой карте, и экран решает, что папки нет.
   *
   * Сравнивается значение, а не факт вызова эффекта: на монтировании сбрасывать
   * нечего, и лишнее чтение на старте тоже не нужно.
   */
  readonly sessionEpoch?: number;
}

/** Результат хука: карта папок и запись прочитанного списка областей. */
export interface WorkspaceDirectoryResult extends WorkspaceDirectoryView {
  /** Дописывает прочитанный список областей; `null` — списка нет, не трогать. */
  readonly remember: (workspaces: readonly Workspace[] | null) => void;
}

/**
 * Подписывает экран на справочник папок (AD-24, AD-41).
 *
 * Сеть отсюда не инициируется: справочник пишет проход проекции и экран
 * областей, а этот хук только читает локальную таблицу.
 */
export function useWorkspaceDirectory(
  options: UseWorkspaceDirectoryOptions = {},
): WorkspaceDirectoryResult {
  const { revision = 0, enabled = true, sessionEpoch = 0 } = options;

  const controller = useMemo(() => createAppWorkspaceDirectoryController(), []);

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

  /**
   * Смена поколения сессии — это другой пользователь (AD-37, AD-36).
   *
   * Карта обнуляется сразу, а не «дождётся» размонтирования: до этого решения о
   * папке принимались бы по чужим строкам. Чтение после сброса — только если
   * справочник на этом экране вообще нужен; таблица к этому моменту уже пуста.
   */
  const epochRef = useRef(sessionEpoch);

  useEffect(() => {
    if (epochRef.current === sessionEpoch) {
      return;
    }

    epochRef.current = sessionEpoch;
    controller.reset();

    if (enabled) {
      void controller.refresh();
    }
  }, [controller, sessionEpoch, enabled]);

  useEffect(() => {
    if (!enabled) {
      return;
    }

    void controller.refresh();
  }, [controller, revision, enabled]);

  useEffect(
    () => () => {
      controller.dispose();
    },
    [controller],
  );

  const remember = useCallback(
    (workspaces: readonly Workspace[] | null) => {
      void controller.remember(workspaces);
    },
    [controller],
  );

  return { folders: view.folders, remember };
}

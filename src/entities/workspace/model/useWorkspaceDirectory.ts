/**
 * Справочник имён областей на экране: чтение офлайн и запись свежего списка
 * (AD-24, AD-37, AD-41, AD-50).
 *
 * Зачем отдельный срез модели. Имя папки нужно **строке списка**, а не экрану
 * областей: корзина одна на устройство, её строки приходят из разных областей, и
 * подписывать их приходится по `workspace_id`. Читать ради этого `GET
 * /workspaces` из экрана корзины запрещено (AD-36: сеть — не условие показа
 * данных), поэтому источник — локальная таблица `workspaces` (миграция v8), а
 * этот модуль — единственная дверь к ней на слое сущностей.
 *
 * Почему контроллер без React. Рендерера в закреплённом стеке нет, поэтому всё,
 * что можно проверить без него, живёт в контроллере: чтение справочника, сборка
 * карты имён, запись прочитанного списка областей и решение «есть ли бейдж».
 * Хук — тонкая обвязка `useSyncExternalStore`, как у снимка расписания
 * (`entities/schedule/model/useNoteSchedule.ts`).
 *
 * Чего здесь нет и почему:
 * - сети: проход проекции читает `GET /workspaces` сам (`shared/lib/sync`), а
 *   экран областей пишет справочник своим успешным чтением;
 * - второго кэша: карта имён — это и есть прочитанная таблица (AD-51);
 * - прав, ролей и участников: справочник отвечает ровно на вопрос «как
 *   называется папка» (AD-11 не расширяется);
 * - собственного таймера очистки: удаление строк — дело wipe сессии (AD-37) и
 *   барьера авторизации (AD-32), а не чтения.
 */

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';

import { COPY } from '@/shared/config';
import {
  listWorkspaceDirectory,
  openAppDatabase,
  upsertWorkspaceDirectory,
  type SqlDriver,
  type WorkspaceDirectoryInput,
  type WorkspaceDirectoryRecord,
} from '@/shared/lib/storage';

/** Имена областей по их идентификатору. */
export type WorkspaceNames = ReadonlyMap<string, string>;

/** Что видит строка списка: карта имён плюс состояние чтения. */
export interface WorkspaceDirectoryView {
  /** `workspaceId → name`; папки, которой здесь нет, бейдж не получит. */
  readonly names: WorkspaceNames;
  /** Идёт первое чтение: до него «имени нет» — не факт, а ещё не прочитано. */
  readonly loading: boolean;
  /** Текст отказа чтения; `null` — чтение прошло. Без имён и адресов (AD-39). */
  readonly error: string | null;
}

/** Строка списка областей, достаточная, чтобы записать справочник (E8-S1). */
export interface WorkspaceDirectorySourceRow {
  readonly id: string;
  readonly name: string;
  /** Вид строки в представлении экрана: `personal`/`shared` (не контракт). */
  readonly kind: string;
  /** Жизненный цикл контракта: `READY`/`DELETING`/`TOMBSTONED`. */
  readonly lifecycle: string;
}

/**
 * Пустая карта: внутренняя константа, а не публичный синглтон.
 *
 * `Map` нельзя защитить `Object.freeze` (заморозка не мешает `set`), поэтому
 * наружу она не отдаётся вовсе: подписчик, поменявший карту, поменял бы
 * состояние движка в обход `refresh`.
 */
const NO_NAMES: WorkspaceNames = new Map<string, string>();

/** Начальное представление; тоже внутреннее — наружу уходит только снимок. */
const EMPTY_VIEW: WorkspaceDirectoryView = {
  names: NO_NAMES,
  loading: true,
  error: null,
};

/** Текст отказа чтения: без значений полей и без payload (AD-39). */
const READ_FAILURE_TEXT = COPY.errors.workspaceDirectoryRead;

/** Текст отказа записи: «не сохранились имена», не «не прочитались» (AD-39). */
const WRITE_FAILURE_TEXT = COPY.errors.workspaceDirectoryWrite;

/**
 * Вид строки экрана → `kind` контракта, который лежит в справочнике.
 *
 * Переводятся только два известных значения: список областей не создаёт строк с
 * незнакомым `kind` (он отвечает `Unsupported`, AD-38), поэтому «угадывать
 * третий вариант» здесь нечего. Незнакомое значение сохраняется как пришло —
 * справочник не отбрасывает данные, которых не понимает.
 */
function contractKind(kind: string): string {
  if (kind === 'personal') {
    return 'PERSONAL';
  }

  if (kind === 'shared') {
    return 'SHARED';
  }

  return kind;
}

/**
 * Строки экрана → вход справочника (единственный перевод вида строки).
 *
 * `updatedAt` — метка записи, одна на весь снятый список: часы живут здесь, а не
 * в репозитории (в хранилище даты не разбираются и не форматируются).
 */
export function toWorkspaceDirectoryInputs(
  rows: readonly WorkspaceDirectorySourceRow[],
  updatedAt: string = new Date().toISOString(),
): readonly WorkspaceDirectoryInput[] {
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: contractKind(row.kind),
    lifecycle: row.lifecycle,
    updatedAt,
  }));
}

/** Карта имён из прочитанных строк справочника. */
export function toWorkspaceNames(
  records: readonly WorkspaceDirectoryRecord[],
): WorkspaceNames {
  const names = new Map<string, string>();

  for (const record of records) {
    names.set(record.id, record.name);
  }

  return names;
}

/** Зависимости контроллера: ровно три подменяемые точки. */
export interface WorkspaceDirectoryControllerDeps {
  /** Читает весь справочник из локальной базы; сети не касается. */
  readonly read: () => Promise<readonly WorkspaceDirectoryRecord[]>;
  /** Записывает прочитанный список областей (обновляет существующие строки). */
  readonly write: (rows: readonly WorkspaceDirectoryInput[]) => Promise<void>;
}

/** Контроллер справочника; React не нужен. */
export interface WorkspaceDirectoryController {
  getView(): WorkspaceDirectoryView;
  subscribe(listener: () => void): () => void;
  /** Перечитывает справочник (после записи, роста версии проекции, входа). */
  refresh(): Promise<void>;
  /** Записывает прочитанный список областей и перечитывает карту имён. */
  remember(rows: readonly WorkspaceDirectorySourceRow[]): Promise<void>;
  dispose(): void;
}

function viewOf(
  records: readonly WorkspaceDirectoryRecord[],
  loading: boolean,
  error: string | null,
): WorkspaceDirectoryView {
  return { names: toWorkspaceNames(records), loading, error };
}

/**
 * Создаёт контроллер справочника.
 *
 * Контроллер не знает ни базы, ни страницы: он получает чтение и запись портами,
 * поэтому тест проверяет «три папки → три имени» без рендера и без сети.
 *
 * Отказ записи не стирает прочитанную карту: справочник — кеш имён (AD-24), и
 * неудавшаяся запись означает «новое имя не сохранилось», а не «имён больше
 * нет». Отказ чтения так же не обнуляет карту — показывать «имени нет» вместо
 * уже прочитанного имени было бы ложью о локальных данных.
 */
export function createWorkspaceDirectoryController(
  deps: WorkspaceDirectoryControllerDeps,
): WorkspaceDirectoryController {
  const listeners = new Set<() => void>();
  let records: readonly WorkspaceDirectoryRecord[] = [];
  let loading = true;
  let error: string | null = null;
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
    view = viewOf(records, loading, error);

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
        loading = false;
        error = null;
      } catch {
        if (disposed || seq !== generation) return;

        loading = false;
        error = READ_FAILURE_TEXT;
      }

      emit();
    },

    async remember(rows: readonly WorkspaceDirectorySourceRow[]): Promise<void> {
      if (disposed || rows.length === 0) return;

      try {
        await deps.write(toWorkspaceDirectoryInputs(rows));
      } catch {
        if (disposed) return;

        loading = false;
        // Отказ ЗАПИСИ — не отказ чтения: у причины своё сообщение, иначе
        // пользователь искал бы сеть или базу там, где не сохранились имена.
        error = WRITE_FAILURE_TEXT;
        emit();

        return;
      }

      await controller.refresh();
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
 * Отдельная функция, потому что проводку «карта имён из таблицы, запись —
 * upsertMany справочника» нужно проверять без рендерера: хук и тест зовут одну
 * сборку, а не её копию.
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
    write: async (rows) => {
      const db = await openDatabase();

      await upsertWorkspaceDirectory(db.driver, rows);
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
   * Имена папок нужны корзине; обычный список живёт без них и не должен платить
   * запросом на каждый рост версии проекции. `false` — карта остаётся пустой,
   * бейджа папки нет, ошибки нет: «не спрашивали» — не «не прочиталось».
   */
  readonly enabled?: boolean;
}

/** Результат хука: карта имён, состояние чтения и два действия. */
export interface WorkspaceDirectoryResult extends WorkspaceDirectoryView {
  /** Перечитывает справочник вручную. */
  readonly reload: () => void;
  /** Записывает прочитанный список областей (успешное чтение экрана областей). */
  readonly remember: (rows: readonly WorkspaceDirectorySourceRow[]) => void;
}

/**
 * Подписывает экран на справочник имён (AD-24, AD-41).
 *
 * Сеть отсюда не инициируется: справочник пишет проход проекции и экран
 * областей, а этот хук только читает локальную таблицу.
 */
export function useWorkspaceDirectory(
  options: UseWorkspaceDirectoryOptions = {},
): WorkspaceDirectoryResult {
  const { revision = 0, enabled = true } = options;

  const controller = useMemo(() => createAppWorkspaceDirectoryController(), []);

  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getView,
    controller.getView,
  );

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

  const reload = useCallback(() => {
    void controller.refresh();
  }, [controller]);

  const remember = useCallback(
    (rows: readonly WorkspaceDirectorySourceRow[]) => {
      void controller.remember(rows);
    },
    [controller],
  );

  return {
    ...view,
    // `false` значит «на этом экране не спрашивали», а не «ещё не прочиталось»:
    // иначе `loading: true` осталось бы навсегда и вызывающий ждал бы вечно.
    loading: enabled ? view.loading : false,
    reload,
    remember,
  };
}

/**
 * Справочник папок на слое сущности (миграция v8; AD-24, AD-37).
 *
 * Проверяются требования, которые нельзя увидеть без SDK: рендерера в стеке
 * нет, поэтому всё, что можно проверить без него, живёт в контроллере без React.
 * «Какую подпись получает строка» решает страница
 * (`pages/notes-list/model/workspaceLabel.ts`) — её правило покрыто отдельным
 * тестом, а здесь проверяется карта папок, которую она получает, и запись
 * справочника авторитетным списком.
 *
 * Покрытие матрицы:
 * - KNOWN_FOLDER — три папки в справочнике дают три записи по своим `id`;
 * - DELETED_FOLDER — жизненный цикл доезжает до карты, а решение «бейджа нет»
 *   принимает тест страницы;
 * - RENAME — повторная запись с тем же `id` и новым именем показывает новое имя,
 *   а не вторую строку;
 * - LEFT_FOLDER — папки нет в авторитетном списке → её строка удалена, остальные
 *   не тронуты; удаление делает замена в хранилище (как у прохода проекции), а
 *   экран только дописывает; `null` (данных нет) не удаляет ничего, `[]`
 *   (папок не осталось) вычищает справочник;
 * - LOGOUT — покрыт `shared/lib/session/__tests__/wipe.test.ts`: таблица входит в
 *   `SESSION_SCOPED_TABLES`;
 * - UPGRADE_V7 — покрыт тестом миграций v7→v8.
 */

import { afterEach, describe, expect, it } from 'vitest';

import type { Workspace } from '@/shared/api';
import {
  listWorkspaceDirectory,
  replaceWorkspaceDirectory,
  toDirectoryInputs,
  type Db,
} from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';

import {
  createAppWorkspaceDirectoryController,
  createWorkspaceDirectoryController,
} from '../useWorkspaceDirectory';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

/** Контрактная папка: то, что приходит из `GET /workspaces` (E8-S1). */
function workspace(
  id: string,
  name: string,
  kind: Workspace['kind'] = 'SHARED',
  lifecycle: Workspace['lifecycle'] = 'READY',
): Workspace {
  return {
    id,
    kind,
    lifecycle,
    name,
    role: 'OWNER',
    ownerId: '01K8E9J6DGNQ4X2ZH4T7W3C5YM',
    version: 1,
    createdAt: '2026-11-16T09:00:00Z',
    updatedAt: '2026-11-16T09:00:00Z',
  };
}

/** Три папки так, как их видит экран областей (E8-S1). */
const THREE_FOLDERS: readonly Workspace[] = [
  workspace('ws-a', 'Работа', 'PERSONAL'),
  workspace('ws-b', 'Дом'),
  workspace('ws-c', 'Архив'),
];

/** Контроллер на настоящей базе: тот же путь, что у приложения. */
async function openController() {
  const database = await openTestDatabase();
  db = database;

  return createAppWorkspaceDirectoryController({ openDatabase: async () => database });
}

describe('useWorkspaceDirectory: папки офлайн (v8)', () => {
  it('KNOWN_FOLDER: три папки в справочнике → у строки корзины папка своего id', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    const view = controller.getView();

    expect(view.folders.size).toBe(3);
    expect(view.folders.get('ws-b')).toEqual({
      name: 'Дом',
      kind: 'SHARED',
      lifecycle: 'READY',
    });
    expect(view.folders.get('ws-a')?.name).toBe('Работа');
    // Имена переживают перезапуск: они в SQLite, а не в памяти процесса.
    const rows = await listWorkspaceDirectory((db as Db).driver);
    expect(rows.map((row) => row.name).sort()).toEqual(['Архив', 'Дом', 'Работа'].sort());
  });

  it('DELETED_FOLDER: жизненный цикл доезжает до карты, а не теряется по дороге', async () => {
    const controller = await openController();

    await controller.remember([
      workspace('ws-gone', 'Удалённая', 'SHARED', 'TOMBSTONED'),
      workspace('ws-dying', 'Удаляется', 'SHARED', 'DELETING'),
    ]);

    const view = controller.getView();

    // Карта называет состояние честно: решение «бейджа нет» принимает страница
    // (`workspaceLabel.ts`), потому что бейдж — её правило, а не справочника.
    expect(view.folders.get('ws-gone')?.lifecycle).toBe('TOMBSTONED');
    expect(view.folders.get('ws-dying')?.lifecycle).toBe('DELETING');
  });

  it('UNKNOWN_FOLDER: папки нет в справочнике → в карте её нет', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    const view = controller.getView();

    // Справочник отдаёт карту «id → папка»: выдуманной записи он не подставляет,
    // а «рисовать ли бейдж» решает страница и проверяется своим тестом.
    expect(view.folders.get('ws-unknown')).toBeUndefined();
    expect(view.folders.has('')).toBe(false);
  });

  it('RENAMED: повторная запись того же id отдаёт новое имя, а не второй строкой', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    // Полный ответ сервера после переименования: тот же набор папок, у «Дома»
    // новое имя. Сокращать набор нельзя — это уже удаление, а не переименование.
    await controller.remember([
      workspace('ws-a', 'Работа', 'PERSONAL'),
      workspace('ws-b', 'Дом 2'),
      workspace('ws-c', 'Архив'),
    ]);

    const view = controller.getView();

    expect(view.folders.get('ws-b')?.name).toBe('Дом 2');
    expect(view.folders.size).toBe(3);
    const rows = await listWorkspaceDirectory((db as Db).driver);
    expect(rows.filter((row) => row.id === 'ws-b')).toHaveLength(1);
  });

  it('LEFT_FOLDER: авторитетный список сократился (замена в хранилище, как у прохода) → строка удалена', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    // Удаление принадлежит проходу проекции: он заменяет справочник полным
    // ответом сервера. Контроллер обязан прочитать это, а не держать свою копию.
    await replaceWorkspaceDirectory(
      (db as Db).driver,
      toDirectoryInputs(
        THREE_FOLDERS.filter((folder) => folder.id !== 'ws-c'),
        '2026-11-19T00:00:00.000Z',
      ),
    );
    await controller.refresh();

    const view = controller.getView();
    expect(view.folders.has('ws-c')).toBe(false);
    expect(view.folders.size).toBe(2);

    const rows = await listWorkspaceDirectory((db as Db).driver);
    expect(rows.map((row) => row.id)).toEqual(['ws-a', 'ws-b']);
    // Остальные строки не тронуты: имена те же, а не перезаписанные догадкой.
    expect(rows.map((row) => row.name)).toEqual(['Работа', 'Дом']);
  });

  it('запись экрана только дописывает: удалённую проходом папку она не возвращает', async () => {
    const controller = await openController();

    await controller.remember([workspace('ws-a', 'Работа', 'PERSONAL')]);
    await controller.remember([workspace('ws-b', 'Дом')]);

    // Второй писатель не удаляет и не соревнуется с проходом: обе строки целы.
    const ids = (await listWorkspaceDirectory((db as Db).driver)).map((row) => row.id);

    expect(ids).toEqual(['ws-a', 'ws-b']);
  });

  it('пустой авторитетный список вычищает справочник: папок не осталось', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    await controller.remember([]);

    const view = controller.getView();
    expect(view.folders.size).toBe(0);
    expect(await listWorkspaceDirectory((db as Db).driver)).toEqual([]);
  });

  it('«данных нет» (null) не трогает справочник: список не читался', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    await controller.remember(null);

    const view = controller.getView();
    expect(view.folders.size).toBe(3);
    expect(await listWorkspaceDirectory((db as Db).driver)).toHaveLength(3);
  });

  it('отказ записи не стирает уже прочитанные папки (кеш, а не истина)', async () => {
    const controller = createWorkspaceDirectoryController({
      read: async () => [
        {
          id: 'ws-a',
          name: 'Работа',
          kind: 'PERSONAL',
          lifecycle: 'READY',
          updatedAt: '2026-11-19T00:00:00.000Z',
        },
      ],
      write: async () => {
        throw new Error('disk I/O error');
      },
    });

    await controller.refresh();
    await controller.remember(THREE_FOLDERS);

    const view = controller.getView();
    expect(view.folders.size).toBe(1);
    expect(view.folders.get('ws-a')?.name).toBe('Работа');
  });

  it('отказ чтения не обнуляет карту, прочитанную раньше', async () => {
    let fail = false;
    const controller = createWorkspaceDirectoryController({
      read: async () => {
        if (fail) {
          throw new Error('disk I/O error');
        }

        return [
          {
            id: 'ws-a',
            name: 'Работа',
            kind: 'PERSONAL',
            lifecycle: 'READY',
            updatedAt: '2026-11-19T00:00:00.000Z',
          },
        ];
      },
      write: async () => undefined,
    });

    await controller.refresh();
    fail = true;
    await controller.refresh();

    expect(controller.getView().folders.get('ws-a')?.name).toBe('Работа');
  });

  it('запись идёт через репозиторий, а не мимо него: строки видны в таблице', async () => {
    const database = await openTestDatabase();
    db = database;

    const controller = createAppWorkspaceDirectoryController({
      openDatabase: async () => database,
    });
    await controller.remember([
      workspace('ws-a', 'Работа', 'PERSONAL'),
      workspace('ws-b', 'Дом', 'SHARED', 'TOMBSTONED'),
    ]);

    // Не «карта знает три папки», а «в таблице лежат контрактные значения»:
    // бейдж корзины гейтится по `lifecycle` именно из этой строки, поэтому
    // проверяется она, а не совпадение размеров.
    const rows = await listWorkspaceDirectory(database.driver);

    expect(rows.map((row) => ({ id: row.id, kind: row.kind, lifecycle: row.lifecycle }))).toEqual([
      { id: 'ws-a', kind: 'PERSONAL', lifecycle: 'READY' },
      { id: 'ws-b', kind: 'SHARED', lifecycle: 'TOMBSTONED' },
    ]);
    expect(controller.getView().folders.get('ws-b')?.lifecycle).toBe('TOMBSTONED');
  });
});

/*
 * Смена поколения сессии (AD-37).
 *
 * Хук зовёт `reset()` при смене `sessionEpoch`: wipe чистит таблицу, а карта в
 * памяти живёт в контроллере. Без сброса новый личный id отсутствует в старой
 * карте, и экран решает, что папки нет, — «+» гаснет на живом экране.
 */
describe('reset справочника при смене пользователя (AD-37)', () => {
  it('смена поколения → карта пуста, слушатель уведомлён', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    expect(controller.getView().folders.size).toBe(3);

    let notified = 0;
    controller.subscribe(() => {
      notified += 1;
    });

    controller.reset();

    expect(controller.getView().folders.size).toBe(0);
    expect(controller.getView().folders.has('ws-a')).toBe(false);
    expect(notified).toBe(1);
  });

  it('reset отбрасывает недочитанный ответ прежнего пользователя', async () => {
    let resolveRead:
      | ((rows: Awaited<ReturnType<typeof listWorkspaceDirectory>>) => void)
      | undefined;
    const controller = createWorkspaceDirectoryController({
      read: () =>
        new Promise((resolve) => {
          resolveRead = resolve;
        }),
      write: async () => undefined,
    });

    // Чтение началось «за прошлого пользователя» и ещё не завершилось.
    const pending = controller.refresh();
    controller.reset();
    resolveRead?.([
      {
        id: 'ws-old',
        name: 'Чужая папка',
        kind: 'PERSONAL',
        lifecycle: 'READY',
        updatedAt: '2026-11-19T00:00:00.000Z',
      },
    ]);
    await pending;

    expect(controller.getView().folders.size).toBe(0);
  });
});

/**
 * Справочник имён областей на слое сущности (миграция v8; AD-24, AD-37).
 *
 * Проверяются требования, которые нельзя увидеть без SDK: рендерера в стеке
 * нет, поэтому всё, что можно проверить без него, живёт в контроллере без React.
 * «Какую подпись получает строка» решает страница
 * (`pages/notes-list/model/workspaceLabel.ts`) — её правило покрыто отдельным
 * тестом, а здесь проверяется карта имён, которую она получает.
 *
 * Покрытие матрицы:
 * - KNOWN_FOLDER — три папки в справочнике дают три имени по своим `id`;
 * - UNKNOWN_FOLDER — папки нет в справочнике → в карте её нет, выдуманного имени
 *   не появляется (решение «бейджа нет» — тест страницы);
 * - RENAME — повторная запись с тем же `id` и новым именем показывает новое имя,
 *   а не второе;
 * - LOGOUT — покрыт `shared/lib/session/__tests__/wipe.test.ts`: таблица входит в
 *   `SESSION_SCOPED_TABLES`;
 * - UPGRADE_V7 — покрыт тестом миграций v7→v8.
 */

import { afterEach, describe, expect, it } from 'vitest';

import { listWorkspaceDirectory, upsertWorkspaceDirectory } from '@/shared/lib/storage';
import { openTestDatabase } from '@/test/database';
import type { Db } from '@/shared/lib/storage';

import {
  createWorkspaceDirectoryController,
  createAppWorkspaceDirectoryController,
  toWorkspaceDirectoryInputs,
  type WorkspaceDirectorySourceRow,
} from '../useWorkspaceDirectory';

let db: Db | undefined;

afterEach(async () => {
  await db?.close();
  db = undefined;
});

/** Три папки так, как их видит экран областей (E8-S1). */
const THREE_FOLDERS: readonly WorkspaceDirectorySourceRow[] = [
  { id: 'ws-a', name: 'Работа', kind: 'personal', lifecycle: 'READY' },
  { id: 'ws-b', name: 'Дом', kind: 'shared', lifecycle: 'READY' },
  { id: 'ws-c', name: 'Архив', kind: 'shared', lifecycle: 'READY' },
];

/** Контроллер на настоящей базе: тот же путь, что у приложения. */
async function openController() {
  const database = await openTestDatabase();
  db = database;

  return createAppWorkspaceDirectoryController({ openDatabase: async () => database });
}

describe('useWorkspaceDirectory: имена папок офлайн (v8)', () => {
  it('KNOWN_FOLDER: три папки в справочнике → у строки корзины имя своей папки', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    const view = controller.getView();

    expect(view.error).toBeNull();
    expect(view.names.size).toBe(3);
    expect(view.names.get('ws-b')).toBe('Дом');
    expect(view.names.get('ws-a')).toBe('Работа');
    // Имена переживают перезапуск: они в SQLite, а не в памяти процесса.
    const rows = await listWorkspaceDirectory((db as Db).driver);
    expect(rows.map((row) => row.name).sort()).toEqual(['Архив', 'Дом', 'Работа'].sort());
  });

  it('UNKNOWN_FOLDER: папки нет в справочнике → у строки нет имени', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    const view = controller.getView();

    // Справочник отдаёт карту «id → имя»: решение «рисовать ли бейдж» принимает
    // страница (`pages/notes-list/model/workspaceLabel.ts`) и проверяется своим
    // тестом. Здесь важно, что неизвестной папки в карте нет вовсе — выдуманного
    // имени движок не подставляет.
    expect(view.names.get('ws-unknown')).toBeUndefined();
    expect(view.names.has('')).toBe(false);
  });

  it('RENAME: повторная запись того же id отдаёт новое имя, а не второй строкой', async () => {
    const controller = await openController();

    await controller.remember(THREE_FOLDERS);
    await controller.remember([
      { id: 'ws-b', name: 'Дом 2', kind: 'shared', lifecycle: 'READY' },
    ]);

    const view = controller.getView();

    expect(view.names.get('ws-b')).toBe('Дом 2');
    expect(view.names.size).toBe(3);
    const rows = await listWorkspaceDirectory((db as Db).driver);
    expect(rows.filter((row) => row.id === 'ws-b')).toHaveLength(1);
  });

  it('записывает только известные области и не выдумывает имена', async () => {
    const controller = await openController();

    await controller.remember([]);
    const view = controller.getView();

    // Пустой список — не «очистить»: справочник остаётся пустым и без ошибки.
    expect(view.names.size).toBe(0);
    expect(view.error).toBeNull();
    expect(await listWorkspaceDirectory((db as Db).driver)).toEqual([]);
  });

  it('переводит вид строки экрана в enum контракта и сохраняет незнакомое значение', () => {
    expect(
      toWorkspaceDirectoryInputs(
        [
          { id: 'ws-a', name: 'Работа', kind: 'personal', lifecycle: 'READY' },
          { id: 'ws-b', name: 'Дом', kind: 'shared', lifecycle: 'TOMBSTONED' },
          { id: 'ws-c', name: 'Будущее', kind: 'TEAM', lifecycle: 'ARCHIVED' },
        ],
        '2026-11-19T00:00:00.000Z',
      ),
    ).toEqual([
      { id: 'ws-a', name: 'Работа', kind: 'PERSONAL', lifecycle: 'READY', updatedAt: '2026-11-19T00:00:00.000Z' },
      { id: 'ws-b', name: 'Дом', kind: 'SHARED', lifecycle: 'TOMBSTONED', updatedAt: '2026-11-19T00:00:00.000Z' },
      { id: 'ws-c', name: 'Будущее', kind: 'TEAM', lifecycle: 'ARCHIVED', updatedAt: '2026-11-19T00:00:00.000Z' },
    ]);
  });

  it('отказ записи не стирает уже прочитанные имена (кеш, а не истина)', async () => {
    const rows: WorkspaceDirectorySourceRow[] = [...THREE_FOLDERS];
    const controller = createWorkspaceDirectoryController({
      read: async () => [
        { id: 'ws-a', name: 'Работа', kind: 'PERSONAL', lifecycle: 'READY', updatedAt: '2026-11-19T00:00:00.000Z' },
      ],
      write: async () => {
        throw new Error('disk I/O error');
      },
    });

    await controller.refresh();
    await controller.remember(rows);

    const view = controller.getView();
    expect(view.names.size).toBe(1);
    expect(view.names.get('ws-a')).toBe('Работа');
    expect(view.error).not.toBeNull();
  });

  it('отказ чтения не обнуляет карту имён, прочитанную раньше', async () => {
    let fail = false;
    const controller = createWorkspaceDirectoryController({
      read: async () => {
        if (fail) {
          throw new Error('disk I/O error');
        }

        return [
          { id: 'ws-a', name: 'Работа', kind: 'PERSONAL', lifecycle: 'READY', updatedAt: '2026-11-19T00:00:00.000Z' },
        ];
      },
      write: async () => undefined,
    });

    await controller.refresh();
    fail = true;
    await controller.refresh();

    const view = controller.getView();
    expect(view.names.get('ws-a')).toBe('Работа');
    expect(view.error).not.toBeNull();
  });

  it('запись идёт через репозиторий, а не мимо него: строки видны в таблице', async () => {
    const database = await openTestDatabase();
    db = database;

    await upsertWorkspaceDirectory(
      database.driver,
      toWorkspaceDirectoryInputs(THREE_FOLDERS),
    );

    const controller = createAppWorkspaceDirectoryController({ openDatabase: async () => database });
    await controller.refresh();

    expect(controller.getView().names.size).toBe(3);
  });
});

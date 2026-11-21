import { describe, expect, it } from 'vitest';

import { workspaceDirectoryRows } from '../directoryRows';

/**
 * Что попадает в справочник папок после чтения списка областей (миграция v8).
 *
 * Правило проверяется без рендера: отдавать строки можно только по полному
 * ответу сервера (`ready`), а после `loading`/`error`/`unsupported`/`empty` —
 * `null`, то есть «данных нет»: справочник по такому ответу не трогается, и
 * прунинг по неполному списку невозможен.
 *
 * Строка здесь упрощена до `id`/`name`: решение зависит только от фазы, а
 * страница передаёт контрактные `Workspace`. Проверять форму контракта в этом
 * тесте значило бы дублировать тест справочника.
 */

interface FolderRow {
  readonly id: string;
  readonly name: string;
}

describe('workspaceDirectoryRows: фаза списка → что писать в справочник', () => {
  it('ready → строки списка как есть', () => {
    const rows: readonly FolderRow[] = [
      { id: 'ws-a', name: 'Работа' },
      { id: 'ws-b', name: 'Дом' },
    ];

    expect(workspaceDirectoryRows('ready', rows)).toBe(rows);
  });

  it('loading/error/unsupported → null: данных нет, справочник не трогается', () => {
    const rows: readonly FolderRow[] = [{ id: 'ws-a', name: 'Работа' }];

    for (const phase of ['loading', 'error', 'unsupported'] as const) {
      expect(workspaceDirectoryRows(phase, rows), phase).toBeNull();
    }
  });

  it('error с прошлыми строками → null: упавшее чтение не удаляет имена', () => {
    // Строки прошлого прохода контроллер списка ещё держит, но фаза — `error`:
    // если бы они поехали в справочник, замена стёрла бы папки, о которых сервер
    // ничего не сказал (AD-24, AD-36).
    const stale: readonly FolderRow[] = [{ id: 'ws-a', name: 'Работа' }];

    expect(workspaceDirectoryRows('error', stale)).toBeNull();
  });

  it('empty → null, а не []: пустой ответ не чистит справочник', () => {
    expect(workspaceDirectoryRows('empty', [])).toBeNull();
  });
});

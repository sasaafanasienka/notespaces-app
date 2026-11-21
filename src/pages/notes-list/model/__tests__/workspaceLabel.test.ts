import { describe, expect, it } from 'vitest';

import type { WorkspaceFolder, WorkspaceFolders } from '@/entities/workspace';

import { folderLabel, folderName, resolveNoteRowLabel } from '../workspaceLabel';

/**
 * Подпись папки: два ответа одной карты (миграция v8, AD-24).
 *
 * `folderLabel` подписывает `Restore`-бейдж строки корзины и потому требует
 * восстановимую папку; `folderName` называет папку в шапке и цикла не требует —
 * в эту папку пользователь уже вошёл. Разница закреплена тестом, а не только
 * комментарием: одна и та же папка намеренно подписана в шапке и не подписана в
 * строке корзины.
 *
 * Покрываются: переименование (имя берётся из карты, а не из кэша строки),
 * удалённая и удаляющаяся папка, незнакомое значение цикла, отсутствие папки,
 * имя из пробелов и обычный список.
 */

function folder(
  name: string,
  lifecycle: string = 'READY',
  kind: string = 'SHARED',
): WorkspaceFolder {
  return { name, kind, lifecycle };
}

function folders(entries: ReadonlyArray<readonly [string, WorkspaceFolder]>): WorkspaceFolders {
  return new Map(entries);
}

const FOLDERS = folders([['ws-work', folder('Работа')]]);

describe('resolveNoteRowLabel: бейдж папки в строке', () => {
  it('RENAMED: trash + папка READY → новое имя из карты', () => {
    expect(
      resolveNoteRowLabel({ mode: 'trash', workspaceId: 'ws-work', folders: FOLDERS }),
    ).toBe('Работа');

    expect(
      resolveNoteRowLabel({
        mode: 'trash',
        workspaceId: 'ws-work',
        folders: folders([['ws-work', folder('Работа 2')]]),
      }),
    ).toBe('Работа 2');
  });

  it('DELETED_FOLDER: папка TOMBSTONED/DELETING/незнакомая → null', () => {
    const deleted = folders([
      ['ws-gone', folder('Архив', 'TOMBSTONED')],
      ['ws-dying', folder('Удаляется', 'DELETING')],
      ['ws-future', folder('Будущее', 'ARCHIVED')],
    ]);

    for (const workspaceId of ['ws-gone', 'ws-dying', 'ws-future']) {
      expect(
        resolveNoteRowLabel({ mode: 'trash', workspaceId, folders: deleted }),
        workspaceId,
      ).toBeNull();
    }
  });

  it('trash + папки нет → null (бейджа нет, пустая строка не рисуется)', () => {
    expect(
      resolveNoteRowLabel({ mode: 'trash', workspaceId: 'ws-unknown', folders: FOLDERS }),
    ).toBeNull();
    expect(
      resolveNoteRowLabel({ mode: 'trash', workspaceId: 'ws-work', folders: new Map() }),
    ).toBeNull();
  });

  it('trash + имя из пробелов → null: пробелы не имя области', () => {
    expect(
      resolveNoteRowLabel({
        mode: 'trash',
        workspaceId: 'ws-blank',
        folders: folders([['ws-blank', folder('   ')]]),
      }),
    ).toBeNull();
  });

  it('list → null: папка одна и она уже в шапке экрана', () => {
    expect(
      resolveNoteRowLabel({ mode: 'list', workspaceId: 'ws-work', folders: FOLDERS }),
    ).toBeNull();
  });
});

describe('folderName: шапка экрана называет папку независимо от цикла', () => {
  it('удалённая папка всё равно подписана: пользователь уже в ней', () => {
    // Намеренное исключение из правила бейджа: шапка не обещает `Restore`, она
    // называет место, поэтому `TOMBSTONED` её не обнуляет.
    expect(folderName(folder('Архив', 'TOMBSTONED'))).toBe('Архив');
    expect(folderLabel(folder('Архив', 'TOMBSTONED'))).toBeNull();
  });

  it('обрезает пробелы и отдаёт null на пустом имени и отсутствии папки', () => {
    expect(folderName(folder('  Работа  '))).toBe('Работа');
    expect(folderName(folder('   '))).toBeNull();
    expect(folderName(undefined)).toBeNull();
  });
});

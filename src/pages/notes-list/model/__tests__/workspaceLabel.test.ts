import { describe, expect, it } from 'vitest';

import { COPY } from '@/shared/config';
import type { WorkspaceFolder, WorkspaceFolders } from '@/entities/workspace';

import {
  FOLDER_BADGE_LABEL_MAX_LENGTH,
  FOLDER_NAME_MAX_LENGTH,
  folderLabel,
  folderName,
  resolveNoteRowBadge,
  resolveNoteRowLabel,
  truncateLabel,
} from '../workspaceLabel';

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

/*
 * Пределы подписи (LONG_NAME, AC3).
 *
 * Два числа и один помощник: имя ограничено контрактом (120), подпись бейджа —
 * шириной метки (24). Связь закреплена тестом, чтобы «подпись» не оказалась
 * внезапно длиннее имени и не совпала с ним.
 */
describe('пределы подписи', () => {
  it('подпись бейджа короче имени: метка живёт в ряду, а имя — в справочнике', () => {
    expect(FOLDER_BADGE_LABEL_MAX_LENGTH).toBeLessThan(FOLDER_NAME_MAX_LENGTH);
  });

  it('предел бейджа не больше половины имени: иначе ряд ломался бы так же', () => {
    expect(FOLDER_BADGE_LABEL_MAX_LENGTH * 2).toBeLessThanOrEqual(FOLDER_NAME_MAX_LENGTH);
  });
});

describe('truncateLabel: обрезка по кодовым точкам', () => {
  it('короткое имя не меняется', () => {
    expect(truncateLabel('Дача', 24)).toBe('Дача');
    expect(truncateLabel('я'.repeat(24), 24)).toBe('я'.repeat(24));
  });

  it('длинное имя обрезается многоточием в пределах лимита', () => {
    const label = truncateLabel('Очень длинное имя папки, которое не помещается', 24);

    expect(Array.from(label)).toHaveLength(24);
    expect(label.endsWith('…')).toBe(true);
    expect(label.startsWith('Очень длинное имя папки')).toBe(true);
  });

  it('эмодзи на границе обрезки не разрезается: режем по кодовым точкам', () => {
    // Двадцать три знака до эмодзи: обрезка по единицам UTF-16 разрезала бы пару
    // и оставила в подписи половину символа.
    const label = truncateLabel(`${'я'.repeat(22)}😀${'я'.repeat(5)}`, 24);

    expect(Array.from(label)).toHaveLength(24);
    expect(label).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(label).not.toMatch(/(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    expect(Array.from(label)[22]).toBe('😀');
    expect(label.endsWith('…')).toBe(true);
  });

  it('предел в один знак отдаёт только многоточие', () => {
    expect(truncateLabel('Дача', 1)).toBe('…');
  });
});

/*
 * Бейдж строки (AC3, E8-S7): единственный владелец решения.
 *
 * Проверяется то, что видно пользователю и скринридеру: имя, обрезка, иконка и
 * полная подпись для незрячих. Компонент строки этих решений не принимает.
 */
describe('resolveNoteRowBadge: пропсы бейджа папки', () => {
  it('trash + папка READY → видимый бейдж с обрезанной подписью и иконкой папки', () => {
    expect(
      resolveNoteRowBadge({ mode: 'trash', workspaceId: 'ws-work', folders: FOLDERS }),
    ).toEqual({
      visible: true,
      label: 'Работа',
      accessibilityLabel: COPY.notes.folderA11y('Работа'),
      icon: 'folder-outline',
    });
  });

  it('длинное имя обрезается в подписи, а скринридер читает полное', () => {
    const long = 'Очень длинное имя папки, которое не помещается в бейдж';
    const badge = resolveNoteRowBadge({
      mode: 'trash',
      workspaceId: 'ws-long',
      folders: folders([['ws-long', folder(long)]]),
    });

    expect(badge.visible).toBe(true);

    if (!badge.visible) return;

    expect(Array.from(badge.label).length).toBeLessThanOrEqual(FOLDER_BADGE_LABEL_MAX_LENGTH);
    expect(badge.label).not.toBe(long);
    // Многоточие — про ширину, а не про смысл: вслух читается полное имя.
    expect(badge.accessibilityLabel).toBe(COPY.notes.folderA11y(long));
    expect(badge.label).not.toContain('…'.repeat(2));
  });

  it('обычный список и неизвестная папка — бейджа нет', () => {
    expect(
      resolveNoteRowBadge({ mode: 'list', workspaceId: 'ws-work', folders: FOLDERS }),
    ).toEqual({ visible: false });
    expect(
      resolveNoteRowBadge({ mode: 'trash', workspaceId: 'ws-unknown', folders: FOLDERS }),
    ).toEqual({ visible: false });
  });

  it('удалённая папка бейджа не получает: имя обещало бы `Restore`', () => {
    expect(
      resolveNoteRowBadge({
        mode: 'trash',
        workspaceId: 'ws-gone',
        folders: folders([['ws-gone', folder('Архив', 'TOMBSTONED')]]),
      }),
    ).toEqual({ visible: false });
  });

  it('пустое имя не даёт видимого бейджа: пустая пилюля — дыра в вёрстке', () => {
    expect(
      resolveNoteRowBadge({
        mode: 'trash',
        workspaceId: 'ws-blank',
        folders: folders([['ws-blank', folder('   ')]]),
      }),
    ).toEqual({ visible: false });
  });
});

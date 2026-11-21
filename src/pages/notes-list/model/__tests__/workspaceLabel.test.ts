import { describe, expect, it } from 'vitest';

import { resolveNoteRowLabel } from '../workspaceLabel';

/**
 * Бейдж папки в строке (миграция v8, AD-24).
 *
 * Проверяются ровно три решения, которые раньше жили в двух местах: корзина с
 * известным именем показывает его, корзина без имени не показывает бейджа,
 * обычный список не показывает папку вовсе.
 */

const NAMES = new Map([['ws-work', 'Работа']]);

describe('resolveNoteRowLabel: подпись папки строки', () => {
  it('trash + имя есть → имя папки', () => {
    expect(
      resolveNoteRowLabel({ mode: 'trash', workspaceId: 'ws-work', names: NAMES }),
    ).toBe('Работа');
  });

  it('trash + имени нет → null (бейджа нет, пустая строка не рисуется)', () => {
    expect(
      resolveNoteRowLabel({ mode: 'trash', workspaceId: 'ws-unknown', names: NAMES }),
    ).toBeNull();
    expect(resolveNoteRowLabel({ mode: 'trash', workspaceId: 'ws-work', names: new Map() })).toBeNull();
  });

  it('list → null: папка одна и она уже в шапке экрана', () => {
    expect(
      resolveNoteRowLabel({ mode: 'list', workspaceId: 'ws-work', names: NAMES }),
    ).toBeNull();
  });
});

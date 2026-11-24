/**
 * Тема навигации — из семантических токенов, и это закреплено стражем (AD-53).
 *
 * Почему скан, а не импорт функции. `buildNavigationTheme` живёт в `app/` и
 * тянет `expo-router`; `vitest` собирает только тесты под `src`, а поднимать
 * навигатор в node-окружении ради шести присваиваний — цена без пользы. Здесь
 * проверяется ровно то, что защищает от возврата бага: ключи `colors`, которые
 * убирают светлую вспышку на переходе, читают семантику, а `card` совпадает с
 * `bg` (второй оттенок дал бы ту же полосу, только темнее).
 *
 * Если `background` снова станет базовым светлым, этот тест упадёт, а не
 * промолчит: без него вспышка вернулась бы при зелёном `npm run test`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const THEME = join(PROJECT_ROOT, 'app', 'providers', 'navigationTheme.ts');

/** Комментарии не считаются кодом: пояснения не должны проходить за реализацию. */
function code(): string {
  return readFileSync(THEME, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
}

describe('тема навигации (AD-53)', () => {
  it('читает семантику, а не базовую тему react-navigation', () => {
    const source = code();

    expect(source).toContain('tokens[scheme]');
    expect(source).toContain('buildNavigationTheme');
  });

  it('подменяет ровно те цвета, которые рисуют переход', () => {
    const source = code();
    const expected: ReadonlyArray<readonly [string, string]> = [
      ['primary', 'accent'],
      ['background', 'bg'],
      ['card', 'bg'],
      ['text', 'text'],
      ['border', 'border'],
      ['notification', 'danger'],
    ];

    for (const [color, token] of expected) {
      expect(source).toContain(`${color}: semantic.${token},`);
    }
  });

  it('не пишет сырых цветов', () => {
    expect(code()).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(code()).not.toMatch(/\brgb\(|\bhsla?\(/);
  });
});

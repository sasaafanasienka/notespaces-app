import { describe, expect, it } from 'vitest';

import { themeScheme } from '../themeScheme';

/**
 * Резолвер темы (AD-53).
 *
 * Проверяется не удобство, а инвариант: ответ на вопрос «какая тема» всегда
 * одна из двух тем и никогда не третье состояние. `null`/`undefined` от
 * `useColorScheme` — это не «система», а отсутствие ответа на первом кадре, и
 * там обязана быть светлая тема: она же базовая у кита (`global.css`, `:root`).
 */
describe('themeScheme', () => {
  it('тёмная схема даёт тёмную тему', () => {
    expect(themeScheme('dark')).toBe('dark');
  });

  it('светлая схема даёт светлую тему', () => {
    expect(themeScheme('light')).toBe('light');
  });

  it('отсутствие ответа схемы — светлая тема, а не третье состояние', () => {
    expect(themeScheme(null)).toBe('light');
    expect(themeScheme(undefined)).toBe('light');
  });
});

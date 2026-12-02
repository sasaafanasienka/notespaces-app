/**
 * Скан собранного ассета (E4-S1, AC4, AC5, AC6, AC7).
 *
 * Ассет — HTML-строка в `assets/editor/editor-web.bundle.ts`. Тест доказывает три
 * вещи: сетевых загрузок в нём нет (AC4), байты и sha256 соответствуют самой
 * строке (AC5), панель и схема действительно попали в бандл (AC6), а форма
 * ассета — именно TS-модуль, а не файл через `expo-asset` (OQ2, AC7).
 */

import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  EDITOR_WEB_BUNDLE_BYTES,
  EDITOR_WEB_BUNDLE_HTML,
  EDITOR_WEB_BUNDLE_SHA256,
} from '../../../assets/editor/editor-web.bundle';
import { EDITOR_FORMAT_TEST_IDS } from '../../../editor-web/src/toolbar';

/** Тот же список, что в `scripts/build-editor-web.mjs`: сеть запрещена. */
const FORBIDDEN: ReadonlyArray<{ readonly name: string; readonly pattern: RegExp }> = [
  { name: 'http', pattern: /https?:\/\//i },
  { name: 'fetch', pattern: /\bfetch\s*\(/ },
  { name: 'xhr', pattern: /XMLHttpRequest/ },
  { name: 'script-src', pattern: /<script\b[^>]*\bsrc=/i },
  { name: 'link-href', pattern: /<link\b[^>]*\bhref=/i },
  { name: 'dynamic-import-url', pattern: /\bimport\s*\(\s*['"]https?:/i },
];

describe('ассет редактора', () => {
  it('не содержит сетевых загрузок', () => {
    const offenders = FORBIDDEN.filter((marker) => marker.pattern.test(EDITOR_WEB_BUNDLE_HTML)).map(
      (marker) => marker.name,
    );

    expect(offenders).toEqual([]);
  });

  it('не содержит внешних тегов script и link', () => {
    const scriptTags = EDITOR_WEB_BUNDLE_HTML.match(/<script\b[^>]*>/gi) ?? [];

    expect(scriptTags).toHaveLength(1);
    expect(scriptTags[0]).not.toMatch(/\bsrc=/i);
    expect(EDITOR_WEB_BUNDLE_HTML).not.toMatch(/<link\b/i);
  });

  it('объявленные байты и sha256 совпадают с самой строкой', () => {
    const bytes = Buffer.byteLength(EDITOR_WEB_BUNDLE_HTML, 'utf8');
    const sha256 = createHash('sha256').update(EDITOR_WEB_BUNDLE_HTML, 'utf8').digest('hex');

    expect(EDITOR_WEB_BUNDLE_BYTES).toBe(bytes);
    expect(EDITOR_WEB_BUNDLE_SHA256).toBe(sha256);
    expect(EDITOR_WEB_BUNDLE_BYTES).toBeGreaterThan(0);
  });

  it('является цельным HTML-документом без внешних путей', () => {
    expect(EDITOR_WEB_BUNDLE_HTML.startsWith('<!doctype html>')).toBe(true);
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('<style>');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('data-testid');
    expect(EDITOR_WEB_BUNDLE_HTML).not.toContain('http://');
    expect(EDITOR_WEB_BUNDLE_HTML).not.toContain('https://');
  });

  it('содержит панель с восемью testID и схему v1', () => {
    for (const testId of Object.values(EDITOR_FORMAT_TEST_IDS)) {
      expect(EDITOR_WEB_BUNDLE_HTML).toContain(testId);
    }

    expect(EDITOR_WEB_BUNDLE_HTML).toContain('aria-pressed');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('paragraph');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('heading');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('bold');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('italic');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('underline');
    expect(EDITOR_WEB_BUNDLE_HTML).toContain('strike');
  });

  it('не тянет HeroUI', () => {
    expect(EDITOR_WEB_BUNDLE_HTML.toLowerCase()).not.toContain('heroui');
  });
});

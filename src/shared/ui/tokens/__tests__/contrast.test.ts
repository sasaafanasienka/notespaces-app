import { describe, expect, it } from 'vitest';

import tokensFileRaw from '../../../../../tokens/tokens.json';

interface TokensFile {
  primitives: Record<string, Record<string, string>>;
  semantics: Record<string, Record<string, string>>;
}

/** Минимум WCAG 2.x AA для обычного текста (AC6). */
const REQUIRED_RATIO = 4.5;

/** Пары «текст на фоне», которые обязаны проходить порог в каждой теме (AC6). */
const PAIRS: Array<[foreground: string, background: string]> = [
  ['text', 'bg'],
  ['text-muted', 'surface'],
  ['on-accent', 'accent'],
];

const PRIMITIVE_REF = /^([a-z][a-z-]*)-(\d{2,3})(?:-(\d{1,3}))?$/;

const tokensFile = tokensFileRaw as unknown as TokensFile;

/** `#rrggbb` -> [r, g, b] в 0..255. */
const hexChannels = (hex: string): [number, number, number] => {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (match === null) throw new Error(`not a #rrggbb color: ${hex}`);

  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
};

/** Линеаризация канала по WCAG 2.x. */
const linearize = (channel: number): number => {
  const normalized = channel / 255;
  return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
};

/** Относительная яркость цвета по WCAG 2.x. */
const relativeLuminance = (hex: string): number => {
  const [r, g, b] = hexChannels(hex);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
};

/** Коэффициент контраста двух цветов по WCAG 2.x: (L1 + 0.05) / (L2 + 0.05). */
const contrastRatio = (foreground: string, background: string): number => {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));

  return (lighter + 0.05) / (darker + 0.05);
};

/** Семантический токен -> непрозрачный hex примитива. */
const opaqueColorOf = (theme: string, key: string): string => {
  const reference = tokensFile.semantics[theme]?.[key];
  if (reference === undefined) throw new Error(`no semantic token ${theme}.${key}`);

  const match = PRIMITIVE_REF.exec(reference);
  if (match === null) throw new Error(`not a primitive reference: ${reference}`);

  const [, hue, step, alpha] = match;
  if (alpha !== undefined) throw new Error(`${theme}.${key} is translucent, contrast is undefined`);

  const hex = tokensFile.primitives[hue]?.[step];
  if (hex === undefined) throw new Error(`unknown primitive: ${reference}`);

  return hex;
};

describe('контраст семантических пар (AC6)', () => {
  it('формула считает опорные значения WCAG', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#ffffff')).toBeCloseTo(1, 5);
  });

  for (const theme of ['light', 'dark']) {
    for (const [foreground, background] of PAIRS) {
      it(`${theme}: ${foreground} на ${background} >= ${REQUIRED_RATIO}:1`, () => {
        const ratio = contrastRatio(opaqueColorOf(theme, foreground), opaqueColorOf(theme, background));

        expect(ratio, `${theme}: ${foreground}/${background} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
          REQUIRED_RATIO,
        );
      });
    }
  }
});

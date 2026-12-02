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
  /*
   * Текст на карточке и на нейтральном чипе (CAP-3): заголовок карточки лежит на
   * `surface`, а подпись чипа `CHECKLIST` — на нейтральной заливке `surface`.
   * Пара `success`/`surface` сюда не входит намеренно: 3.92:1 в светлой теме и
   * 3.52:1 в тёмной ниже порога, поэтому чип рисует зелёным контур, а не буквы.
   */
  ['text', 'surface'],
];

const PRIMITIVE_REF = /^([a-z][a-z-]*)-(\d{2,3})(?:-(\d{1,3}))?$/;

/** Значение примитива: hsla(h, s%, l%, a) — единственный формат после E9-дизайна. */
const HSLA = /^hsla\(([\d.]+), ([\d.]+)%, ([\d.]+)%, ([\d.]+)\)$/;

const tokensFile = tokensFileRaw as unknown as TokensFile;

/** HSL -> [r, g, b] в 0..255 (S и L — доли, H — градусы). */
const hslToRgb = (hue: number, saturation: number, lightness: number): [number, number, number] => {
  if (saturation === 0) {
    const channel = Math.round(lightness * 255);
    return [channel, channel, channel];
  }

  const q = lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  const hueToChannel = (t: number): number => {
    let value = t;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  };

  const red = hueToChannel(hue / 360 + 1 / 3);
  const green = hueToChannel(hue / 360);
  const blue = hueToChannel(hue / 360 - 1 / 3);

  return [Math.round(red * 255), Math.round(green * 255), Math.round(blue * 255)];
};

/** hsla(...) -> [r, g, b]; альфа в контрасте не участвует — пары обязаны быть непрозрачными. */
const hslaChannels = (value: string): [number, number, number] => {
  const match = HSLA.exec(value);
  if (match === null) throw new Error(`not an hsla color: ${value}`);

  const hue = Number(match[1]);
  const saturation = Number(match[2]) / 100;
  const lightness = Number(match[3]) / 100;
  const alpha = Number(match[4]);

  if (alpha !== 1) throw new Error(`translucent color in a contrast pair: ${value}`);

  return hslToRgb(hue, saturation, lightness);
};

/** Линеаризация канала по WCAG 2.x. */
const linearize = (channel: number): number => {
  const normalized = channel / 255;
  return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
};

/** Относительная яркость цвета по WCAG 2.x. */
const relativeLuminance = (value: string): number => {
  const [r, g, b] = hslaChannels(value);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
};

/** Коэффициент контраста двух цветов по WCAG 2.x: (L1 + 0.05) / (L2 + 0.05). */
const contrastRatio = (foreground: string, background: string): number => {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));

  return (lighter + 0.05) / (darker + 0.05);
};

/** Семантический токен -> непрозрачный hsla примитива. */
const opaqueColorOf = (theme: string, key: string): string => {
  const reference = tokensFile.semantics[theme]?.[key];
  if (reference === undefined) throw new Error(`no semantic token ${theme}.${key}`);

  const match = PRIMITIVE_REF.exec(reference);
  if (match === null) throw new Error(`not a primitive reference: ${reference}`);

  const [, hue, step, alpha] = match;
  if (alpha !== undefined) throw new Error(`${theme}.${key} is translucent, contrast is undefined`);

  const value = tokensFile.primitives[hue]?.[step];
  if (value === undefined) throw new Error(`unknown primitive: ${reference}`);

  return value;
};

describe('контраст семантических пар (AC6)', () => {
  it('формула считает опорные значения WCAG', () => {
    expect(contrastRatio('hsla(0, 0%, 0%, 1)', 'hsla(0, 0%, 100%, 1)')).toBeCloseTo(21, 5);
    expect(contrastRatio('hsla(0, 0%, 100%, 1)', 'hsla(0, 0%, 100%, 1)')).toBeCloseTo(1, 5);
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

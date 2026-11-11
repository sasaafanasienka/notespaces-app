import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import tokensFileRaw from '../../../../../tokens/tokens.json';

import { heroUIMap, palette, semanticKeys, themes, tokens } from '../tokens.generated';

interface TokensFile {
  _meta: {
    version: number;
    themes: string[];
    todo: string;
  };
  primitives: Record<string, Record<string, string>>;
  semantics: Record<string, Record<string, string>>;
  heroui: Record<string, string>;
}

/** Ссылка на примитив: `<hue>-<step>` либо `<hue>-<step>-<alpha>` (alpha — проценты). */
const PRIMITIVE_REF = /^([a-z][a-z-]*)-(\d{2,3})(?:-(\d{1,3}))?$/;

const REQUIRED_SEMANTICS = [
  'accent',
  'bg',
  'border',
  'danger',
  'on-accent',
  'success',
  'surface',
  'surface-raised',
  'text',
  'text-muted',
];

const REQUIRED_STEPS = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900'];

const REQUIRED_HEROUI = ['--background', '--foreground', '--accent', '--accent-foreground'];

const tokensFile = tokensFileRaw as unknown as TokensFile;
const css = readFileSync(new URL('../../../../../global.css', import.meta.url), 'utf8');
const generatedTs = readFileSync(new URL('../tokens.generated.ts', import.meta.url), 'utf8');

const resolveRef = (value: string): { hue: string; step: string; alpha?: string } => {
  const match = PRIMITIVE_REF.exec(value);
  if (match === null) throw new Error(`not a primitive reference: ${value}`);

  const [, hue, step, alpha] = match;
  if (tokensFile.primitives[hue]?.[step] === undefined) throw new Error(`unknown primitive: ${value}`);

  return alpha === undefined ? { hue, step } : { hue, step, alpha };
};

const literalOf = (value: string): string => {
  const { hue, step, alpha } = resolveRef(value);
  const hex = tokensFile.primitives[hue][step];
  if (alpha === undefined) return hex;

  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  return `rgba(${channels.join(', ')}, ${String(Number((Number(alpha) / 100).toFixed(2)))})`;
};

/** То же значение, но так, как его записывает генератор в global.css. */
const cssValueOf = (value: string): string => {
  const { hue, step, alpha } = resolveRef(value);
  return alpha === undefined ? `var(--color-${hue}-${step})` : literalOf(value);
};

/** Тело тематического блока `@variant <theme> { ... }` из global.css. */
const themeBlock = (theme: string): string => {
  const start = css.indexOf(`@variant ${theme} {`);
  if (start === -1) throw new Error(`no @variant ${theme} block in global.css`);

  const end = css.indexOf('\n    }', start);
  if (end === -1) throw new Error(`unterminated @variant ${theme} block in global.css`);

  return css.slice(start, end);
};

describe('tokens/tokens.json', () => {
  it('содержит полные палитры нейтрали и акцента 50–900 (AC1)', () => {
    for (const hue of ['neutral', 'accent']) {
      expect(Object.keys(tokensFile.primitives[hue] ?? {}).sort((a, b) => Number(a) - Number(b))).toEqual([
        ...REQUIRED_STEPS,
      ]);
    }

    for (const [hue, steps] of Object.entries(tokensFile.primitives)) {
      for (const [step, hex] of Object.entries(steps)) {
        expect(hex, `${hue}-${step}`).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
  });

  it('описывает весь семантический набор отдельно для light и dark (AC1)', () => {
    expect(Object.keys(tokensFile.semantics).sort()).toEqual(['dark', 'light']);

    for (const theme of ['light', 'dark']) {
      expect(Object.keys(tokensFile.semantics[theme]).sort()).toEqual([...REQUIRED_SEMANTICS].sort());
    }
  });

  it('каждая семантика ссылается на существующий примитив, а не на hex (AC1)', () => {
    for (const theme of ['light', 'dark']) {
      for (const [key, value] of Object.entries(tokensFile.semantics[theme])) {
        expect(value, `${theme}.${key}`).not.toMatch(/^#/);
        expect(() => resolveRef(value), `${theme}.${key}`).not.toThrow();
      }
    }
  });

  it('поддерживает альфа-суффикс как долю непрозрачности (AC1)', () => {
    const withAlpha = Object.values(tokensFile.semantics).flatMap((theme) =>
      Object.entries(theme).filter(([, value]) => PRIMITIVE_REF.exec(value)?.[3] !== undefined),
    );

    expect(withAlpha.length).toBeGreaterThan(0);
    for (const [key, value] of withAlpha) {
      expect(literalOf(value), key).toMatch(/^rgba\(\d{1,3}, \d{1,3}, \d{1,3}, 0?\.\d+\)$/);
    }
  });

  it('фиксирует временность палитры в _meta.todo (AC1, UX-DR1)', () => {
    expect(tokensFile._meta.todo).toMatch(/временн/i);
    expect(tokensFile._meta.todo).toMatch(/Figma/);
  });
});

describe('сгенерированные цели', () => {
  it('global.css начинается с импортов Tailwind и Uniwind (AC7)', () => {
    expect(css.startsWith("@import 'tailwindcss';\n@import 'uniwind';")).toBe(true);
  });

  it('оба файла помечены как сгенерированные, правка руками запрещена (AC2)', () => {
    expect(css).toMatch(/do not edit/);
    expect(generatedTs).toMatch(/do not edit/);
    expect(generatedTs).toMatch(/СГЕНЕРИРОВАНО/);
  });

  it('global.css объявляет все примитивы в @theme (AC2)', () => {
    for (const [hue, steps] of Object.entries(tokensFile.primitives)) {
      for (const [step, hex] of Object.entries(steps)) {
        expect(css).toContain(`--color-${hue}-${step}: ${hex};`);
      }
    }
  });

  it('обе темы содержат всю семантику и весь маппинг HeroUI (AC2, AC5)', () => {
    for (const theme of themes) {
      const block = themeBlock(theme);

      for (const key of semanticKeys) {
        expect(block, `${theme} ${key}`).toContain(`--color-${key}:`);
      }

      for (const [variable, semantic] of Object.entries(heroUIMap)) {
        expect(block, `${theme} ${variable}`).toContain(`${variable}: var(--color-${semantic});`);
      }
    }
  });

  it('маппинг HeroUI не задаёт собственных значений и своих hex (AC5)', () => {
    for (const theme of themes) {
      const block = themeBlock(theme);

      for (const variable of Object.keys(heroUIMap)) {
        expect(block, `${theme} ${variable}`).not.toMatch(new RegExp(`${variable}:\\s*#[0-9a-f]{3,8}`, 'i'));
      }
    }
  });

  it('значения семантики в global.css совпадают с tokens.json (AC2, AC3)', () => {
    for (const theme of themes) {
      const block = themeBlock(theme);

      for (const key of semanticKeys) {
        const expected = `--color-${key}: ${cssValueOf(tokensFile.semantics[theme][key])};`;

        expect(block, `${theme}.${key} -> ${expected}`).toContain(expected);
      }
    }
  });

  it('tokens.generated.ts совпадает по значениям с tokens.json (AC2)', () => {
    expect([...semanticKeys]).toEqual([...REQUIRED_SEMANTICS].sort());

    for (const theme of themes) {
      for (const key of semanticKeys) {
        expect(tokens[theme][key], `${theme}.${key}`).toBe(literalOf(tokensFile.semantics[theme][key]));
      }
    }

    for (const [hue, steps] of Object.entries(tokensFile.primitives)) {
      for (const [step, hex] of Object.entries(steps)) {
        expect((palette as Record<string, Record<string, string>>)[hue][step]).toBe(hex);
      }
    }
  });

  it('tokens.generated.ts типизирован по литеральным ключам семантики (AC2, AC4)', () => {
    expect(generatedTs).toContain('export type SemanticKey = (typeof semanticKeys)[number];');
    expect(generatedTs).toMatch(/export const tokens = \{/);
    expect(generatedTs).toMatch(/as const satisfies Record<ThemeName, ThemeTokens>/);
  });

  it('HeroUI-переменные покрывают обязательный минимум и совпадают с JSON (AC5)', () => {
    for (const variable of REQUIRED_HEROUI) {
      expect(Object.keys(heroUIMap)).toContain(variable);
      expect(heroUIMap[variable as keyof typeof heroUIMap]).toBe(tokensFile.heroui[variable]);
    }
  });
});

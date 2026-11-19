/**
 * СГЕНЕРИРОВАНО scripts/gen-tokens.mjs из tokens/tokens.json — не редактировать вручную — do not edit.
 * Пересобрать: npm run tokens:gen
 *
 * Figma GPX palette: light, gray, blue, orange, brown, dark plus green in HSLA. The step scale and semantic mapping are temporary (provisional): the base shade of each color is marked 400, and the light theme background is light-100. Green was added for success; danger remains brown until a red is sampled from the mock.
 */

export const themes = ['dark', 'light'] as const;
export type ThemeName = (typeof themes)[number];

export const semanticKeys = [
  'accent',
  'bg',
  'border',
  'danger',
  'field',
  'on-accent',
  'success',
  'surface',
  'surface-glass',
  'surface-raised',
  'text',
  'text-muted',
] as const;
export type SemanticKey = (typeof semanticKeys)[number];

export const primitiveHues = ['blue', 'brown', 'dark', 'gray', 'green', 'light', 'orange'] as const;
export type PrimitiveHue = (typeof primitiveHues)[number];

export const primitiveSteps = ['50', '100', '300', '400', '500'] as const;
export type PrimitiveStep = (typeof primitiveSteps)[number];

/**
 * Примитивы — внутренний слой: наружу из `shared/ui/tokens` уходят как `primitivesInternal`.
 */
export const palette = {
  blue: {
    '400': 'hsla(213.1, 17%, 33.5%, 1)',
  },
  brown: {
    '400': 'hsla(13.6, 48.2%, 43.1%, 1)',
  },
  dark: {
    '400': 'hsla(212.7, 28.2%, 15.3%, 1)',
    '500': 'hsla(212.7, 28.2%, 11%, 1)',
  },
  gray: {
    '400': 'hsla(37.1, 18.3%, 77.5%, 1)',
  },
  green: {
    '300': 'hsla(145, 42%, 58%, 1)',
    '400': 'hsla(145, 40%, 36%, 1)',
  },
  light: {
    '50': 'hsla(40, 29%, 97%, 1)',
    '100': 'hsla(40, 29%, 94%, 1)',
    '400': 'hsla(44, 29.4%, 90%, 1)',
  },
  orange: {
    '400': 'hsla(30.6, 98.7%, 68.8%, 1)',
  },
} as const satisfies Record<PrimitiveHue, Readonly<Record<string, string>>>;

/** Семантика: основной слой токенов. */
export type ThemeTokens = { readonly [Key in SemanticKey]: string };

export const tokens = {
  dark: {
    'accent': 'hsla(30.6, 98.7%, 68.8%, 1)',
    'bg': 'hsla(212.7, 28.2%, 15.3%, 1)',
    'border': 'hsla(213.1, 17%, 33.5%, 1)',
    'danger': 'hsla(13.6, 48.2%, 43.1%, 1)',
    'field': 'hsla(212.7, 28.2%, 11%, 1)',
    'on-accent': 'hsla(212.7, 28.2%, 15.3%, 1)',
    'success': 'hsla(145, 42%, 58%, 1)',
    'surface': 'hsla(213.1, 17%, 33.5%, 1)',
    'surface-glass': 'hsla(37.1, 18.3%, 77.5%, 0.16)',
    'surface-raised': 'hsla(37.1, 18.3%, 77.5%, 0.2)',
    'text': 'hsla(44, 29.4%, 90%, 1)',
    'text-muted': 'hsla(37.1, 18.3%, 77.5%, 1)',
  },
  light: {
    'accent': 'hsla(30.6, 98.7%, 68.8%, 1)',
    'bg': 'hsla(40, 29%, 94%, 1)',
    'border': 'hsla(37.1, 18.3%, 77.5%, 1)',
    'danger': 'hsla(13.6, 48.2%, 43.1%, 1)',
    'field': 'hsla(40, 29%, 97%, 1)',
    'on-accent': 'hsla(212.7, 28.2%, 15.3%, 1)',
    'success': 'hsla(145, 40%, 36%, 1)',
    'surface': 'hsla(44, 29.4%, 90%, 1)',
    'surface-glass': 'hsla(37.1, 18.3%, 77.5%, 0.32)',
    'surface-raised': 'hsla(37.1, 18.3%, 77.5%, 0.4)',
    'text': 'hsla(212.7, 28.2%, 15.3%, 1)',
    'text-muted': 'hsla(213.1, 17%, 33.5%, 1)',
  },
} as const satisfies Record<ThemeName, ThemeTokens>;

/** Имена переменных HeroUI -> наши семантические ключи (UX-DR3). */
export const heroUIMap = {
  '--accent': 'accent',
  '--accent-foreground': 'on-accent',
  '--background': 'bg',
  '--border': 'border',
  '--danger': 'danger',
  '--foreground': 'text',
  '--success': 'success',
} as const satisfies Record<`--${string}`, SemanticKey>;

export const tokensMeta = {
  source: 'tokens/tokens.json',
  paletteIsTemporary: true,
  todo: "Figma GPX palette: light, gray, blue, orange, brown, dark plus green in HSLA. The step scale and semantic mapping are temporary (provisional): the base shade of each color is marked 400, and the light theme background is light-100. Green was added for success; danger remains brown until a red is sampled from the mock.",
} as const;

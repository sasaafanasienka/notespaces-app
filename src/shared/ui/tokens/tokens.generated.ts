/**
 * СГЕНЕРИРОВАНО scripts/gen-tokens.mjs из tokens/tokens.json — не редактировать вручную — do not edit.
 * Пересобрать: npm run tokens:gen
 *
 * Палитра ВРЕМЕННАЯ: цвета Figma не получены (UX-DR1). Палитра собрана вручную, чтобы контраст пар text/bg, text-muted/surface, on-accent/accent проходил WCAG AA (>= 4.5:1) в обеих темах. Заменить значения примитивов на реальные токены дизайна, не меняя имена и структуру.
 */

export const themes = ['dark', 'light'] as const;
export type ThemeName = (typeof themes)[number];

export const semanticKeys = [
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
] as const;
export type SemanticKey = (typeof semanticKeys)[number];

export const primitiveHues = ['accent', 'danger', 'neutral', 'success'] as const;
export type PrimitiveHue = (typeof primitiveHues)[number];

export const primitiveSteps = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900'] as const;
export type PrimitiveStep = (typeof primitiveSteps)[number];

/**
 * Примитивы — внутренний слой: наружу из `shared/ui/tokens` уходят как `primitivesInternal`.
 */
export const palette = {
  accent: {
    '50': '#eff8ff',
    '100': '#dbeefe',
    '200': '#bfe3fe',
    '300': '#93d2fd',
    '400': '#61b8fa',
    '500': '#3b9df6',
    '600': '#208aef',
    '700': '#1a6fd4',
    '800': '#1c5aa8',
    '900': '#1d4c85',
  },
  danger: {
    '50': '#fef2f2',
    '100': '#fee2e2',
    '200': '#fecaca',
    '300': '#fca5a5',
    '400': '#f87171',
    '500': '#ef4444',
    '600': '#dc2626',
    '700': '#b91c1c',
    '800': '#991b1b',
    '900': '#7f1d1d',
  },
  neutral: {
    '50': '#f8fafc',
    '100': '#f1f5f9',
    '200': '#e2e8f0',
    '300': '#cbd5e1',
    '400': '#94a3b8',
    '500': '#64748b',
    '600': '#475569',
    '700': '#334155',
    '800': '#1e293b',
    '900': '#0f172a',
  },
  success: {
    '50': '#ecfdf5',
    '100': '#d1fae5',
    '200': '#a7f3d0',
    '300': '#6ee7b7',
    '400': '#34d399',
    '500': '#10b981',
    '600': '#059669',
    '700': '#047857',
    '800': '#065f46',
    '900': '#064e3b',
  },
} as const satisfies Record<PrimitiveHue, Record<PrimitiveStep, string>>;

/** Семантика: основной слой токенов. */
export type ThemeTokens = { readonly [Key in SemanticKey]: string };

export const tokens = {
  dark: {
    'accent': '#61b8fa',
    'bg': '#0f172a',
    'border': '#334155',
    'danger': '#f87171',
    'on-accent': '#0f172a',
    'success': '#34d399',
    'surface': '#1e293b',
    'surface-raised': 'rgba(71, 85, 105, 0.5)',
    'text': '#f8fafc',
    'text-muted': '#94a3b8',
  },
  light: {
    'accent': '#1a6fd4',
    'bg': '#f1f5f9',
    'border': '#cbd5e1',
    'danger': '#b91c1c',
    'on-accent': '#f8fafc',
    'success': '#047857',
    'surface': '#f8fafc',
    'surface-raised': 'rgba(226, 232, 240, 0.6)',
    'text': '#0f172a',
    'text-muted': '#475569',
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
  todo: "Палитра ВРЕМЕННАЯ: цвета Figma не получены (UX-DR1). Палитра собрана вручную, чтобы контраст пар text/bg, text-muted/surface, on-accent/accent проходил WCAG AA (>= 4.5:1) в обеих темах. Заменить значения примитивов на реальные токены дизайна, не меняя имена и структуру.",
} as const;

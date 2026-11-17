#!/usr/bin/env node
/**
 * Генератор токенов NoteSpaces (AD-53).
 *
 * Источник: `tokens/tokens.json`. Выход — ровно две цели, ничего больше:
 *   1. `global.css` — `@theme` с примитивами и `@layer theme` с семантикой и маппингом HeroUI;
 *   2. `src/shared/ui/tokens/tokens.generated.ts` — типизированные объекты для `StyleSheet`.
 *
 * Генерация детерминирована: ключи сортируются, время и версии в файлы не попадают,
 * поэтому повторный запуск не меняет содержимое (идемпотентность).
 *
 * Запуск: `npm run tokens:gen`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOKENS_FILE = join(ROOT, 'tokens', 'tokens.json');
const CSS_FILE = join(ROOT, 'global.css');
const TS_FILE = join(ROOT, 'src', 'shared', 'ui', 'tokens', 'tokens.generated.ts');

const GENERATED_SOURCE = 'scripts/gen-tokens.mjs';
const DO_NOT_EDIT = 'не редактировать вручную — do not edit';

/** Ссылка на примитив: `<hue>-<step>` либо `<hue>-<step>-<alpha>`, где alpha — проценты. */
const PRIMITIVE_REF = /^([a-z][a-z-]*)-(\d{2,3})(?:-(\d{1,3}))?$/;

const fail = (message) => {
  throw new Error(`tokens:gen: ${message}`);
};

const assertPresent = (condition, message) => {
  if (!condition) fail(message);
};

/** Стабильная сортировка шагов палитры: численно, а не лексикографически. */
const compareSteps = (left, right) => Number(left) - Number(right);

/** Стабильная сортировка строк без зависимости от локали/ICU. */
const compareStrings = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const readTokens = () => {
  let raw;
  try {
    raw = readFileSync(TOKENS_FILE, 'utf8');
  } catch {
    return fail(`не найден источник токенов ${TOKENS_FILE}`);
  }

  try {
    return JSON.parse(raw);
  } catch (error) {
    return fail(`не разбирается ${TOKENS_FILE}: ${error.message}`);
  }
};

const parseRef = (value, where) => {
  assertPresent(typeof value === 'string', `${where}: значение должно быть строкой`);

  const match = PRIMITIVE_REF.exec(value);
  assertPresent(match !== null, `${where}: "${value}" — не ссылка на примитив <hue>-<step>[-<alpha>]`);

  const [, hue, step, alpha] = match;
  if (alpha !== undefined) {
    const percent = Number(alpha);
    assertPresent(percent > 0 && percent <= 100, `${where}: "${value}" — альфа должна быть в диапазоне 1–100`);
  }

  return { hue, step, alpha };
};

/**
 * Значение примитива — HSLA (E10-дизайн: «каждый цвет закодирован в hsla»).
 *
 * Формат: `hsla(h, s%, l%[, a])`, альфа 0..1; без альфы цвет непрозрачный.
 * Генератор нормализует запись, поэтому `hsl(…)`, лишние пробелы и `1.0`
 * превращаются в канонический вид, а не разносят формат по двум целям.
 */
const HSLA = /^hsla?\(\s*([\d.]+)\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*(?:,\s*([\d.]+)\s*)?\)$/i;

const parseHsla = (value, where) => {
  assertPresent(typeof value === 'string', `${where}: значение должно быть строкой`);

  const match = HSLA.exec(value);
  assertPresent(match !== null, `${where}: "${value}" — ожидается hsla(h, s%, l%[, a])`);

  const [, rawHue, rawSaturation, rawLightness, rawAlpha] = match;
  const hue = Number(rawHue);
  const saturation = Number(rawSaturation);
  const lightness = Number(rawLightness);
  const alpha = rawAlpha === undefined ? 1 : Number(rawAlpha);

  assertPresent(hue >= 0 && hue <= 360, `${where}: "${value}" — тон должен быть 0–360`);
  assertPresent(saturation >= 0 && saturation <= 100, `${where}: "${value}" — насыщенность 0–100%`);
  assertPresent(lightness >= 0 && lightness <= 100, `${where}: "${value}" — светлота 0–100%`);
  assertPresent(alpha > 0 && alpha <= 1, `${where}: "${value}" — альфа 0–1`);

  return { hue, saturation, lightness, alpha };
};

const formatHsla = (color, alpha) =>
  `hsla(${color.hue}, ${color.saturation}%, ${color.lightness}%, ${alpha})`;

const formatAlpha = (alpha) => String(Number((Number(alpha) / 100).toFixed(2)));

const main = () => {
  const tokens = readTokens();
  const primitives = tokens.primitives ?? fail('в tokens.json нет блока "primitives"');
  const semantics = tokens.semantics ?? fail('в tokens.json нет блока "semantics"');
  const heroUI = tokens.heroui ?? fail('в tokens.json нет блока "heroui"');
  const meta = tokens._meta ?? fail('в tokens.json нет блока "_meta"');
  const todo = meta.todo;
  assertPresent(typeof todo === 'string' && todo.trim() !== '', 'в tokens.json нет _meta.todo (UX-DR1)');

  const hues = Object.keys(primitives).sort(compareStrings);
  assertPresent(hues.length > 0, 'в tokens.json нет примитивов');

  const stepsPerHue = {};
  for (const hue of hues) {
    const hueSteps = Object.keys(primitives[hue]).sort(compareSteps);
    assertPresent(hueSteps.length > 0, `примитив "${hue}" пуст`);
    stepsPerHue[hue] = hueSteps;
  }
  const steps = [...new Set(Object.values(stepsPerHue).flat())].sort(compareSteps);

  /** Канонический литерал примитива: hsla(h, s%, l%, a) без «сырых» вариаций записи. */
  const primitiveLiteral = (hue, step) => {
    const color = parseHsla(primitives[hue][step], `primitives.${hue}.${step}`);
    return formatHsla(color, color.alpha);
  };

  const colorOf = (hue, step) => primitives[hue][step];

  /** Полное литеральное значение для TS-слоя: всегда канонический hsla(). */
  const literalOf = (ref, where) => {
    const { hue, step, alpha } = parseRef(ref, where);
    const raw = colorOf(hue, step);
    assertPresent(typeof raw === 'string', `${where}: у примитива "${hue}-${step}" нет значения`);

    const color = parseHsla(raw, `${where} -> ${hue}-${step}`);
    return formatHsla(color, alpha === undefined ? color.alpha : formatAlpha(alpha));
  };

  /** Значение для CSS: ссылка на переменную примитива либо hsla() при альфе. */
  const cssValueOf = (ref, where) => {
    const { hue, step, alpha } = parseRef(ref, where);
    assertPresent(typeof colorOf(hue, step) === 'string', `${where}: у примитива "${hue}-${step}" нет значения`);
    if (alpha === undefined) return `var(--color-${hue}-${step})`;

    const color = parseHsla(colorOf(hue, step), `${where} -> ${hue}-${step}`);
    return formatHsla(color, formatAlpha(alpha));
  };

  const themeNames = Object.keys(semantics).sort(compareStrings);
  assertPresent(themeNames.length > 0, 'в tokens.json нет семантики ни для одной темы');

  const semanticKeys = Object.keys(semantics[themeNames[0]]).sort(compareStrings);
  for (const theme of themeNames) {
    const keys = Object.keys(semantics[theme]).sort(compareStrings);
    assertPresent(
      keys.join(',') === semanticKeys.join(','),
      `тема "${theme}" имеет другой набор семантических ключей`,
    );
  }

  const heroUIEntries = Object.entries(heroUI).sort(([left], [right]) => compareStrings(left, right));
  for (const [variable, semantic] of heroUIEntries) {
    assertPresent(variable.startsWith('--'), `heroui: "${variable}" — ожидается имя CSS-переменной`);
    assertPresent(
      semanticKeys.includes(semantic),
      `heroui: "${variable}" ссылается на неизвестную семантику "${semantic}"`,
    );
    for (const theme of themeNames) {
      cssValueOf(semantics[theme][semantic], `semantics.${theme}.${semantic}`);
    }
  }

  // --- global.css ---------------------------------------------------------
  const css = [];
  // Первые строки — ровно те импорты, которых ждёт Uniwind: без них приложение не соберётся.
  css.push("@import 'tailwindcss';");
  css.push("@import 'uniwind';");
  // Стили кита — сразу после `uniwind` и ДО наших токенов (AD-52, AD-53): кит приносит
  // свои служебные классы и `--color-*`-алиасы, а наши `@theme`/`@layer theme` ниже
  // перекрывают их семантикой проекта, поэтому кит наследует палитру, а не наоборот.
  css.push("@import 'heroui-native/styles';");
  css.push('');
  css.push('/*');
  css.push(` * СГЕНЕРИРОВАНО ${GENERATED_SOURCE} из tokens/tokens.json — ${DO_NOT_EDIT}.`);
  css.push(' * Пересобрать: npm run tokens:gen');
  css.push(' *');
  css.push(` * ${todo}`);
  css.push(' */');
  css.push('');
  css.push('@theme {');
  for (const hue of hues) {
    for (const step of stepsPerHue[hue]) {
      css.push(`  --color-${hue}-${step}: ${primitiveLiteral(hue, step)};`);
    }
  }
  css.push('}');
  css.push('');
  css.push('/*');
  css.push(' * Семантика — единственное, что используют компоненты (AD-53).');
  css.push(' * Маппинг имён HeroUI ссылается только на семантику: собственных значений у него нет (UX-DR3).');
  css.push(' */');
  css.push('@layer theme {');
  css.push('  :root {');
  themeNames.forEach((theme, index) => {
    if (index > 0) css.push('');
    css.push(`    @variant ${theme} {`);
    for (const key of semanticKeys) {
      css.push(`      --color-${key}: ${cssValueOf(semantics[theme][key], `semantics.${theme}.${key}`)};`);
    }
    css.push('');
    for (const [variable, semantic] of heroUIEntries) {
      css.push(`      ${variable}: var(--color-${semantic});`);
    }
    css.push('    }');
  });
  css.push('  }');
  css.push('}');
  css.push('');

  // --- tokens.generated.ts -------------------------------------------------
  const ts = [];
  ts.push('/**');
  ts.push(` * СГЕНЕРИРОВАНО ${GENERATED_SOURCE} из tokens/tokens.json — ${DO_NOT_EDIT}.`);
  ts.push(' * Пересобрать: npm run tokens:gen');
  ts.push(' *');
  ts.push(` * ${todo}`);
  ts.push(' */');
  ts.push('');
  ts.push(`export const themes = [${themeNames.map((theme) => `'${theme}'`).join(', ')}] as const;`);
  ts.push('export type ThemeName = (typeof themes)[number];');
  ts.push('');
  ts.push('export const semanticKeys = [');
  for (const key of semanticKeys) ts.push(`  '${key}',`);
  ts.push('] as const;');
  ts.push('export type SemanticKey = (typeof semanticKeys)[number];');
  ts.push('');
  ts.push(`export const primitiveHues = [${hues.map((hue) => `'${hue}'`).join(', ')}] as const;`);
  ts.push('export type PrimitiveHue = (typeof primitiveHues)[number];');
  ts.push('');
  ts.push(`export const primitiveSteps = [${steps.map((step) => `'${step}'`).join(', ')}] as const;`);
  ts.push('export type PrimitiveStep = (typeof primitiveSteps)[number];');
  ts.push('');
  ts.push('/**');
  ts.push(' * Примитивы — внутренний слой: наружу из `shared/ui/tokens` уходят как `primitivesInternal`.');
  ts.push(' */');
  ts.push('export const palette = {');
  for (const hue of hues) {
    ts.push(`  ${hue}: {`);
    for (const step of stepsPerHue[hue]) {
      ts.push(`    '${step}': '${primitiveLiteral(hue, step)}',`);
    }
    ts.push('  },');
  }
  ts.push("} as const satisfies Record<PrimitiveHue, Readonly<Record<string, string>>>;");
  ts.push('');
  ts.push('/** Семантика: основной слой токенов. */');
  ts.push('export type ThemeTokens = { readonly [Key in SemanticKey]: string };');
  ts.push('');
  ts.push('export const tokens = {');
  for (const theme of themeNames) {
    ts.push(`  ${theme}: {`);
    for (const key of semanticKeys) {
      ts.push(`    '${key}': '${literalOf(semantics[theme][key], `semantics.${theme}.${key}`)}',`);
    }
    ts.push('  },');
  }
  ts.push('} as const satisfies Record<ThemeName, ThemeTokens>;');
  ts.push('');
  ts.push('/** Имена переменных HeroUI -> наши семантические ключи (UX-DR3). */');
  ts.push('export const heroUIMap = {');
  for (const [variable, semantic] of heroUIEntries) {
    ts.push(`  '${variable}': '${semantic}',`);
  }
  ts.push("} as const satisfies Record<`--${string}`, SemanticKey>;");
  ts.push('');
  ts.push('export const tokensMeta = {');
  ts.push("  source: 'tokens/tokens.json',");
  ts.push('  paletteIsTemporary: true,');
  ts.push(`  todo: ${JSON.stringify(todo)},`);
  ts.push('} as const;');
  ts.push('');

  mkdirSync(dirname(TS_FILE), { recursive: true });
  writeFileSync(CSS_FILE, `${css.join('\n')}`, 'utf8');
  writeFileSync(TS_FILE, `${ts.join('\n')}`, 'utf8');

  process.stdout.write(
    `tokens:gen: ${themeNames.length} темы, ${semanticKeys.length} семантических ключей, `
    + `${hues.length} палитры по ${steps.length} шагов -> global.css, src/shared/ui/tokens/tokens.generated.ts\n`,
  );
};

try {
  main();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}

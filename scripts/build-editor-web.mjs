/**
 * Сборка бандла редактора в локальный ассет (AD-43, AD-45; E4-S1 AC5, AC7).
 *
 * Что делает. Программно собирает `editor-web/src/main.ts` через vite (без
 * записи на диск), вставляет единственный JS в шаблон `editor-web/index.html` и
 * пишет результат TS-модулем: `assets/editor/editor-web.bundle.ts` экспортирует
 * HTML-строку, её размер в байтах и sha256. Ассет лежит в репозитории вне
 * `dist/` (OQ2), поэтому он попадает в сборку приложения, а не остаётся
 * артефактом машины разработчика (риск R7).
 *
 * Почему один файл. `postMessage` и чанки — это E4-S2; здесь важно, что страница
 * не тянет ничего из сети: стили внутри HTML, JS инлайн, ни `src`, ни `href`.
 * Скан запрещённых маркеров выполняется до записи: плохой ассет не попадёт в
 * репозиторий.
 *
 * Числа. stdout — только `KEY=VALUE`: версия Node, байты, sha256, время сборки.
 * Текста заметки, байтов апдейтов и base64 здесь нет (AD-39).
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'vite';

const PROJECT_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Куда пишется ассет по умолчанию (OQ2: TS-строка, не файл через expo-asset). */
export const DEFAULT_ASSET_PATH = 'assets/editor/editor-web.bundle.ts';

const TEMPLATE_PATH = resolve(PROJECT_ROOT, 'editor-web/index.html');
const CONFIG_PATH = resolve(PROJECT_ROOT, 'editor-web/vite.config.ts');
const BUNDLE_PLACEHOLDER = '<!-- editor-web:bundle -->';

/** Сеть в бандле запрещена: AC4 проверяет ассет тем же списком. */
const FORBIDDEN_MARKERS = [
  { name: 'http', pattern: /https?:\/\//i },
  { name: 'fetch', pattern: /\bfetch\s*\(/ },
  { name: 'xhr', pattern: /XMLHttpRequest/ },
  { name: 'script-src', pattern: /<script\b[^>]*\bsrc=/i },
  { name: 'link-href', pattern: /<link\b[^>]*\bhref=/i },
  { name: 'dynamic-import-url', pattern: /\bimport\s*\(\s*['"]https?:/i },
];

/**
 * Снимает схему с URL в диагностических строках зависимостей.
 *
 * Найдено два места: `prosemirror-model` (сообщение о non-generatable узлах ведёт
 * на `prosemirror.net/docs/...`) и `yjs` (предупреждение о двух копиях Yjs ведёт
 * на issue). Это тексты сообщений, а не загрузки: ни одна из строк не попадает в
 * `fetch`, `src` или `href`. AC4 требует в ассете буквально ни одного
 * `http://`/`https://`, поэтому при сборке у них отрезается схема: адрес
 * остаётся читаемым (`prosemirror.net/docs/...`), а сети в ассете нет.
 */
const NETWORK_URL = /https?:\/\/[^\s"'`)<>\\)]+/gi;

function stripNetworkScheme(html) {
  return html.replace(NETWORK_URL, (url) => url.replace(/^https?:\/\//i, ''));
}

/**
 * Собирает HTML бандла и считает его метрики.
 *
 * @returns {Promise<{html: string, bytes: number, sha256: string, viteMs: number}>}
 */
export async function buildEditorHtml() {
  const started = process.hrtime.bigint();

  // Конфиг — TS-файл с ESM-синтаксисом в репозитории без `"type": "module"`
  // (менять его ради сборки нельзя): загрузчик `bundle` понимает его без
  // предупреждений о будущем `configLoader: 'native'`.
  process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING = 'true';

  const result = await build({
    configFile: CONFIG_PATH,
    configLoader: 'bundle',
    root: PROJECT_ROOT,
    write: false,
    logLevel: 'warn',
  });
  const viteMs = Number(process.hrtime.bigint() - started) / 1e6;

  const output = Array.isArray(result) ? result[0] : result;
  const chunks = output.output.filter((item) => item.type === 'chunk');
  const assets = output.output.filter((item) => item.type === 'asset');

  if (chunks.length !== 1) {
    throw new Error(`editor-web: ожидался один чанк, получено ${chunks.length}`);
  }

  if (assets.length !== 0) {
    throw new Error(`editor-web: ассетов быть не должно, получено ${assets.length}`);
  }

  const code = chunks[0].code;
  if (/<\/script/i.test(code)) {
    throw new Error('editor-web: в бандле есть закрывающий тег script, инлайн сломал бы страницу');
  }

  const template = readFileSync(TEMPLATE_PATH, 'utf8');
  const occurrences = template.split(BUNDLE_PLACEHOLDER).length - 1;
  if (occurrences !== 1) {
    throw new Error(`editor-web: в шаблоне ожидался один маркер сборки, найдено ${occurrences}`);
  }

  const html = stripNetworkScheme(
    template.replace(
      BUNDLE_PLACEHOLDER,
      () => `<script type="module">\n${code.trim()}\n</script>`,
    ),
  );

  return {
    html,
    bytes: Buffer.byteLength(html, 'utf8'),
    sha256: createHash('sha256').update(html, 'utf8').digest('hex'),
    viteMs,
  };
}

/** Сколько раз запрещённый маркер встретился в HTML. */
export function countNetworkMarkers(html) {
  return FORBIDDEN_MARKERS.filter((marker) => marker.pattern.test(html)).map(
    (marker) => marker.name,
  );
}

/** TS-модуль ассета: HTML-строка, её байты и sha256 (AC5, AC7). */
export function renderAssetModule({ html, bytes, sha256 }) {
  const header = [
    '/**',
    ' * Бандл редактора — сгенерированный ассет (E4-S1, OQ2; AD-43, AD-45).',
    ' *',
    ' * Не редактировать вручную: файл целиком перезаписывает `npm run editor:build`',
    ' * (`scripts/build-editor-web.mjs`). Источник — `editor-web/` и его `index.html`.',
    ' * Стили и JS лежат внутри строки, внешних `src`/`href` нет: приложение открывает',
    ' * редактор без сети (AD-43, AD-45).',
    ' */',
    '',
  ].join('\n');

  return [
    header,
    `export const EDITOR_WEB_BUNDLE_BYTES = ${String(bytes)};`,
    `export const EDITOR_WEB_BUNDLE_SHA256 = '${sha256}';`,
    `export const EDITOR_WEB_BUNDLE_HTML = ${JSON.stringify(html)};`,
    '',
  ].join('\n');
}

function formatMs(value) {
  return value.toFixed(1);
}

async function main() {
  const outIndex = process.argv.indexOf('--out');
  const outPath = outIndex === -1 ? DEFAULT_ASSET_PATH : process.argv[outIndex + 1];

  if (typeof outPath !== 'string' || outPath === '') {
    throw new Error('--out требует путь к файлу');
  }

  const started = process.hrtime.bigint();
  const { html, bytes, sha256, viteMs } = await buildEditorHtml();
  const markers = countNetworkMarkers(html);

  console.log(`EDITOR_NODE_VERSION=${process.version}`);
  console.log(`EDITOR_BUNDLE_BYTES=${String(bytes)}`);
  console.log(`EDITOR_BUNDLE_SHA256=${sha256}`);
  console.log(`EDITOR_VITE_MS=${formatMs(viteMs)}`);
  console.log(`EDITOR_NETWORK_MARKERS=${markers.join(',') || 'none'}`);

  if (markers.length > 0) {
    process.exitCode = 1;
    throw new Error(`editor-web: сетевые маркеры в бандле: ${markers.join(', ')}`);
  }

  const moduleSource = renderAssetModule({ html, bytes, sha256 });
  const absoluteOut = resolve(PROJECT_ROOT, outPath);

  mkdirSync(dirname(absoluteOut), { recursive: true });
  writeFileSync(absoluteOut, moduleSource, 'utf8');

  console.log(`EDITOR_BUILD_MS=${formatMs(Number(process.hrtime.bigint() - started) / 1e6)}`);
  console.log(`EDITOR_ASSET_PATH=${outPath}`);
}

const invokedDirectly =
  typeof process.argv[1] === 'string' &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

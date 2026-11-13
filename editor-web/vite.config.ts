/**
 * Сборка бандла редактора (AD-43, AD-45; E4-S1 AC5, AC7).
 *
 * Почему библиотечный режим с фиксированным именем файла. Ассет должен быть
 * воспроизводимым байт-в-байт: хеш в имени чанка зависит от содержимого, но само
 * имя попадает в текст модуля и делает diff шумным. `lib` + `fileName` даёт один
 * детерминированный `editor-web.js`, а инлайн в HTML делает
 * `scripts/build-editor-web.mjs`.
 *
 * Почему `minify: 'oxc'`. В vite 8 это встроенный минификатор rolldown'а;
 * `minify: 'esbuild'` требует отдельного пакета `esbuild`, а зависимостей сверх
 * AR13 стори не добавляет.
 *
 * Почему нет `publicDir` и `assetsInlineLimit`. Ни одного файла-ассета у
 * редактора нет: стили лежат в `index.html`, картинок и шрифтов бандл не грузит
 * (AD-43: никаких сетевых загрузок, AD-45: ассет фиксируется на сборке).
 *
 * `root` не задаётся здесь: его передаёт `scripts/build-editor-web.mjs` (корень
 * репозитория), чтобы конфиг не зависел от `import.meta.url` и от того, из какого
 * каталога запущена команда.
 */

import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  appType: 'custom',
  publicDir: false,
  build: {
    target: 'es2022',
    minify: 'oxc',
    cssCodeSplit: false,
    sourcemap: false,
    reportCompressedSize: false,
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    lib: {
      entry: 'editor-web/src/main.ts',
      formats: ['es'],
      fileName: () => 'editor-web.js',
    },
  },
});

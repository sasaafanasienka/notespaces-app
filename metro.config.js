const path = require('node:path');

const { getDefaultConfig } = require('expo/metro-config');
const { withUniwindConfig } = require('uniwind/metro');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Uniwind — самый внешний враппер: он обязан видеть весь конфиг Metro (AD-52, AD-53).
const withCss = withUniwindConfig(config, {
  cssEntryFile: './global.css',
  // Типизация `className`: файл генерируется Uniwind и лежит в репозитории,
  // чтобы `tsc --noEmit` работал без запущенного Metro.
  dtsFile: './uniwind-types.d.ts',
});

/*
 * `lib0/webcrypto` → собственный шим (E2-S4, AD-27).
 *
 * `yjs` тянет `lib0/random` → `lib0/webcrypto`, а React Native-сборка этого
 * модуля требует `isomorphic-webcrypto`, которого нет в закреплённом стеке (и
 * добавлять его нельзя: эпик 2 разрешает ровно `yjs` и `lib0`). Без подмены
 * Metro падает на импорте и release-сборка не собирается.
 *
 * Подмена точечная: ровно один модуль, а не «выключить проверку exports» или
 * подменить весь `lib0`. Контракт (`getRandomValues`, `subtle`) и причина —
 * в `src/shared/lib/content/runtime/webcrypto.ts`.
 */
const lib0WebcryptoShim = path.resolve(
  __dirname,
  'src/shared/lib/content/runtime/webcrypto.ts',
);
const previousResolveRequest = withCss.resolver.resolveRequest;

withCss.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'lib0/webcrypto') {
    return { filePath: lib0WebcryptoShim, type: 'sourceFile' };
  }

  return previousResolveRequest === undefined
    ? context.resolveRequest(context, moduleName, platform)
    : previousResolveRequest(context, moduleName, platform);
};

module.exports = withCss;

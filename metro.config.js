const { getDefaultConfig } = require('expo/metro-config');
const { withUniwindConfig } = require('uniwind/metro');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Uniwind — самый внешний враппер: он обязан видеть весь конфиг Metro (AD-52, AD-53).
module.exports = withUniwindConfig(config, {
  cssEntryFile: './global.css',
  // Типизация `className`: файл генерируется Uniwind и лежит в репозитории,
  // чтобы `tsc --noEmit` работал без запущенного Metro.
  dtsFile: './uniwind-types.d.ts',
});

/**
 * Babel-конфиг NoteSpaces (AD-52).
 *
 * Порядок и состав плагинов — ровно тот, которого требуют `babel-preset-expo`
 * (Expo SDK 58), `react-native-reanimated` 4.7.1 / `react-native-worklets`
 * 0.13.1 и `heroui-native` 1.0.11:
 *
 * - `react-native-worklets/plugin` НЕ добавляется здесь руками. При наличии
 *   пакета `react-native-worklets` его подключает сам `babel-preset-expo`
 *   (`babel-preset-expo/build/configs/expo.js`, шаг «Automatically add
 *   worklets or reanimated plugin when package is installed»). Ручная строка
 *   ниже означала бы двойную обработку worklet-функций.
 * - `heroui-native` отдельного babel-плагина не требует: он собирается
 *   Uniwind'ом из CSS, а не babel-трансформацией.
 *
 * Конфиг Metro (`metro.config.js`) оборачивает базовый конфиг Expo в
 * `withUniwindConfig` — это требование и `uniwind`, и `heroui-native`.
 */
module.exports = function babelConfig(api) {
  api.cache(true);
  return {
    presets: ['babel-preset-expo'],
  };
};

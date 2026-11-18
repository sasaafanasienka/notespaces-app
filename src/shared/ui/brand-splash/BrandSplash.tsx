import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { WORDMARK_PATH } from './wordmark';

/**
 * Стартовый экран NoteSpaces.
 *
 * Почему SVG, а не картинка. Фон в макете — угловой градиент от тёплого
 * оранжевого через коричневый к тёмному, а словесный знак — path. Картинка
 * пришлось бы держать в нескольких плотностях и она бы обрезалась по-разному;
 * SVG масштабируется под любой экран и остаётся резким. Угловой градиент
 * приближён диагональным: `react-native-svg` не умеет conic-gradient, а
 * диагональ с теми же стопами даёт ту же смену цвета без нового пакета.
 *
 * Показывается, пока движок сессии восстанавливает vault: это первый экран
 * после нативной заставки, поэтому здесь уже виден бренд, а не синий фон.
 */
export function BrandSplash() {
  return (
    <View className="flex-1 bg-text" testID="brand-splash">
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 375 800"
        preserveAspectRatio="xMidYMid slice"
      >
        <Defs>
          <LinearGradient id="brand-splash-bg" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor="#F9B472" />
            <Stop offset="0.4" stopColor="#AE6651" />
            <Stop offset="1" stopColor="#1B2531" />
          </LinearGradient>
        </Defs>

        <Rect width="375" height="800" fill="url(#brand-splash-bg)" />

        <Path d={WORDMARK_PATH} fill="#F4F1EB" />
      </Svg>
    </View>
  );
}

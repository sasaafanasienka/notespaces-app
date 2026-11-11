import { useMemo, type ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { tv } from 'tailwind-variants';

/**
 * Screen — корневой контейнер экрана (AD-52).
 *
 * Отвечает за две вещи: фон из семантических токенов (`bg-bg`, AD-53) и
 * безопасные отступы `safe-area-context`. Отступы считаются в рантайме и
 * приходят как числа, поэтому это единственное место внутри `shared/ui`,
 * где допустим `style` с числовыми значениями (вне `shared/ui` такой
 * `style` и `StyleSheet` запрещены).
 */
const screen = tv({
  base: 'flex-1 bg-bg',
});

export type ScreenProps = {
  children?: ReactNode;
  className?: string;
  testID?: string;
};

export function Screen({ children, className, testID }: ScreenProps) {
  const insets = useSafeAreaInsets();

  const style = useMemo(
    () => ({
      paddingTop: insets.top,
      paddingBottom: insets.bottom,
      paddingLeft: insets.left,
      paddingRight: insets.right,
    }),
    [insets.top, insets.bottom, insets.left, insets.right],
  );

  return (
    <View className={screen({ className })} style={style} testID={testID}>
      {children}
    </View>
  );
}

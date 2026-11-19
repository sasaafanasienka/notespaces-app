import { useMemo, type ReactNode } from 'react';
import { KeyboardAvoidingView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { tv } from 'tailwind-variants';

/**
 * Screen — корневой контейнер экрана (AD-52).
 *
 * Отвечает за три вещи: фон из семантических токенов (`bg-bg`, AD-53),
 * безопасные отступы `safe-area-context` и подъём контента над клавиатурой.
 *
 * Нижний inset по умолчанию выключен: контент уходит до края экрана и
 * прокручивается под floating tab bar. Жестовую полосу + высоту бара списки
 * компенсируют через `useAppBottomInset`. `safeBottom` — для экранов без бара
 * (вход), где нижний safe-area всё ещё нужен на самом Screen.
 *
 * Почему клавиатура обрабатывается здесь, а не в каждом экране. На Android 15
 * с edge-to-edge `windowSoftInputMode="adjustResize"` больше не уменьшает окно,
 * поэтому поле ввода внизу уезжало под клавиатуру. `KeyboardAvoidingView` —
 * единственное место, где живёт это поведение: экран не знает о клавиатуре, а
 * форма получает подъём бесплатно. Отступ safe area при этом уже учтён
 * внешним `View`, поэтому `keyboardVerticalOffset` равен нулю.
 *
 * Отступы считаются в рантайме и приходят как числа, поэтому это единственное
 * место внутри `shared/ui`, где допустим `style` с числовыми значениями (вне
 * `shared/ui` такой `style` и `StyleSheet` запрещены).
 */
const screen = tv({
  base: 'flex-1 bg-bg',
});

export type ScreenProps = {
  children?: ReactNode;
  className?: string;
  testID?: string;
  /**
   * Нижний safe-area на самом Screen. По умолчанию `false`: контент edge-to-edge
   * снизу, clearance даёт scroll-inset под tab bar.
   */
  readonly safeBottom?: boolean;
};

export function Screen({ children, className, testID, safeBottom = false }: ScreenProps) {
  const insets = useSafeAreaInsets();

  const style = useMemo(
    () => ({
      paddingTop: insets.top,
      paddingBottom: safeBottom ? insets.bottom : 0,
      paddingLeft: insets.left,
      paddingRight: insets.right,
    }),
    [insets.top, insets.bottom, insets.left, insets.right, safeBottom],
  );

  return (
    <View className={screen({ className })} style={style} testID={testID}>
      <KeyboardAvoidingView className="flex-1" behavior="padding">
        {children}
      </KeyboardAvoidingView>
    </View>
  );
}

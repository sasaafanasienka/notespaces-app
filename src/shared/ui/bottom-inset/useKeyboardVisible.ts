import { useEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/**
 * Открыта ли экранная клавиатура (CAP-3).
 *
 * Почему эти события. `KeyboardAvoidingView`, который поднимает содержимое
 * `Screen`, слушает ровно их: `keyboardWillShow`/`keyboardWillHide` на iOS и
 * `keyboardDidShow`/`keyboardDidHide` на Android (см. `KeyboardAvoidingView.js`
 * в `react-native`). Значит отступ плаки переключается в тот же момент, когда
 * меняется сама геометрия экрана: без второго источника правды и без
 * `keyboardDidChangeFrame`, у которого нет парного события «клавиатура ушла».
 *
 * Почему не `useAnimatedKeyboard`. Он живёт на UI-потоке реанации и требует
 * worklet-обвязки ради одного булева значения; стиль, который мы меняем, —
 * обычный `paddingBottom` React-разметки.
 */
export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const ios = Platform.OS === 'ios';

    const show = Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', () => {
      setVisible(true);
    });
    const hide = Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => {
      setVisible(false);
    });

    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  return visible;
}

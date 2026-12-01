import type { ReactNode } from 'react';
import { View } from 'react-native';

import { useAppBottomInset } from './AppBottomInset';
import { resolveEditorBottomClearance } from './editorClearance';
import { useKeyboardVisible } from './useKeyboardVisible';

/**
 * Область редактора с запасом под плавающую нижнюю навигацию (CAP-2, CAP-3).
 *
 * Почему компонент, а не отступ на странице. `paddingBottom` — число, а вне
 * `shared/ui` числовой `style` запрещён (AD-52): отступы, посчитанные в
 * рантайме, живут здесь, как и в `Screen`. Страница получает поведение целиком:
 * ей не нужно ни знать про клавиатуру, ни пересчитывать отступ при её
 * появлении.
 *
 * Почему хук внутри, а не пропсом сверху. Смена видимости клавиатуры
 * перерисовывает только этот контейнер: страница заметки с документом и
 * контроллером моста остаётся нетронутой, а `children` приходят теми же
 * элементами, поэтому `EditorHost` не перемонтируется.
 */
export function EditorBottomPadded({
  children,
  testID,
}: {
  readonly children?: ReactNode;
  readonly testID?: string;
}) {
  const appBottomInset = useAppBottomInset();
  const keyboardVisible = useKeyboardVisible();
  const paddingBottom = resolveEditorBottomClearance({ keyboardVisible, appBottomInset });

  return (
    <View className="flex-1" style={{ paddingBottom }} testID={testID}>
      {children}
    </View>
  );
}

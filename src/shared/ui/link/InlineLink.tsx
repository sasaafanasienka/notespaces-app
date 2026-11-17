import type { ReactNode } from 'react';
import { Pressable } from 'react-native';

import { Text } from '../text';

/**
 * InlineLink — текст-ссылка внутри строки (AD-52).
 *
 * Зачем не `Button`. Ссылка «Зарегистрироваться» живёт в предложении
 * («Нет аккаунта? Зарегистрироваться») и не должна выглядеть кнопкой: у неё нет
 * рамки, высоты и фона, только акцентный текст и область нажатия. Поэтому
 * примитив — `Pressable` с `Text`, а не вариант кнопки.
 *
 * Почему `hint`. Ссылка стоит рядом с подписью и сообщением об ошибке и живёт на
 * той же ступени шкалы (12), иначе строка разъезжается по высоте.
 */
export type InlineLinkProps = {
  readonly children: ReactNode;
  readonly onPress: () => void;
  readonly testID?: string;
  readonly accessibilityLabel?: string;
};

export function InlineLink({ children, onPress, testID, accessibilityLabel }: InlineLinkProps) {
  return (
    <Pressable onPress={onPress} testID={testID} accessibilityRole="link" accessibilityLabel={accessibilityLabel}>
      <Text variant="hint" tone="accent" weight="medium">
        {children}
      </Text>
    </Pressable>
  );
}

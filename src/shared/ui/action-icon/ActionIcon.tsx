import { Pressable } from 'react-native';

import { Icon, type IconName, type IconTone } from '../icon';

/**
 * ActionIcon — кнопка-иконка для шапки и списков (AD-52).
 *
 * Зачем отдельный компонент. «Плюс» в заголовке, стрелка назад и действие строки
 * выглядят как иконки, но обязаны оставаться кнопками: у них есть зона нажатия,
 * `accessibilityRole`, подпись и состояние. Собранные на месте, они теряют
 * `hitSlop` и превращаются в картинку, по которой трудно попасть.
 *
 * Почему без фона. В шапке такая кнопка не должна конкурировать с заголовком;
 * визуально это иконка, а не «кнопка в рамке». Нажатие показывает платформенный
 * ripple/fade, отдельная заливка не нужна.
 */
export type ActionIconProps = {
  readonly icon: IconName;
  /** Подпись для скринридера; без неё иконка бессмысленна. */
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly tone?: IconTone;
  readonly size?: number;
  readonly testID?: string;
};

export function ActionIcon({
  icon,
  label,
  onPress,
  disabled = false,
  tone = 'default',
  size = 26,
  testID,
}: ActionIconProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={8}
      className="h-11 w-11 items-center justify-center rounded-full"
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Icon name={icon} size={size} tone={disabled ? 'muted' : tone} />
    </Pressable>
  );
}

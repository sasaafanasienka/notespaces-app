import type { ReactNode } from 'react';
import { Button as HeroButton } from 'heroui-native/button';

/**
 * Button — действие слоя `shared/ui` поверх `heroui-native/button` (AD-52).
 *
 * Наружу отдаём только наши варианты. Список намеренно узкий: `primary`
 * (акцент) и `danger` — единственные варианты кита, которые целиком
 * собираются из замапленных семантических переменных (`--accent`,
 * `--danger`). Варианты `secondary`/`tertiary`/`outline`/`ghost` в ките
 * опираются на `--default`/`--muted`, которых в `tokens/tokens.json` нет;
 * кастомная тема кита сверх маппинга токенов — вне объёма Story 1.3.
 */
const KIT_VARIANT = {
  primary: 'primary',
  danger: 'danger',
} as const;

export type ButtonProps = {
  children?: ReactNode;
  onPress?: () => void;
  variant?: keyof typeof KIT_VARIANT;
  size?: 'sm' | 'md' | 'lg';
  isDisabled?: boolean;
  className?: string;
  testID?: string;
  accessibilityLabel?: string;
};

export function Button({
  children,
  onPress,
  variant = 'primary',
  size = 'md',
  isDisabled = false,
  className,
  testID,
  accessibilityLabel,
}: ButtonProps) {
  return (
    <HeroButton
      variant={KIT_VARIANT[variant]}
      size={size}
      isDisabled={isDisabled}
      onPress={onPress}
      // Радиус как у полей ввода (`Input`: rounded-xl): кит рисует «пилюлю»
      // радиусом 3xl/4xl, и кнопка выбивалась из общей геометрии формы.
      className={className === undefined ? 'rounded-xl' : `rounded-xl ${className}`}
      testID={testID}
      accessibilityLabel={accessibilityLabel}
    >
      {children}
    </HeroButton>
  );
}

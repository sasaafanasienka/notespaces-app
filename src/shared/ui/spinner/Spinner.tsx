import { Spinner as HeroSpinner } from 'heroui-native';

/**
 * Spinner — индикатор ожидания (AD-52).
 *
 * Кит импортируется только внутри `shared/ui`, наружу отдаётся семантический
 * `tone`, а не hex: цвет идёт из тех же токенов, что текст и иконки. Размер
 * по умолчанию `sm` — в строке статуса крупный круг выглядит как отдельный
 * элемент, а не как состояние.
 */
export type SpinnerTone = 'default' | 'success' | 'danger';

export type SpinnerProps = {
  readonly size?: 'sm' | 'md' | 'lg';
  readonly tone?: SpinnerTone;
  readonly testID?: string;
};

export function Spinner({ size = 'sm', tone = 'default', testID }: SpinnerProps) {
  return <HeroSpinner size={size} color={tone} testID={testID} />;
}

import { Ionicons } from '@expo/vector-icons';
import { withUniwind } from 'uniwind';

/**
 * Icon — иконка слоя `shared/ui` (AD-52, AD-53).
 *
 * Зачем обёртка. Наружу не должны протекать ни `@expo/vector-icons`, ни его
 * `color`-проп: цвет задаётся семантикой (`accent-text`, `accent-accent`), и
 * иконка меняется вместе с темой, как текст. Киты и наборы иконок живут за
 * границей `shared/ui` — экран и виджет просят `tone`, а не hex.
 */
const StyledIonicons = withUniwind(Ionicons);

/** Имя иконки из набора Ionicons (типизировано глифами пакета). */
export type IconName = keyof typeof Ionicons.glyphMap;

/** Семантические роли цвета иконки. */
export type IconTone = 'default' | 'muted' | 'accent' | 'on-accent' | 'danger' | 'success';

const TONE_CLASS: Record<IconTone, string> = {
  default: 'accent-text',
  muted: 'accent-text-muted',
  accent: 'accent-accent',
  'on-accent': 'accent-on-accent',
  danger: 'accent-danger',
  success: 'accent-success',
};

export type IconProps = {
  readonly name: IconName;
  readonly size?: number;
  readonly tone?: IconTone;
};

export function Icon({ name, size = 24, tone = 'default' }: IconProps) {
  return <StyledIonicons name={name} size={size} colorClassName={TONE_CLASS[tone]} />;
}

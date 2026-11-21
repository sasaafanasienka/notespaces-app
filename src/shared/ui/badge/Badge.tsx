import type { ReactNode } from 'react';

import { Box } from '../box';
import { Text } from '../text';

/**
 * Badge — короткая метка-пилюля (AD-52).
 *
 * Зачем компонент. Метка workspace в шапке списка, роли в настройках области и
 * «активная» в списке областей — один и тот же визуальный элемент. Собранный на
 * месте, он разъезжается по отступам и радиусам; здесь одна форма и две роли
 * цвета: нейтральная поверхность и акцент.
 *
 * Почему `numberOfLines={1}`. Название workspace приходит с сервера и может
 * быть длинным; метка не должна ломать строку шапки на две.
 */
export type BadgeTone = 'neutral' | 'accent';

const CONTAINER: Record<BadgeTone, string> = {
  neutral: 'border border-border bg-surface',
  accent: 'bg-accent',
};

const TEXT_TONE: Record<BadgeTone, 'default' | 'on-accent'> = {
  neutral: 'default',
  accent: 'on-accent',
};

export type BadgeProps = {
  readonly children: ReactNode;
  readonly tone?: BadgeTone;
  readonly testID?: string;
  /**
   * Подпись для скринридера.
   *
   * Короткая метка («Дача», «Личная») не говорит, что это за элемент, поэтому
   * подпись приходит снаружи готовым текстом, а контейнер группируется в один
   * элемент с ролью: без этого читаются дочерние тексты, а не подпись (AD-52).
   */
  readonly accessibilityLabel?: string;
};

export function Badge({ children, tone = 'neutral', testID, accessibilityLabel }: BadgeProps) {
  return (
    <Box
      className={`self-start rounded-full px-2 py-0.5 ${CONTAINER[tone]}`}
      testID={testID}
      accessible={accessibilityLabel !== undefined}
      accessibilityRole={accessibilityLabel === undefined ? undefined : 'text'}
      accessibilityLabel={accessibilityLabel}
    >
      <Text variant="hint" weight="medium" tone={TEXT_TONE[tone]} numberOfLines={1}>
        {children}
      </Text>
    </Box>
  );
}

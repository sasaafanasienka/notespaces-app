import type { ReactNode } from 'react';

import { Box } from '../box';
import { Icon, type IconName } from '../icon';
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

/**
 * Тон иконки для каждого тона метки.
 *
 * Карта, а не тернарник: новый тон (`danger`, `success`) обязан получить решение
 * здесь, а не унаследовать `muted` молча. `on-accent` — потому что значок стоит
 * на акцентной заливке и обязан читаться вместе с текстом.
 */
const ICON_TONE: Record<BadgeTone, 'muted' | 'on-accent'> = {
  neutral: 'muted',
  accent: 'on-accent',
};

/**
 * Размер значка метки.
 *
 * Меньше минимального `ActionIcon` (16): пилюля — не кнопка, и значок в ней не
 * задаёт высоту строки, а лишь называет вид метки. Число одно на все бейджи,
 * чтобы «иконка чуть другого размера» не появилась на месте вызова.
 */
const ICON_SIZE = 12;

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
  /**
   * Иконка перед подписью.
   *
   * Нужна там, где бейджей в строке несколько и они разной природы: в корзине
   * рядом стоят тип заметки и папка, и одинаковые пилюли без иконки читались бы
   * как одно поле. Форма остаётся одна — значок лишь называет вид метки.
   */
  readonly icon?: IconName;
};

export function Badge({
  children,
  tone = 'neutral',
  testID,
  accessibilityLabel,
  icon,
}: BadgeProps) {
  return (
    <Box
      className={`flex-row items-center gap-1 self-start rounded-full px-2 py-0.5 ${CONTAINER[tone]}`}
      testID={testID}
      accessible={accessibilityLabel !== undefined}
      accessibilityRole={accessibilityLabel === undefined ? undefined : 'text'}
      accessibilityLabel={accessibilityLabel}
    >
      {icon === undefined ? null : (
        <Icon name={icon} size={ICON_SIZE} tone={ICON_TONE[tone]} />
      )}
      <Text
        variant="hint"
        weight="medium"
        tone={TEXT_TONE[tone]}
        numberOfLines={1}
        className="shrink"
      >
        {children}
      </Text>
    </Box>
  );
}

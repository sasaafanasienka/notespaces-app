import type { ReactNode } from 'react';
import { tv } from 'tailwind-variants';

import { Box } from '../box';

/**
 * Общий каркас строки списка.
 *
 * FlashList/ScrollView остаются edge-to-edge (scrollbar у края экрана), а эта
 * оболочка даёт боковой inset и дивайдер уже внутри него — линия не упирается
 * в край устройства. В RN `border` рисуется снаружи padding, поэтому нельзя
 * вешать `px` и `border-b` на один и тот же View. У последнего элемента списка
 * `bordered={false}` — линия под низом экрана/блока не нужна.
 */
const shell = tv({
  base: 'py-4',
  variants: {
    bordered: {
      true: 'border-b border-border',
      false: '',
    },
  },
  defaultVariants: {
    bordered: true,
  },
});

export type ListRowProps = {
  readonly children?: ReactNode;
  readonly className?: string;
  readonly testID?: string;
  /** Нижний дивайдер; у последнего элемента списка — `false`. */
  readonly bordered?: boolean;
};

export function ListRow({
  children,
  className,
  testID,
  bordered = true,
}: ListRowProps) {
  return (
    <Box paddingX="md" testID={testID}>
      <Box className={shell({ bordered, className })}>{children}</Box>
    </Box>
  );
}

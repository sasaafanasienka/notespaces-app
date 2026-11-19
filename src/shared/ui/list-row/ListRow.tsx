import type { ReactNode } from 'react';
import { tv } from 'tailwind-variants';

import { Box } from '../box';

/**
 * Общий каркас строки списка.
 *
 * FlashList/ScrollView остаются edge-to-edge (scrollbar у края экрана), а эта
 * оболочка даёт боковой inset и дивайдер уже внутри него — линия не упирается
 * в край устройства. В RN `border` рисуется снаружи padding, поэтому нельзя
 * вешать `px` и `border-b` на один и тот же View.
 */
const shell = tv({
  base: 'border-b border-border py-4',
});

export type ListRowProps = {
  readonly children?: ReactNode;
  readonly className?: string;
  readonly testID?: string;
  /** Нижний дивайдер; по умолчанию включён. */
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
      <Box className={bordered ? shell({ className }) : className}>{children}</Box>
    </Box>
  );
}

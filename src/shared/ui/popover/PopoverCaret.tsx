import { useColorScheme } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { tokens } from '@/shared/ui/tokens';

import { buildPopoverBubblePath, type BubbleCaret } from './bubblePath';
import type { PopoverPlacement } from './position';

/** Caret единого баббла: ширина основания / высота tip. */
export const POPOVER_CARET: BubbleCaret = { width: 16, height: 8 };

/** Скругление как `rounded-2xl` у прежнего chrome меню. */
export const POPOVER_BUBBLE_RADIUS = 16;

type PopoverBubbleProps = {
  readonly width: number;
  readonly contentHeight: number;
  readonly placement: PopoverPlacement;
  readonly arrowOffset: number;
};

/**
 * Фон+бордер меню одним SVG path (тело + caret).
 *
 * Не два треугольника поверх бокса: один контур, один `stroke`, один `fill` —
 * якорь и тело визуально одна фигура.
 */
export function PopoverBubble({
  width,
  contentHeight,
  placement,
  arrowOffset,
}: PopoverBubbleProps) {
  const scheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const height = contentHeight + POPOVER_CARET.height;
  const d = buildPopoverBubblePath({
    width,
    contentHeight,
    radius: POPOVER_BUBBLE_RADIUS,
    caret: POPOVER_CARET,
    placement,
    arrowOffset,
  });

  return (
    <Svg
      pointerEvents="none"
      width={width}
      height={height}
      style={{ position: 'absolute', left: 0, top: 0 }}
    >
      <Path
        d={d}
        fill={tokens[scheme]['surface-glass']}
        stroke={tokens[scheme].border}
        strokeWidth={1}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </Svg>
  );
}

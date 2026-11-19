import type { PopoverPlacement } from './position';

/** Геометрия caret у единого контура баббла. */
export type BubbleCaret = {
  readonly width: number;
  readonly height: number;
};

export type BubblePathInput = {
  readonly width: number;
  /** Высота тела без caret. */
  readonly contentHeight: number;
  readonly radius: number;
  readonly caret: BubbleCaret;
  readonly placement: PopoverPlacement;
  /** Центр tip относительно левого края (до inset). */
  readonly arrowOffset: number;
  /** Втянуть контур на половину stroke, чтобы обводка не клипалась. */
  readonly inset?: number;
};

/**
 * Один path: скруглённый прямоугольник + caret.
 *
 * Один stroke по этому path — непрерывный бордер без шва между телом и
 * треугольником. `arrowOffset` зажимается, чтобы caret не ломал углы.
 */
export function buildPopoverBubblePath({
  width,
  contentHeight,
  radius,
  caret,
  placement,
  arrowOffset,
  inset = 0.5,
}: BubblePathInput): string {
  const left = inset;
  const right = width - inset;
  const top = inset;
  const bottom = contentHeight + caret.height - inset;
  const bodyTop = placement === 'bottom' ? caret.height : top;
  const bodyBottom = placement === 'top' ? contentHeight - inset : bottom;
  const w = right - left;
  const bodyH = bodyBottom - bodyTop;
  const r = Math.min(radius, w / 2, Math.max(bodyH / 2, 0));
  const half = caret.width / 2;
  const minTip = left + r + half + 1;
  const maxTip = right - r - half - 1;
  const tipX = Math.max(minTip, Math.min(arrowOffset, maxTip));

  if (placement === 'bottom') {
    const y = bodyTop;
    return [
      `M ${left + r} ${y}`,
      `L ${tipX - half} ${y}`,
      `L ${tipX} ${top}`,
      `L ${tipX + half} ${y}`,
      `L ${right - r} ${y}`,
      `Q ${right} ${y} ${right} ${y + r}`,
      `L ${right} ${bottom - r}`,
      `Q ${right} ${bottom} ${right - r} ${bottom}`,
      `L ${left + r} ${bottom}`,
      `Q ${left} ${bottom} ${left} ${bottom - r}`,
      `L ${left} ${y + r}`,
      `Q ${left} ${y} ${left + r} ${y}`,
      'Z',
    ].join(' ');
  }

  const y = bodyBottom;
  return [
    `M ${left + r} ${top}`,
    `L ${right - r} ${top}`,
    `Q ${right} ${top} ${right} ${top + r}`,
    `L ${right} ${y - r}`,
    `Q ${right} ${y} ${right - r} ${y}`,
    `L ${tipX + half} ${y}`,
    `L ${tipX} ${bottom}`,
    `L ${tipX - half} ${y}`,
    `L ${left + r} ${y}`,
    `Q ${left} ${y} ${left} ${y - r}`,
    `L ${left} ${top + r}`,
    `Q ${left} ${top} ${left + r} ${top}`,
    'Z',
  ].join(' ');
}

export function bubbleOuterHeight(contentHeight: number, caretHeight: number): number {
  return contentHeight + caretHeight;
}

/**
 * Позиция поповера относительно якоря и окна.
 *
 * Здесь нет React и размеров экрана: на вход — прямоугольники, на выход —
 * `top/left`, сторона и смещение caret. Поэтому правило проверяется без рендера,
 * а компонент остаётся тонкой обвязкой над `measureInWindow`.
 *
 * Приоритет: снизу, если меню целиком помещается до нижней границы (окно минус
 * зарезервированная полоса — таб-бар); иначе сверху; если не помещается никуда —
 * сторона с большим запасом, а `top` прижимается к границам. Так меню никогда не
 * уезжает под таббар и не обрезается краем экрана.
 *
 * `arrowOffset` — X острия caret относительно левого края меню: центр якоря,
 * зажатый внутрь меню с отступом, чтобы треугольник не вылезал за скругление.
 */
export type Rect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type PopoverPlacement = 'bottom' | 'top';

export type PopoverPositionInput = {
  readonly anchor: Rect;
  readonly menu: { readonly width: number; readonly height: number };
  readonly viewport: { readonly width: number; readonly height: number };
  /** Минимальный отступ от краёв окна. */
  readonly margin?: number;
  /** Зазор между якорем и меню. */
  readonly gap?: number;
  /** Полоса снизу, которую нельзя занимать (таб-бар и безопасная зона). */
  readonly reservedBottom?: number;
  /** Отступ caret от боковых краёв меню (не залезать на скругление). */
  readonly arrowInset?: number;
};

export type PopoverPosition = {
  readonly top: number;
  readonly left: number;
  readonly placement: PopoverPlacement;
  /** Центр caret по X относительно левого края меню. */
  readonly arrowOffset: number;
};

export function resolvePopoverPosition({
  anchor,
  menu,
  viewport,
  margin = 12,
  gap = 6,
  reservedBottom = 0,
  arrowInset = 16,
}: PopoverPositionInput): PopoverPosition {
  const maxBottom = viewport.height - reservedBottom - margin;
  const spaceBelow = maxBottom - (anchor.y + anchor.height) - gap;
  const spaceAbove = anchor.y - margin - gap;

  const placement: PopoverPlacement =
    menu.height <= spaceBelow
      ? 'bottom'
      : menu.height <= spaceAbove
        ? 'top'
        : spaceBelow >= spaceAbove
          ? 'bottom'
          : 'top';

  const preferredTop =
    placement === 'bottom' ? anchor.y + anchor.height + gap : anchor.y - menu.height - gap;

  const top = Math.max(
    margin,
    Math.min(preferredTop, maxBottom - menu.height),
  );

  const left = Math.max(
    margin,
    Math.min(
      anchor.x + anchor.width - menu.width,
      viewport.width - menu.width - margin,
    ),
  );

  const tipX = anchor.x + anchor.width / 2 - left;
  const minArrow = Math.min(arrowInset, menu.width / 2);
  const maxArrow = Math.max(minArrow, menu.width - arrowInset);
  const arrowOffset = Math.max(minArrow, Math.min(tipX, maxArrow));

  return { top, left, placement, arrowOffset };
}

import { useEffect, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Modal, Pressable, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { POPOVER_CARET, PopoverBubble } from './PopoverCaret';
import { bubbleOuterHeight } from './bubblePath';
import { resolvePopoverPosition, type Rect } from './position';

/**
 * Popover — меню-баббл, привязанный к кнопке (AD-52).
 *
 * Почему `Modal`, а не абсолютный слой в строке. Строка живёт в `ScrollView` с
 * обрезкой: выпадающее меню было бы обрезано границей списка. `Modal` вынимает
 * слой из раскладки, а координаты считаются по окну.
 *
 * Почему позиция не задаётся вызывающим. Кнопка может стоять у нижнего края (и
 * над ней таб-бар): открытие вниз перекрыло бы его. `resolvePopoverPosition`
 * выбирает сторону и прижимает меню к границам; вызывающий передаёт только
 * якорь и зарезервированную полосу снизу.
 *
 * Почему меню сначала невидимо. Ширину и высоту содержимого знает только
 * раскладка; показать меню в угаданной позиции и потом прыгнуть — хуже, чем
 * один кадр прозрачности. Без `width` меню shrink-wrap'ится по самой широкой
 * кнопке; с `width` — фиксированная ширина.
 *
 * Chrome — один SVG path (тело + caret): общий fill/stroke без шва. Вызывающий
 * не рисует `border`/`bg` у children — иначе получится второй контур.
 */
export type PopoverAnchorRef = RefObject<ComponentRef<typeof View> | null>;

export type PopoverProps = {
  readonly visible: boolean;
  readonly anchorRef: PopoverAnchorRef;
  readonly onClose: () => void;
  readonly children: ReactNode;
  /**
   * Фиксированная ширина меню. Без неё ширина берётся из содержимого (самая
   * широкая кнопка), высота всегда измеряется по раскладке.
   */
  readonly width?: number;
  /** Полоса снизу, которую меню не должно занимать (таб-бар + safe area). */
  readonly reservedBottom?: number;
};

type ContentSize = {
  readonly width: number;
  readonly height: number;
};

export function Popover({
  visible,
  anchorRef,
  onClose,
  children,
  width,
  reservedBottom = 0,
}: PopoverProps) {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const [contentSize, setContentSize] = useState<ContentSize | null>(null);

  useEffect(() => {
    if (!visible) {
      setAnchor(null);
      setContentSize(null);
      return;
    }

    let frame: number | null = null;
    let stopped = false;

    /**
     * Меню должно ехать вместе с кнопкой, а не оставаться на месте при скролле.
     * `measureInWindow` — единственный способ узнать новую позицию: `ScrollView`
     * не рассылает события вложенным детям. Опрос в `requestAnimationFrame`
     * останавливается сразу при закрытии; состояние обновляется только при
     * реальном изменении, поэтому лишних ререндеров нет.
     */
    const follow = () => {
      anchorRef.current?.measureInWindow((x, y, measuredWidth, measuredHeight) => {
        if (stopped) return;

        setAnchor((previous) =>
          previous !== null &&
          previous.x === x &&
          previous.y === y &&
          previous.width === measuredWidth &&
          previous.height === measuredHeight
            ? previous
            : { x, y, width: measuredWidth, height: measuredHeight },
        );

        frame = requestAnimationFrame(follow);
      });
    };

    frame = requestAnimationFrame(follow);

    return () => {
      stopped = true;

      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [visible, anchorRef]);

  const contentWidth = width ?? contentSize?.width ?? null;
  const contentHeight = contentSize?.height ?? null;
  const outerHeight =
    contentHeight === null ? null : bubbleOuterHeight(contentHeight, POPOVER_CARET.height);

  const position =
    anchor === null || contentWidth === null || outerHeight === null
      ? null
      : resolvePopoverPosition({
          anchor,
          menu: { width: contentWidth, height: outerHeight },
          viewport: { width: window.width, height: window.height },
          reservedBottom: reservedBottom + insets.bottom,
          // Tip почти упирается в якорь: caret входит в высоту меню.
          gap: 2,
        });

  const caretPadTop = position?.placement === 'bottom' ? POPOVER_CARET.height : 0;
  const caretPadBottom = position?.placement === 'top' ? POPOVER_CARET.height : 0;

  return (
    <Modal
      transparent
      visible={visible}
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View className="flex-1">
        <Pressable className="absolute inset-0" onPress={onClose} />

        <View
          style={{
            position: 'absolute',
            top: position?.top ?? anchor?.y ?? 0,
            left: position?.left ?? anchor?.x ?? 0,
            ...(width === undefined ? null : { width }),
            opacity: position === null ? 0 : 1,
          }}
        >
          {position !== null && contentWidth !== null && contentHeight !== null ? (
            <PopoverBubble
              width={contentWidth}
              contentHeight={contentHeight}
              placement={position.placement}
              arrowOffset={position.arrowOffset}
            />
          ) : null}

          <View
            style={{
              paddingTop: caretPadTop,
              paddingBottom: caretPadBottom,
            }}
          >
            <View
              className="p-2"
              style={width === undefined ? undefined : { width }}
              onLayout={(event) => {
                const next = {
                  width: event.nativeEvent.layout.width,
                  height: event.nativeEvent.layout.height,
                };

                setContentSize((previous) =>
                  previous !== null &&
                  previous.width === next.width &&
                  previous.height === next.height
                    ? previous
                    : next,
                );
              }}
            >
              {children}
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
}

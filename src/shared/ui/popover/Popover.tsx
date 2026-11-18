import { useEffect, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Modal, Pressable, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { resolvePopoverPosition, type Rect } from './position';

/**
 * Popover — меню, привязанное к кнопке (AD-52).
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
 * Почему меню сначала невидимо. Высоту содержимого знает только раскладка;
 * показать меню в угаданной позиции и потом прыгнуть — хуже, чем один кадр
 * прозрачности.
 */
export type PopoverAnchorRef = RefObject<ComponentRef<typeof View> | null>;

export type PopoverProps = {
  readonly visible: boolean;
  readonly anchorRef: PopoverAnchorRef;
  readonly onClose: () => void;
  readonly children: ReactNode;
  /** Ширина меню; высота измеряется по содержимому. */
  readonly width?: number;
  /** Полоса снизу, которую меню не должно занимать (таб-бар + safe area). */
  readonly reservedBottom?: number;
};

export function Popover({
  visible,
  anchorRef,
  onClose,
  children,
  width = 220,
  reservedBottom = 0,
}: PopoverProps) {
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [anchor, setAnchor] = useState<Rect | null>(null);
  const [menuHeight, setMenuHeight] = useState<number | null>(null);

  useEffect(() => {
    if (!visible) {
      setAnchor(null);
      setMenuHeight(null);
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

  const position =
    anchor === null || menuHeight === null
      ? null
      : resolvePopoverPosition({
          anchor,
          menu: { width, height: menuHeight },
          viewport: { width: window.width, height: window.height },
          reservedBottom: reservedBottom + insets.bottom,
        });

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
            width,
            opacity: position === null ? 0 : 1,
          }}
          onLayout={(event) => {
            setMenuHeight(event.nativeEvent.layout.height);
          }}
        >
          {children}
        </View>
      </View>
    </Modal>
  );
}

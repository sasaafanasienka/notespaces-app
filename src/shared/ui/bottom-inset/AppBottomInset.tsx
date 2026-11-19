import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { View } from 'react-native';

/**
 * Нижний inset под floating tab bar.
 *
 * Бар рисуется поверх контента (`absolute`), поэтому списки и ScrollView
 * сами добавляют `paddingBottom`, иначе последняя строка прячется под pill.
 * Высоту сообщает `AppTabBarHost` через `reportAppBottomInset` (onLayout).
 * Без бара (вход) значение — `0`: экраны с `Screen safeBottom` берут
 * жестовую полосу сами.
 */

/** Воздух над pill, чтобы крайняя строка не липла к бару. */
const SCROLL_BOTTOM_GAP = 8;

const AppBottomInsetContext = createContext(0);

const AppBottomInsetReporterContext = createContext<
  ((height: number) => void) | null
>(null);

export function AppBottomInsetProvider({ children }: { readonly children: ReactNode }) {
  const [inset, setInset] = useState(0);
  const report = useCallback((height: number) => {
    setInset((previous) => (previous === height ? previous : height));
  }, []);

  const reporter = useMemo(() => report, [report]);

  return (
    <AppBottomInsetReporterContext.Provider value={reporter}>
      <AppBottomInsetContext.Provider value={inset}>{children}</AppBottomInsetContext.Provider>
    </AppBottomInsetReporterContext.Provider>
  );
}

/** Текущий низ: высота overlay-бара (включая safe area), либо 0. */
export function useAppBottomInset(): number {
  return useContext(AppBottomInsetContext);
}

/** `paddingBottom` для FlashList / ScrollView contentContainerStyle. */
export function useAppScrollPaddingBottom(): number {
  return useAppBottomInset() + SCROLL_BOTTOM_GAP;
}

/**
 * flex-1 контейнер с нижним clearance под бар (empty/error без своего скролла).
 *
 * Числовой `paddingBottom` живёт здесь, в `shared/ui`: страницам нельзя `style`.
 */
export function AppBottomPadded({
  children,
  className,
  testID,
}: {
  readonly children?: ReactNode;
  readonly className?: string;
  readonly testID?: string;
}) {
  const paddingBottom = useAppScrollPaddingBottom();

  return (
    <View className={className} style={{ flex: 1, paddingBottom }} testID={testID}>
      {children}
    </View>
  );
}

/** Репортёр для `AppTabBarHost`: записать измеренную высоту или `0`, если бар скрыт. */
export function useReportAppBottomInset(): (height: number) => void {
  const report = useContext(AppBottomInsetReporterContext);

  return report ?? (() => undefined);
}

import { BlurTargetView } from 'expo-blur';
import {
  createContext,
  useContext,
  useRef,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { View, type ViewProps } from 'react-native';

/**
 * Цель для `BlurView` на Android (SDK 55+): без `blurTarget` blur падает в
 * полупрозрачный View. Provider держит ref; `AppBlurTarget` вешает его на
 * контент экрана; overlay-бар снаружи читает тот же ref через хук.
 */
const AppBlurTargetContext = createContext<
  RefObject<ComponentRef<typeof View> | null> | null
>(null);

export type AppBlurTargetProviderProps = {
  readonly children?: ReactNode;
};

export function AppBlurTargetProvider({ children }: AppBlurTargetProviderProps) {
  const ref = useRef<ComponentRef<typeof View> | null>(null);
  return (
    <AppBlurTargetContext.Provider value={ref}>{children}</AppBlurTargetContext.Provider>
  );
}

export type AppBlurTargetProps = {
  readonly children?: ReactNode;
  readonly style?: ViewProps['style'];
};

export function AppBlurTarget({ children, style }: AppBlurTargetProps) {
  const ref = useContext(AppBlurTargetContext);
  if (ref === null) {
    throw new Error('AppBlurTarget must be used inside AppBlurTargetProvider');
  }

  return (
    <BlurTargetView ref={ref} style={style}>
      {children}
    </BlurTargetView>
  );
}

/** Ref экрана под floating chrome; для `BlurView.blurTarget`. */
export function useAppBlurTarget():
  | RefObject<ComponentRef<typeof View> | null>
  | undefined {
  return useContext(AppBlurTargetContext) ?? undefined;
}

import { Skeleton as HeroSkeleton } from 'heroui-native/skeleton';
import { tv } from 'tailwind-variants';

/**
 * Skeleton — заглушка загрузки слоя `shared/ui` поверх `heroui-native/skeleton`
 * (AD-52, AD-53).
 *
 * Наружу отдаются только наши варианты: классы цвета приходят из семантического
 * токена `surface-raised`, а анимация ограничена тремя значениями кита. Экран
 * списка не знает ни про `heroui-native`, ни про его `variant`-словарь, поэтому
 * замена кита — правка этого файла, а не строк списка (NFR4).
 *
 * По умолчанию — `pulse` (анимация прозрачности), а не `shimmer`: скелетоны
 * видны только на первом кадре списка, и лишний слой с градиентом на этом
 * кадре ничего не даёт (замер холодного старта, Story 1.6).
 */
const skeleton = tv({
  base: 'rounded-md bg-surface-raised',
});

export type SkeletonProps = {
  className?: string;
  variant?: 'shimmer' | 'pulse' | 'none';
  testID?: string;
};

export function Skeleton({ className, variant = 'pulse', testID }: SkeletonProps) {
  return (
    <HeroSkeleton variant={variant} className={skeleton({ className })} testID={testID} />
  );
}

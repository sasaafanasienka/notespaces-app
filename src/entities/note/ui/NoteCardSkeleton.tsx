import { Box, Skeleton } from '@/shared/ui';

/**
 * Скелетон карточки сетки (AC6, UX-DR5; `page-layouts.md`).
 *
 * Повторяет форму карточки: та же рамка, тот же радиус и та же минимальная
 * высота 148, заголовок в две строки и две строки превью. Догрузка добавляет
 * такие же заглушки в ту же сетку, поэтому переход «скелетоны → данные» и
 * появление новой страницы не двигают вёрстку.
 *
 * Строка корзины сохраняет свой скелетон (`NoteListRowSkeleton`): корзина
 * остаётся построчной.
 */
export type NoteCardSkeletonProps = {
  /** `testID` заглушки: `note-row-skeleton` в списке заменён на карточный. */
  readonly testID?: string;
};

export function NoteCardSkeleton({ testID = 'note-card-skeleton' }: NoteCardSkeletonProps) {
  return (
    <Box
      className="flex-auto rounded-2xl border border-border bg-surface p-3 min-h-[148px]"
      testID={testID}
    >
      <Box gap="xs">
        <Skeleton className="h-5 w-3/5" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-1/3" />
      </Box>
    </Box>
  );
}

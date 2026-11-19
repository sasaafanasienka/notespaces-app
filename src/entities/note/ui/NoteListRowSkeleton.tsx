import { Box, ListRow, Skeleton } from '@/shared/ui';

/**
 * Скелетон строки списка на время первой загрузки (AC6, UX-DR5).
 *
 * Повторяет форму строки: дивайдер, заголовок, две строки превью и бейдж типа.
 * На первом кадре видно не менее восьми заглушек, поэтому переход к данным не
 * двигает вёрстку. Оболочка — тот же `ListRow`, что у живой строки: inset и
 * дивайдер не у края экрана.
 */
export type NoteListRowSkeletonProps = {
  /** У последнего скелетона в пачке дивайдер не рисуем. */
  readonly bordered?: boolean;
};

export function NoteListRowSkeleton({ bordered = true }: NoteListRowSkeletonProps) {
  return (
    <ListRow bordered={bordered} testID="note-row-skeleton">
      <Box gap="xs">
        <Skeleton className="h-5 w-3/5" />
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-1/3" />
      </Box>
    </ListRow>
  );
}

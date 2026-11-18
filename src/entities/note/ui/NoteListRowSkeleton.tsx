import { Box, Skeleton } from '@/shared/ui';

/**
 * Скелетон строки списка на время первой загрузки (AC6, UX-DR5).
 *
 * Повторяет форму строки: дивайдер, заголовок, две строки превью и бейдж типа.
 * На первом кадре видно не менее восьми заглушек, поэтому переход к данным не
 * двигает вёрстку.
 */
export function NoteListRowSkeleton() {
  return (
    <Box
      className="border-b border-border py-4"
      gap="xs"
      testID="note-row-skeleton"
    >
      <Skeleton className="h-5 w-3/5" />
      <Skeleton className="h-4 w-4/5" />
      <Skeleton className="h-4 w-1/3" />
    </Box>
  );
}

/**
 * Скелетоны загрузки открытой заметки (E3-S6, AC2).
 *
 * Не меньше восьми заглушек той же формы, что и текст: пустой кадр нельзя
 * принять за «заметка пустая», и переход «скелетоны → контент» не двигает
 * вёрстку. Число приходит из ядра экрана (`NOTE_VIEW_MIN_SKELETONS`), а не
 * задаётся здесь, — иначе AC2 проверялся бы в двух местах с разными числами.
 */

import { COPY } from '@/shared/config';
import { Box, Skeleton, Text } from '@/shared/ui';

export type NoteViewLoadingProps = {
  /** Сколько скелетонов показать; по контракту — не меньше восьми. */
  readonly count: number;
};

/** Разная ширина строк: ровный столбик выглядел бы как один блок. */
const LINE_WIDTHS = ['w-full', 'w-11/12', 'w-4/5', 'w-full', 'w-3/4', 'w-5/6', 'w-full', 'w-2/3'];

/** Заглушка заголовка и тела (AC2). */
export function NoteViewLoading({ count }: NoteViewLoadingProps) {
  return (
    <Box padding="md" gap="sm" testID="note-view-loading">
      {Array.from({ length: count }, (_, index) => (
        <Skeleton
          key={`note-view-skeleton-${index}`}
          className={`${LINE_WIDTHS[index % LINE_WIDTHS.length]} ${index === 0 ? 'h-7' : 'h-4'}`}
        />
      ))}
      <Text variant="caption" tone="muted">
        {COPY.noteView.loading}
      </Text>
    </Box>
  );
}

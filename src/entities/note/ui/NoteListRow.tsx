import { memo } from 'react';

import type { NoteProjection } from '@/shared/lib/storage';
import { Box, Text } from '@/shared/ui';
import { formatNoteDate, formatNoteTitle, formatNoteType } from '../model/noteRowFormat';

/**
 * Строка списка заметок (AC2, AC3).
 *
 * Что показывает: заголовок, если он есть, иначе детерминированный плейсхолдер
 * «тип и дата» (AD-47), а во второй строке — тип (`TEXT`/`CHECKLIST` подписью
 * для человека) и дату `updated_at` в локали `ru`.
 *
 * Цвета и отступы — только из `shared/ui` и семантических токенов: ни hex, ни
 * `StyleSheet`, ни прямых импортов кита (AD-52, AD-53). `memo` здесь не
 * «оптимизация на будущее», а требование скролла: FlashList переиспользует
 * ячейки, и строка с неизменившимися данными не должна перерисовываться на
 * каждом кадре прокрутки.
 */
export type NoteListRowProps = {
  readonly note: NoteProjection;
  /**
   * Заголовок, только что записанный контентным слоем (E2-S5, AC5).
   *
   * `undefined` — «ничего нового»: показывается `notes.title` из проекции.
   * `null` — контент скачан, но заголовок пуст: показывается плейсхолдер.
   * Значение приходит из памяти, потому что читатель базы видит запись
   * отдельного соединения не мгновенно (AD-25), а база остаётся долговечным
   * источником: при следующем чтении строки значение придёт из `notes.title`.
   */
  readonly title?: string | null;
};

export const NoteListRow = memo(function NoteListRow({ note, title }: NoteListRowProps) {
  const effectiveTitle = title === undefined ? note.title : title;

  return (
    <Box
      background="surface"
      border="subtle"
      radius="md"
      padding="md"
      gap="sm"
      className="mx-4 my-1"
      testID={`note-row-${note.id}`}
    >
      <Text variant="body" weight="medium" numberOfLines={2}>
        {formatNoteTitle({ ...note, title: effectiveTitle })}
      </Text>
      <Text variant="caption" tone="muted">
        {`${formatNoteType(note.type)} · ${formatNoteDate(note.updatedAt)}`}
      </Text>
    </Box>
  );
});

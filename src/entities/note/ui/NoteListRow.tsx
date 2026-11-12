import { memo } from 'react';

import type { NoteProjection } from '@/shared/lib/storage';
import { Box, Text } from '@/shared/ui';
import {
  formatNoteDate,
  formatNoteRow,
  formatNoteType,
  type NoteRowContentState,
} from '../model/noteRowFormat';

/**
 * Строка списка заметок (AC2, E2-S7).
 *
 * Что показывает: заголовок, если контент скачан, иначе детерминированный
 * плейсхолдер «тип и дата» (AD-47); ниже — тип и дату, и, пока контента нет,
 * отдельную пометку «контент не загружен» / «контент не загружен, нужна сеть».
 * Пометки различаются `testID` (`note-row-content-missing` /
 * `note-row-content-unavailable`), потому что причины разные: «ещё не скачано»
 * ждёт окна префетча, `unavailable` без сети не восстановится (AD-55).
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
  /**
   * Состояние контента строки (AC2).
   *
   * По умолчанию `missing` — «контент ещё не скачан»: это и есть состояние
   * строки до первого окна префетча, поэтому умолчание не врёт. Значение
   * приходит из `entities/note` (`useNoteContentPrefetch`), а не считается
   * строкой: у строки нет ни базы, ни сети (AD-41, AD-50).
   */
  readonly contentState?: NoteRowContentState;
};

export const NoteListRow = memo(function NoteListRow({
  note,
  title,
  contentState = 'missing',
}: NoteListRowProps) {
  const effectiveTitle = title === undefined ? note.title : title;
  const view = formatNoteRow({ ...note, title: effectiveTitle }, contentState);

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
        {view.title}
      </Text>
      <Text variant="caption" tone="muted">
        {`${formatNoteType(note.type)} · ${formatNoteDate(note.updatedAt)}`}
      </Text>
      {view.notice === null ? null : (
        <Text variant="caption" tone="muted" testID={view.notice.testID}>
          {view.notice.text}
        </Text>
      )}
    </Box>
  );
});

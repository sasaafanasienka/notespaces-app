import { memo } from 'react';
import { Pressable } from 'react-native';

import type { NoteProjection } from '@/shared/lib/storage';
import { Box, Text } from '@/shared/ui';
import {
  formatNoteDate,
  formatNoteRow,
  formatNoteType,
  type NoteRowContentState,
} from '../model/noteRowFormat';
import type { NoteSyncState } from '../model/useNoteSyncState';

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
  /**
   * Нажатие на строку (E3-S6, AC1 — разрешённая узкая правка Epic 2).
   *
   * Строка не решает, куда ведёт нажатие: навигация — дело страницы списка
   * (AD-50). Обработчик получает `noteId` строки и остаётся стабильным между
   * рендерами, поэтому `memo` продолжает работать. Без обработчика строка
   * остаётся статичной, как раньше.
   */
  readonly onPress?: (noteId: string) => void;
  /**
   * Состояние синхронизации строки (E6-S6, AC7).
   *
   * Приходит из `entities/note` (`useNoteSyncStates`) и только оттуда: строка не
   * читает outbox и не решает, что значит `PARKED` — она рисует готовую пометку.
   * Отсутствие состояния — «проблем нет».
   */
  readonly sync?: NoteSyncState;
};

export const NoteListRow = memo(function NoteListRow({
  note,
  title,
  contentState = 'missing',
  onPress,
  sync,
}: NoteListRowProps) {
  const effectiveTitle = title === undefined ? note.title : title;
  const view = formatNoteRow({ ...note, title: effectiveTitle }, contentState, undefined, sync ?? null);

  return (
    <Pressable
      onPress={onPress === undefined ? undefined : () => onPress(note.id)}
      disabled={onPress === undefined}
      className="mx-4 my-1"
      testID={`note-row-${note.id}`}
      accessibilityRole="button"
    >
      <Box background="surface" border="subtle" radius="md" padding="md" gap="sm">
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
        {view.syncNotice === null ? null : (
          <Text variant="caption" tone={view.syncNotice.tone} testID={view.syncNotice.testID}>
            {view.syncNotice.text}
          </Text>
        )}
      </Box>
    </Pressable>
  );
});

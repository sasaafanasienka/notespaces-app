import { memo } from 'react';
import { Pressable } from 'react-native';

import type { NoteProjection } from '@/shared/lib/storage';
import { Badge, Box, Text } from '@/shared/ui';

import {
  formatNoteRow,
  formatNoteType,
  type NoteRowContentState,
} from '../model/noteRowFormat';
import type { NoteSyncState } from '../model/useNoteSyncState';

/**
 * Строка списка заметок (AC2, E2-S7).
 *
 * Вёрстка повторяет строку области: дивайдер вместо карточки, заголовок
 * ступенью `subtitle`, под ним начало текста, ниже — бейдж типа. Заголовок
 * берётся из заметки; если его нет, показываем начало текста, а не
 * «Text · Jan 1»: пользователь узнаёт заметку по первым словам.
 *
 * Превью приходит из prefetch (`notes.previews`), потому что в проекции текста
 * нет — только заголовок и метаданные. Пока контент не скачан, вместо текста
 * остаётся прежняя пометка о состоянии контента, а не выдуманный отрывок.
 *
 * `memo` здесь не «оптимизация на будущее», а требование скролла: FlashList
 * переиспользует ячейки, и строка с неизменившимися данными не должна
 * перерисовываться на каждом кадре прокрутки.
 */
export type NoteListRowProps = {
  readonly note: NoteProjection;
  /**
   * Заголовок, только что записанный контентным слоем (E2-S5, AC5).
   *
   * `undefined` — «ничего нового»: показывается `notes.title` из проекции.
   * `null` — контент скачан, но заголовок пуст: показывается начало текста или
   * плейсхолдер.
   */
  readonly title?: string | null;
  /**
   * Начало текста заметки из prefetch. `undefined` — контент ещё не прочитан;
   * пустая строка — прочитан, но текста нет.
   */
  readonly preview?: string;
  /** Состояние контента строки (AC2). */
  readonly contentState?: NoteRowContentState;
  /** Нажатие на строку; без обработчика строка статична. */
  readonly onPress?: (noteId: string) => void;
  /** Состояние синхронизации строки (E6-S6, AC7). */
  readonly sync?: NoteSyncState;
};

export const NoteListRow = memo(function NoteListRow({
  note,
  title,
  preview,
  contentState = 'missing',
  onPress,
  sync,
}: NoteListRowProps) {
  const effectiveTitle = title === undefined ? note.title : title;
  const view = formatNoteRow(
    { ...note, title: effectiveTitle },
    contentState,
    undefined,
    sync ?? null,
  );
  const body = preview?.trim() ?? '';
  const noteTitle = effectiveTitle?.trim() ?? '';
  const titleText = noteTitle !== '' ? noteTitle : body !== '' ? body : view.title;

  return (
    <Pressable
      onPress={onPress === undefined ? undefined : () => onPress(note.id)}
      disabled={onPress === undefined}
      className="border-b border-border py-4"
      testID={`note-row-${note.id}`}
      accessibilityRole="button"
    >
      <Box gap="xs">
        <Text variant="subtitle" numberOfLines={2}>
          {titleText}
        </Text>

        {body === '' ? null : (
          <Text variant="caption" tone="muted" numberOfLines={2}>
            {body}
          </Text>
        )}

        {body !== '' || view.notice === null ? null : (
          <Text variant="caption" tone="muted" testID={view.notice.testID}>
            {view.notice.text}
          </Text>
        )}

        <Box className="flex-row">
          <Badge testID="note-row-type">{formatNoteType(note.type)}</Badge>
        </Box>

        {view.syncNotice === null ? null : (
          <Text
            variant="caption"
            tone={view.syncNotice.tone}
            testID={view.syncNotice.testID}
          >
            {view.syncNotice.text}
          </Text>
        )}
      </Box>
    </Pressable>
  );
});

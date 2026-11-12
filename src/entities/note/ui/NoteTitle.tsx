/**
 * Заголовок открытой заметки (E3-S6, AC3; AD-26).
 *
 * Источник значения — `Y.Text('title')` документа, а не `notes.title`: колонка
 * в проекции производная и отстаёт на окно дебаунса 300 мс, а открытая заметка
 * обязана показывать документ. Пустой заголовок не оставляет пустую строку:
 * компонент не рендерится вовсе, тело остаётся на месте (AC3).
 */

import { Text } from '@/shared/ui';

export type NoteTitleProps = {
  /** Текст из `doc.getText('title')`; может быть пустым. */
  readonly title: string;
};

/**
 * Рисует заголовок, если он есть (AC3).
 *
 * `trim` — не косметика: заголовок из пробелов в документе считается пустым,
 * иначе экран показал бы пустую строку вместо «заголовка нет».
 */
export function NoteTitle({ title }: NoteTitleProps) {
  if (title.trim() === '') {
    return null;
  }

  return (
    <Text variant="title" testID="note-title">
      {title}
    </Text>
  );
}

/**
 * Тело открытой заметки: нативный read-only рендер блоков (E3-S6, AC4; AD-27,
 * AD-52, AD-53).
 *
 * Компонент ничего не читает: блоки приходят из чистого ядра `readNoteBody` и
 * уже содержат текст и marks. Ни WebView, ни поля ввода, ни редактируемого
 * содержимого — документ только показывается, поэтому каретка и клавиатура
 * здесь не появляются (AC4).
 *
 * Почему куски текста рисуются `Text` из `react-native`, а не обёрткой
 * `shared/ui`. Вложенный `Typography` кита задаёт свой размер шрифта, и внутри
 * заголовка H1 кусок с mark «bold» стал бы текстом тела. Вложенный RN `Text`
 * наследует размер родителя и добавляет только mark-классы (`font-bold`,
 * `italic`, `underline`, `line-through`) — а цвета и размеры остаются из
 * семантических токенов родителя (AD-53). Произвольных значений и `StyleSheet`
 * здесь нет.
 *
 * Промежуток между абзацами — `gap="md"` (12): `page-layouts.md` задаёт именно
 * 12, а не прежние 8, иначе тело читалось бы плотнее контракта.
 */

import { Text as NativeText } from 'react-native';

import { Box, Text } from '@/shared/ui';

import type { NoteBodyBlock, NoteTextMark } from '../model/noteBody';

/** Классы marks: только семантические утилиты, без чисел и hex (AD-53). */
const MARK_CLASS: Readonly<Record<NoteTextMark, string>> = {
  bold: 'font-bold',
  italic: 'italic',
  underline: 'underline',
  strike: 'line-through',
};

/** Пустой абзац занимает строку: иначе он выглядел бы как «текст пропал». */
const EMPTY_BLOCK_TEXT = '\u00A0';

export type NoteBodyProps = {
  /** Блоки в порядке документа; пустой массив — пустое тело. */
  readonly blocks: readonly NoteBodyBlock[];
};

/**
 * Рисует тело заметки (AC4).
 *
 * Число блоков равно длине `Y.XmlFragment('body')` — это гарантирует ядро
 * разбора, а не компонент. Неизвестные элементы уже превращены в параграфы и
 * предупреждения, поэтому здесь нет ни `throw`, ни «пропустить непонятное».
 */
export function NoteBody({ blocks }: NoteBodyProps) {
  if (blocks.length === 0) {
    return null;
  }

  return (
    <Box gap="md" testID="note-body">
      {blocks.map((block, index) => (
        <Text
          key={`block-${index}`}
          variant={block.kind === 'heading' ? 'title' : 'body'}
          testID={`note-body-block-${index}`}
        >
          {block.spans.length === 0
            ? EMPTY_BLOCK_TEXT
            : block.spans.map((span, spanIndex) => (
                <NativeText
                  key={`span-${spanIndex}`}
                  className={span.marks.map((mark) => MARK_CLASS[mark]).join(' ')}
                >
                  {span.text}
                </NativeText>
              ))}
        </Text>
      ))}
    </Box>
  );
}

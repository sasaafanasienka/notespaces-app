import { Box, Text } from '@/shared/ui';

import {
  formatNoteType,
  resolveNoteTypeChipTone,
  type NoteTypeChipTone,
} from '../model/noteRowFormat';
import type { NoteTypeValue } from '../model/types';

/**
 * Чип типа заметки в карточке сетки (CAP-3; `page-layouts.md`, «Чипы»).
 *
 * Зачем отдельный компонент. Тип в карточке — не «ещё один бейдж»: он стоит в
 * мета-строке рядом с датой, ограничен половиной карточки и несёт цвет как
 * второй признак после слова. Собранный на месте, он разъехался бы с чипом на
 * других экранах по отступам, радиусу и тону.
 *
 * Почему текст всегда `text`, а не `success`. Пара «success на surface» даёт
 * 3.92:1 в светлой теме и 3.52:1 в тёмной — ниже 4.5:1, поэтому зелёным остаётся
 * контур, а не буквы; текст на нейтральной заливке — 12.61:1 и 6.37:1. Новых
 * оттенков не появляется: только `accent`, `on-accent`, `surface`, `border`,
 * `success` и `text` из семантических токенов (AD-53).
 *
 * Почему `max-w-[50%]`. Ширина чипа не больше половины карточки, иначе длинная
 * подпись выдавила бы дату; обрезка — многоточием в одну строку.
 */
const CONTAINER: Record<NoteTypeChipTone, string> = {
  accent: 'bg-accent',
  // Контур, а не заливка `success`: она не проходит контраст с текстом.
  'success-outline': 'border border-success bg-surface',
  // Запасной вид для неизвестного типа: та же нейтральная метка, что у `Badge`.
  neutral: 'border border-border bg-surface',
};

const TEXT_TONE: Record<NoteTypeChipTone, 'on-accent' | 'default'> = {
  accent: 'on-accent',
  'success-outline': 'default',
  neutral: 'default',
};

export type NoteTypeChipProps = {
  /** Тип заметки; подпись собирает `formatNoteType`, не разметка. */
  readonly type: NoteTypeValue;
  /** `testID` метки: страница сохраняет прежний контракт `note-row-type`. */
  readonly testID?: string;
};

export function NoteTypeChip({ type, testID }: NoteTypeChipProps) {
  const tone = resolveNoteTypeChipTone(type);

  return (
    <Box
      className={`max-w-[50%] flex-row items-center rounded-full px-2 py-0.5 ${CONTAINER[tone]}`}
      testID={testID}
    >
      <Text
        variant="hint"
        weight="medium"
        tone={TEXT_TONE[tone]}
        numberOfLines={1}
        className="shrink"
      >
        {formatNoteType(type)}
      </Text>
    </Box>
  );
}

/**
 * Секция пунктов чек-листа выбранной даты (E7-S7, AC3, AC5; AD-20, AD-52).
 *
 * Разметка без решений: набор и порядок строк приносит модель
 * (`occurrenceChecklistView`), `checked` уже выбран по режиму авторитета, а ряд
 * пункта приходит слотом от страницы. Кнопку и отказ держит срез действия
 * (`features/toggle-checklist-item`), потому что сущность не импортирует
 * `features` (AD-50).
 *
 * Своего `testID` у ряда здесь нет: `occurrence-checklist-item` объявляет
 * страница и передаёт его ряду действия — второй словарь в сущности разошёлся бы
 * с разметкой (AC5).
 */

import type { ReactNode } from 'react';

import { Box } from '@/shared/ui';

import type { OccurrenceChecklistRow } from '../model/occurrenceChecklist';

export type OccurrenceChecklistProps = {
  readonly rows: readonly OccurrenceChecklistRow[];
  /** `testID` списка: словарь ведёт страница (AC5). */
  readonly listTestID: string;
  /** Ряд пункта из среза действия: текст, отметка и переключатель. */
  readonly renderItem: (row: OccurrenceChecklistRow) => ReactNode;
};

export function OccurrenceChecklist({
  rows,
  listTestID,
  renderItem,
}: OccurrenceChecklistProps) {
  return (
    <Box gap="sm" testID={listTestID}>
      {rows.map((row) => (
        <Box key={row.id}>{renderItem(row)}</Box>
      ))}
    </Box>
  );
}

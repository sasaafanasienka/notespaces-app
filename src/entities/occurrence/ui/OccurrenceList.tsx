/**
 * Список дат заметки (E7-S6, AC6; AD-14, AD-24, AD-52).
 *
 * Композиция строк — на странице, потому что только страница решает, что видно
 * (`calendar` / `calendar-empty` / `calendar-no-schedule`). Список ничего не
 * фильтрует и не сортирует: порядок `localDate`, `id` уже задан моделью, и
 * второй порядок в разметке разошёлся бы с тем, что проверяет тест.
 *
 * Прокрутка — на странице: этот компонент не создаёт своего скролла, чтобы
 * вложенный `ScrollView` не отобрал жест у экрана.
 *
 * С E7-S7 у строки есть слот действий: кнопки пропуска/возврата принадлежат
 * срезу действия, и список только передаёт их в разметку строки — без импорта
 * `features` из сущности (AD-50).
 */

import type { ReactNode } from 'react';

import { Box } from '@/shared/ui';

import type { OccurrenceCalendarRow } from '../model/occurrenceListState';
import { OccurrenceRow } from './OccurrenceRow';

export type OccurrenceListProps = {
  readonly rows: readonly OccurrenceCalendarRow[];
  /** `testID` списка. */
  readonly listTestID: string;
  /** `testID` строки. */
  readonly rowTestID: string;
  /** `testID` текста даты. */
  readonly dateTestID: string;
  /** `testID` пометки «сегодня». */
  readonly todayTestID: string;
  /** Действия строки (E7-S7): приходят от страницы готовым узлом. */
  readonly renderActions?: (row: OccurrenceCalendarRow) => ReactNode;
};

export function OccurrenceList({
  rows,
  listTestID,
  rowTestID,
  dateTestID,
  todayTestID,
  renderActions,
}: OccurrenceListProps) {
  return (
    <Box gap="sm" testID={listTestID}>
      {rows.map((row) => (
        <OccurrenceRow
          key={row.id}
          row={row}
          rowTestID={rowTestID}
          dateTestID={dateTestID}
          todayTestID={todayTestID}
          {...(renderActions === undefined ? {} : { actions: renderActions(row) })}
        />
      ))}
    </Box>
  );
}

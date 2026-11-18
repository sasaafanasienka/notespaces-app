/**
 * Строка календаря occurrence (E7-S6, AC4, AC6; AD-14, AD-38, AD-40, AD-52,
 * AD-53).
 *
 * Показывает ровно то, что лежит в модели строки: `localDate` как есть (это
 * календарный день в таймзоне серии, а не инстант — пересчёт сдвинул бы дату,
 * AD-40), статус и пометку «сегодня». Ничего не решает: признак «сегодня» уже
 * посчитан моделью (`isToday`), тексты статуса — словарём сущности.
 *
 * `testID` приходят пропами: словарь идентификаторов ведёт страница, и второй
 * словарь в сущности разошёлся бы с ней.
 */

import type { ReactNode } from 'react';

import { COPY } from '@/shared/config';
import { Box, Text } from '@/shared/ui';

import { describeOccurrenceStatus, type OccurrenceCalendarRow } from '../model/occurrenceListState';

export type OccurrenceRowProps = {
  readonly row: OccurrenceCalendarRow;
  /** `testID` строки списка. */
  readonly rowTestID: string;
  /** `testID` текста даты. */
  readonly dateTestID: string;
  /** `testID` пометки «сегодня». */
  readonly todayTestID: string;
  /**
   * Действия строки (E7-S7): кнопки «Пропустить»/«Вернуть» и пометки приходят
   * слотом от страницы. Сущность не импортирует `features` (AD-50), а второй
   * набор кнопок в ней разошёлся бы со срезом действия.
   */
  readonly actions?: ReactNode;
};

export function OccurrenceRow({
  row,
  rowTestID,
  dateTestID,
  todayTestID,
  actions,
}: OccurrenceRowProps) {
  return (
    <Box
      className="flex-row justify-between items-center"
      gap="sm"
      padding="sm"
      radius="md"
      border="subtle"
      background="surface"
      testID={rowTestID}
    >
      <Box className="flex-row items-center" gap="sm">
        <Text variant="body" testID={dateTestID}>
          {row.localDate}
        </Text>
        {row.isToday ? (
          <Text variant="caption" tone="accent" testID={todayTestID}>
            {COPY.schedule.occurrence.today}
          </Text>
        ) : null}
      </Box>
      <Box className="flex-row items-center" gap="sm">
        <Text variant="caption" tone="muted" accessibilityLabel={describeOccurrenceStatus(row.status)}>
          {describeOccurrenceStatus(row.status)}
        </Text>
        {actions}
      </Box>
    </Box>
  );
}
